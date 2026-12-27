"""Forward passes, losses and gradients in float64, against NumPy and against numbers worked out by hand."""

import math
from dataclasses import replace
from typing import Any

import numpy as np
import pytest
import torch
from torch import Tensor

from scenographist_ml.data.features import CANDIDATE_FEATURES, LIMIT, PRODUCT_FEATURES, SCENE_FEATURES
from scenographist_ml.data.generate import generate, sample_of
from scenographist_ml.data.labels import label
from scenographist_ml.data.schema import judge
from scenographist_ml.errors import Refusal
from scenographist_ml.ranker.batch import inputs, labelled
from scenographist_ml.ranker.loss import LOSSES, listwise_softmax, pairwise_logistic
from scenographist_ml.ranker.model import ARCHITECTURES, FARTHEST, build, parameters, weights
from scenographist_ml.runtime.tensors import Placement
from scenographist_ml.scientific.gradients import Array, numeric_gradient, worst_relative_error

from .helpers import random_batch


def refused(code: str) -> Any:
    return pytest.raises(Refusal, match=f"^{code}:")


def row(*values: float) -> Tensor:
    return torch.tensor([values], dtype=torch.float64)


def yes(*values: int) -> Tensor:
    return torch.tensor([values], dtype=torch.bool)


def test_sizes() -> None:
    assert len(PRODUCT_FEATURES) == 7 and parameters(build("pairwise-linear/1", 0)) == 8
    s, c, w = len(SCENE_FEATURES), len(CANDIDATE_FEATURES), 32
    want = (s + 1) * w + (c + 1) * w + (w + 1) * w + 2 * 3 * w + (3 * w + 1) * w + w + 1
    assert parameters(build("compact-set/1", 0)) == want


def gelu(x: Array) -> Array:
    return np.array([0.5 * v * (1 + math.erf(v / math.sqrt(2))) for v in x.ravel()]).reshape(x.shape)


def test_compact_forward_against_numpy() -> None:
    model, b = build("compact-set/1", 3, torch.float64), random_batch()
    p = {k: v.numpy() for k, v in model.state_dict().items()}
    scene, cand, mask = b.scene.numpy(), b.candidates.numpy(), b.mask.numpy()

    def dense(name: str, x: Array) -> Array:
        out: Array = x @ p[f"{name}.weight"].T + p[f"{name}.bias"]
        return out

    got = model(b).detach().numpy()
    for i in range(3):
        each = gelu(dense("candidate.2", gelu(dense("candidate.0", cand[i]))))
        around = each[mask[i]].mean(0)
        room = gelu(dense("scene.0", scene[i]))
        for j in np.flatnonzero(mask[i]):
            x = np.concatenate([each[j], around, room])
            x = (x - x.mean()) / np.sqrt(x.var() + 1e-5) * p["head.0.weight"] + p["head.0.bias"]
            assert got[i, j] == pytest.approx(dense("head.3", gelu(dense("head.1", x)))[0], abs=1e-12)
    assert (got[~mask] == -np.inf).all()


@pytest.mark.parametrize("architecture", ARCHITECTURES)
def test_masked_places_cannot_matter(architecture: str) -> None:
    model, b = build(architecture, 1, torch.float64), random_batch()
    other = b.candidates.clone()
    other[~b.mask] = 1e6
    changed = replace(b, candidates=other)
    assert torch.equal(model(b), model(changed))
    for loss in LOSSES.values():
        grads = []
        for batch in (b, changed):
            model.zero_grad()
            loss(model(batch), batch.grades, batch.mask).backward()  # type: ignore[no-untyped-call]
            grads.append([p.grad.clone() for p in model.parameters() if p.grad is not None])
        assert grads[0] and all(torch.equal(x, y) and torch.isfinite(x).all() for x, y in zip(*grads, strict=True))


@pytest.mark.parametrize("architecture", ARCHITECTURES)
def test_order_and_padding_cannot_matter(architecture: str) -> None:
    model, b = build(architecture, 1, torch.float64), random_batch(lists=1)
    order = torch.tensor([3, 0, 4, 2, 1])
    shuffled = replace(b, candidates=b.candidates[:, order], mask=b.mask[:, order], grades=b.grades[:, order])
    assert torch.allclose(model(b)[:, order], model(shuffled), atol=1e-12)
    longer = replace(
        b,
        candidates=torch.cat([b.candidates, torch.zeros(1, 2, len(CANDIDATE_FEATURES), dtype=torch.float64)], 1),
        mask=torch.cat([b.mask, yes(0, 0)], 1),
        grades=torch.cat([b.grades, torch.zeros(1, 2, dtype=torch.int64)], 1),
    )
    assert torch.allclose(model(longer)[:, :5], model(b), atol=1e-12)


def test_pairwise_loss_by_hand() -> None:
    grades = torch.tensor([[2, 0, 1]])
    # Pairs: (0 over 1), (0 over 2), (2 over 1), with score differences 3, 1, 2.
    want = sum(math.log1p(math.exp(-d)) for d in (3, 1, 2)) / 3
    assert float(pairwise_logistic(row(3, 0, 2), grades, yes(1, 1, 1))) == pytest.approx(want)
    # Without place 1 only the pair (0 over 2) is left.
    assert float(pairwise_logistic(row(3, -math.inf, 2), grades, yes(1, 0, 1))) == pytest.approx(math.log1p(math.exp(-1)))


def test_listwise_loss_by_hand() -> None:
    # Gains 3, 0, 1 and scores whose softmax is 1/2, 1/4, 1/4.
    scores = row(math.log(2), 0, 0)
    want = 3 / 4 * math.log(2) + 1 / 4 * math.log(4)
    assert float(listwise_softmax(scores, torch.tensor([[2, 0, 1]]), yes(1, 1, 1))) == pytest.approx(want)
    two = float(listwise_softmax(scores, torch.tensor([[2, 0, 1]]), yes(1, 0, 1)))
    assert two == pytest.approx(3 / 4 * math.log(3 / 2) + 1 / 4 * math.log(3))


@pytest.mark.parametrize("loss", LOSSES.values(), ids=list(LOSSES))
def test_lists_without_a_preference(loss: Any) -> None:
    scores = row(1, 2, 3).requires_grad_()
    for grades, mask in (
        (torch.tensor([[0, 0, 0]]), yes(1, 1, 1)),
        (torch.tensor([[1, 2, 3]]), yes(0, 0, 0)),
        (torch.tensor([[1, 2, 3]]), yes(0, 1, 0)),
    ):
        value = loss(scores, grades, mask)
        assert float(value.detach()) == 0
        (g,) = torch.autograd.grad(value, scores)
        assert torch.isfinite(g).all()
    # Such a list does not water down the others either.
    b = random_batch(lists=1)
    s = torch.randn(1, 5, dtype=torch.float64, generator=torch.Generator().manual_seed(1))
    alone = loss(s, b.grades, b.mask)
    both = loss(torch.cat([s, s]), torch.cat([b.grades, b.grades * 0]), torch.cat([b.mask, b.mask]))
    assert float(both) == pytest.approx(float(alone))


@pytest.mark.parametrize("loss", LOSSES.values(), ids=list(LOSSES))
@pytest.mark.parametrize("architecture", ARCHITECTURES)
def test_every_gradient_against_differences(architecture: str, loss: Any) -> None:
    model, b = build(architecture, 5, torch.float64), random_batch(2)
    loss(model(b), b.grades, b.mask).backward()
    r = np.random.default_rng(0)
    for name, p in model.named_parameters():
        assert p.grad is not None
        # Along random directions through each tensor: all entries take part, at the price of two passes each.
        for _ in range(3):
            d = torch.tensor(r.normal(size=tuple(p.shape)))
            keep = p.detach().clone()

            def at(t: Array, p: Any = p, keep: Tensor = keep, d: Tensor = d) -> float:
                with torch.no_grad():
                    p.copy_(keep + float(t[0]) * d)
                    value = float(loss(model(b), b.grades, b.mask))
                    p.copy_(keep)
                return value

            assert worst_relative_error(np.array([float((p.grad * d).sum())]), numeric_gradient(at, np.zeros(1))) < 1e-7, name


def test_shapes_types_and_numbers_are_checked() -> None:
    model, b = build("compact-set/1", 0, torch.float64), random_batch()
    with refused("SHAPE_REFUSED"):
        model(replace(b, scene=b.scene[:2]))
    with refused("SHAPE_REFUSED"):
        model(replace(b, candidates=b.candidates[..., :3]))
    with refused("DTYPE_REFUSED"):
        model(replace(b, candidates=b.candidates.float()))
    with refused("DTYPE_REFUSED"):
        model(replace(b, mask=b.mask.long()))
    with refused("NOT_FINITE"):
        model(replace(b, scene=b.scene * math.nan))
    with refused("CONFIG_REFUSED"):
        build("transformer/9", 0)
    with refused("SHAPE_REFUSED"):
        pairwise_logistic(row(1, 2), torch.tensor([[1]]), yes(1, 1))


def test_a_seed_makes_one_start_and_leaves_the_global_state() -> None:
    before = torch.get_rng_state()
    a, b, c = (build("compact-set/1", s).state_dict() for s in (4, 4, 5))
    assert all(torch.equal(a[k], b[k]) for k in a) and not all(torch.equal(a[k], c[k]) for k in a)
    assert torch.equal(before, torch.get_rng_state())


def test_the_scale_comes_from_allowed_candidates_only() -> None:
    model, a, b = build("compact-set/1", 0, torch.float64), random_batch(1), random_batch(2)
    poisoned = a.candidates.clone()
    poisoned[~a.mask] = 1e6
    model.fit_scale([replace(a, candidates=poisoned), b])
    rows = np.concatenate([x.candidates[x.mask].numpy() for x in (a, b)])
    assert model.get_buffer("candidate_mean").numpy() == pytest.approx(rows.mean(0), abs=1e-12)
    assert model.get_buffer("candidate_scale").numpy() == pytest.approx(rows.std(0), abs=1e-12)
    scenes = np.concatenate([x.scene.numpy() for x in (a, b)])
    assert model.get_buffer("scene_mean").numpy() == pytest.approx(scenes.mean(0), abs=1e-12)
    # It is part of the state and no parameter, so no step can move it.
    assert "candidate_mean" in model.state_dict() and "candidate_mean" not in weights(model)


def test_scaling_undoes_units_and_cuts_off_what_is_far_away() -> None:
    a, plain, other = random_batch(1), build("compact-set/1", 0, torch.float64), build("compact-set/1", 0, torch.float64)
    in_other_units = replace(a, candidates=a.candidates * 1000 + 5, scene=a.scene / 7)
    plain.fit_scale([a])
    other.fit_scale([in_other_units])
    assert torch.allclose(plain(a), other(in_other_units), atol=1e-9)
    far, further = (replace(a, candidates=torch.where(a.mask[..., None], a.candidates + by, a.candidates)) for by in (1e4, 1e9))
    assert torch.equal(plain(far), plain(further)) and FARTHEST == 10
    # A feature without any spread in training keeps its unit.
    flat = replace(a, candidates=torch.ones_like(a.candidates))
    plain.fit_scale([flat])
    assert torch.equal(plain.get_buffer("candidate_scale"), torch.ones(len(CANDIDATE_FEATURES), dtype=torch.float64))
    with refused("BATCH_REFUSED"):
        plain.fit_scale([])


def test_real_samples_become_a_batch() -> None:
    samples = generate(2, 1, "batch")
    pairs = [(s.task, label(s)) for s in samples]
    batch = labelled(pairs, Placement(dtype="float64"))
    for i, (task, own) in enumerate(pairs):
        # An ambiguous request has no allowed candidate, whatever each edit would do.
        some = own.expected == "rank"
        for j, c in enumerate(task.candidates):
            assert bool(batch.mask[i, j]) == (some and judge(task, c).feasible)
            assert int(batch.grades[i, j]) == (own.candidates[c.id].grade if batch.mask[i, j] else 0)
        assert not batch.mask[i, len(task.candidates) :].any()
    assert batch.candidates.abs().max() <= LIMIT
    empty = inputs([replace(sample_of("stage", 0, 0, "x").task, candidates=())])
    assert not empty.mask.any() and torch.isneginf(build("compact-set/1", 0)(empty)).all()
    with refused("BATCH_REFUSED"):
        inputs([])
