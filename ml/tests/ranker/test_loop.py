"""The loop on arithmetic with a known answer. This fits a line to four points; it trains no ranker."""

import itertools
import math
from collections.abc import Callable, Iterator
from dataclasses import replace

import pytest
import torch
from torch import Tensor, nn

from scenographist_ml.errors import Refusal
from scenographist_ml.ranker.config import Recipe
from scenographist_ml.ranker.loop import Outcome, Progress, backward, fit, make_optimizer, rate

RECIPE = Recipe("pairwise-linear/1", "pairwise-logistic", 0.1, 0.0, 100.0, 400, 4, 0, 400, 0.0, 10_000, 60, 0)
X = torch.tensor([[-1.0], [0.0], [1.0], [2.0]], dtype=torch.float64)
Y = 3 * X - 2


def line() -> nn.Linear:
    model = nn.Linear(1, 1, dtype=torch.float64)
    with torch.no_grad():
        model.weight.zero_()
        model.bias.zero_()
    return model


def run(model: nn.Module, recipe: Recipe, validate: Callable[[], float] | None = None, **more: object) -> Outcome:
    def loss() -> Tensor:
        out: Tensor = (model(X) - Y).square().mean()
        return out

    def batches(_: int) -> Iterator[Callable[[], Tensor]]:
        yield loss

    return fit(model, batches, validate or (lambda: float(loss())), recipe, steps_per_epoch=1, **more)  # type: ignore[arg-type]


def test_it_finds_the_line() -> None:
    out = run(line(), RECIPE)
    assert float(out.state["weight"]) == pytest.approx(3, abs=1e-3) and float(out.state["bias"]) == pytest.approx(-2, abs=1e-3)
    assert out.stop == "epochs" and out.history[0][0] == pytest.approx(11.5)  # mean of 25, 4, 1, 16


def test_the_first_step_is_adamw_by_hand() -> None:
    """The first AdamW step is the rate times the sign of the gradient, after decay of the weight."""
    model = line()
    with torch.no_grad():
        model.weight.fill_(5.0)
    out = run(model, replace(RECIPE, epochs=1, l2=0.01))
    factor = rate(0, RECIPE, 1)
    assert factor == 1
    assert float(out.state["weight"]) == pytest.approx(5 * (1 - 0.1 * 0.01) - 0.1, abs=1e-6)


def test_the_rate() -> None:
    r = replace(RECIPE, warmupSteps=4)
    assert [rate(s, r, 104) for s in range(4)] == [0.25, 0.5, 0.75, 1.0]
    assert rate(4, r, 104) == 1 and rate(54, r, 104) == pytest.approx(0.55) and rate(104, r, 104) == pytest.approx(0.1)
    assert rate(500, r, 104) == pytest.approx(0.1)


def test_early_stopping_goes_back_to_the_best_state() -> None:
    scores = iter([5.0, 3.0, 4.0, 4.0, 4.0, 0.0])
    states = []
    model = line()

    def validate() -> float:
        states.append(model.weight.detach().clone())
        return next(scores)

    out = run(model, replace(RECIPE, patience=3), validate)
    assert out.stop == "patience" and out.progress.best_epoch == 1 and out.progress.epoch == 5
    assert torch.equal(out.state["weight"], states[1])


def test_budgets_and_cancelling() -> None:
    assert run(line(), replace(RECIPE, maxSteps=7)).progress.step == 7
    assert run(line(), replace(RECIPE, maxSteps=7)).stop == "steps"
    tick = itertools.count()
    slow = run(line(), replace(RECIPE, maxSeconds=5), clock=lambda: float(next(tick)))
    # The clock is read before a step and after a validation, and this one moves by a second each time.
    assert slow.stop == "seconds" and slow.progress.step == 2
    model = line()
    batches = lambda _: [lambda: (model(X) - Y).square().mean()]  # noqa: E731
    late = fit(model, batches, lambda: 0.0, replace(RECIPE, maxSeconds=5), steps_per_epoch=1, progress=Progress(seconds=5.0), clock=lambda: 0.0)
    assert late.stop == "seconds" and late.progress.step == 0
    calls = itertools.count()
    stopped = run(line(), RECIPE, cancelled=lambda: next(calls) >= 3)
    assert stopped.stop == "cancelled" and stopped.progress.step == 3


def test_a_loss_or_gradient_that_is_not_finite_changes_nothing() -> None:
    model = line()
    with pytest.raises(Refusal, match="NOT_FINITE"):
        fit(model, lambda _: [lambda: model(X).sum() * math.nan], lambda: 0.0, RECIPE, steps_per_epoch=1)
    with pytest.raises(Refusal, match="NOT_FINITE"):
        # The value is 0, its slope is not finite.
        fit(model, lambda _: [lambda: model.weight.abs().sqrt().sum()], lambda: 0.0, RECIPE, steps_per_epoch=1)
    with pytest.raises(Refusal, match="NOT_FINITE"):
        run(model, RECIPE, lambda: math.nan)
    assert backward(line(), torch.zeros((), dtype=torch.float64, requires_grad=True), 1.0) == 0


def test_clipping() -> None:
    model = line()
    norm = backward(model, (model(X) - Y).square().mean(), 1.0)
    # Slopes: mean of 2(-y)x = -7 for the weight, mean of -2y = 1 for the bias.
    assert norm == pytest.approx(math.sqrt(50))
    assert model.weight.grad is not None and float(model.weight.grad) == pytest.approx(-7 / math.sqrt(50), rel=1e-5)


def test_going_on_after_a_stop_equals_never_stopping() -> None:
    whole = line()
    run(whole, replace(RECIPE, epochs=20))
    model = line()
    optimizer = make_optimizer(model, RECIPE)
    calls = itertools.count()
    first = run(model, replace(RECIPE, epochs=20), optimizer=optimizer, cancelled=lambda: next(calls) >= 9)
    assert first.stop == "cancelled" and first.progress.epoch == 9
    p = first.progress
    run(model, replace(RECIPE, epochs=20), optimizer=optimizer, progress=Progress(p.epoch, p.step, p.best, p.best_epoch), best_state=first.state)
    assert torch.equal(whole.weight, model.weight) and torch.equal(whole.bias, model.bias)
