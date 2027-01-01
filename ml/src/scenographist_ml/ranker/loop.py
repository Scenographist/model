"""The loop around any training: warm-up, budgets, early stopping, and going back to the best state.

It knows nothing about rankers or data, so that it can be tested on arithmetic whose answer is known.
"""

import math
import time
from collections.abc import Callable, Iterable
from dataclasses import dataclass
from typing import Literal

import torch
from torch import Tensor, nn

from ..errors import Refusal, need
from .config import Recipe

type Stop = Literal["epochs", "patience", "steps", "seconds", "cancelled", "paused"]


def make_optimizer(model: nn.Module, recipe: Recipe) -> torch.optim.AdamW:
    return torch.optim.AdamW(model.parameters(), lr=recipe.learningRate, weight_decay=recipe.l2, foreach=False)


def rate(step: int, recipe: Recipe, total: int) -> float:
    """Factor on the learning rate: a straight warm-up, then half a cosine down to a tenth."""
    if step < recipe.warmupSteps:
        return (step + 1) / recipe.warmupSteps
    done = min(1.0, (step - recipe.warmupSteps) / max(1, total - recipe.warmupSteps))
    return 0.1 + 0.45 * (1 + math.cos(math.pi * done))


def backward(model: nn.Module, loss: Tensor, clip: float) -> float:
    """Gradients for one step, limited in length. Refuses a loss or gradient that is not finite."""
    need(bool(torch.isfinite(loss)), "NOT_FINITE", "the loss is not finite")
    model.zero_grad(set_to_none=True)
    loss.backward()  # type: ignore[no-untyped-call]
    norm = float(nn.utils.clip_grad_norm_(model.parameters(), clip, error_if_nonfinite=False))
    need(math.isfinite(norm), "NOT_FINITE", "a gradient is not finite")
    return norm


@dataclass(slots=True)
class Progress:
    epoch: int = 0
    step: int = 0
    best: float = math.inf
    best_epoch: int = -1
    seconds: float = 0.0


@dataclass(frozen=True, slots=True)
class Outcome:
    stop: Stop
    progress: Progress
    #: Mean training loss and validation loss of each epoch.
    history: tuple[tuple[float, float], ...]
    state: dict[str, Tensor]


def copy_state(model: nn.Module) -> dict[str, Tensor]:
    return {k: v.detach().clone() for k, v in model.state_dict().items()}


def fit(
    model: nn.Module,
    batches: Callable[[int], Iterable[Callable[[], Tensor]]],
    validate: Callable[[], float],
    recipe: Recipe,
    *,
    steps_per_epoch: int,
    optimizer: torch.optim.AdamW | None = None,
    progress: Progress | None = None,
    best_state: dict[str, Tensor] | None = None,
    after_epoch: Callable[[Progress, dict[str, Tensor]], None] | None = None,
    cancelled: Callable[[], bool] = lambda: False,
    paused: Callable[[], bool] = lambda: False,
    guard: Callable[[], None] = lambda: None,
    clock: Callable[[], float] = time.monotonic,
    before_step: Callable[[], None] = lambda: None,
) -> Outcome:
    """`batches(epoch)` gives losses to minimise. Ends at the first limit reached and returns the best state seen.

    `guard` refuses when the permission is gone. It is asked before a batch is read, before a weight changes and before
    the validation. `paused` is asked after a whole epoch, because only such a one can go on. Whoever reads batches or
    validates may refuse with `CANCELLED`, which ends it like `cancelled` does.
    """
    optimizer = optimizer or make_optimizer(model, recipe)
    at = progress or Progress()
    best = best_state or copy_state(model)
    total = min(recipe.maxSteps, steps_per_epoch * recipe.epochs)
    history: list[tuple[float, float]] = []
    start, before = clock(), at.seconds
    stop: Stop = "epochs"
    while at.epoch < recipe.epochs:
        # Here and not at the end of an epoch, so that a run that goes on stops where it would have.
        if at.epoch - 1 - at.best_epoch >= recipe.patience:
            stop = "patience"
            break
        losses: list[float] = []
        halted: Stop | None = None
        try:
            for compute in batches(at.epoch):
                at.seconds = before + clock() - start
                late, enough = at.seconds >= recipe.maxSeconds, at.step >= recipe.maxSteps
                halted = "cancelled" if cancelled() else "seconds" if late else "steps" if enough else None
                if halted:
                    break
                guard()
                loss = compute()
                backward(model, loss, recipe.clip)
                for group in optimizer.param_groups:
                    group["lr"] = recipe.learningRate * rate(at.step, recipe, total)
                guard()
                before_step()
                optimizer.step()
                at.step += 1
                losses.append(float(loss.detach()))
            score = math.nan
            if not halted:
                guard()
                with torch.no_grad():
                    score = validate()
        except Refusal as refusal:
            if refusal.code == "CANCELLED":
                halted = "cancelled"
            elif refusal.code == "OUT_OF_TIME":
                halted = "seconds"
            elif refusal.code == "ATTEMPT_STEPS":
                halted = "steps"
            else:
                raise
        if halted:
            # Part of an epoch was never validated, so it can't become the best state.
            stop = halted
            break
        at.seconds = before + clock() - start
        need(math.isfinite(score), "NOT_FINITE", "the validation loss is not finite")
        history.append((math.fsum(losses) / max(1, len(losses)), score))
        if score < at.best - recipe.minImprovement:
            at.best, at.best_epoch, best = score, at.epoch, copy_state(model)
        at.epoch += 1
        if after_epoch:
            after_epoch(at, best)
        if paused():
            # A stronger end that came in the same moment counts, in the order of `lifecycle.ENDS`.
            stop = "cancelled" if cancelled() else "seconds" if before + clock() - start >= recipe.maxSeconds else "paused"
            break
    return Outcome(stop, at, tuple(history), best)
