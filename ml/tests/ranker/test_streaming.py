"""Reading in batches, the running scale and the loss in parts, against the same work done with everything in memory.

The tolerances were set before the first comparison. No optimizer steps on the data set: the one trajectory here uses
random numbers with random grades.
"""

import threading
from collections.abc import Callable, Iterator
from dataclasses import replace
from functools import partial
from pathlib import Path
from typing import Any

import numpy as np
import pytest
import torch
from torch import Tensor

from scenographist_ml.data import files
from scenographist_ml.data.files import Stored, open_split, read_manifest, read_split, write_dataset
from scenographist_ml.data.generate import generate
from scenographist_ml.data.labels import label
from scenographist_ml.data.splits import build_manifest
from scenographist_ml.errors import Refusal
from scenographist_ml.ranker import stream
from scenographist_ml.ranker import train as training
from scenographist_ml.ranker.batch import Batch, labelled
from scenographist_ml.ranker.checkpoint import state_digest
from scenographist_ml.ranker.grant import Grant, Request
from scenographist_ml.ranker.loop import copy_state, fit, make_optimizer
from scenographist_ml.ranker.loss import LOSSES, PAIR_BYTES, pairwise_logistic, table_bytes
from scenographist_ml.ranker.model import Running, build
from scenographist_ml.ranker.stream import ahead

from .helpers import random_batch
from .test_checkpoint import CODE, ends, folders, recipe, refused

#: Largest relative difference between the two ways, for each type.
TOLERANCE = {torch.float64: 1e-12, torch.float32: 1e-5}


@pytest.fixture(scope="module")
def made() -> Any:
    samples = generate(12, 1, "ranker-tests")
    labels = {s.id: label(s) for s in samples}
    return samples, labels, build_manifest(samples, labels, "ranker-tests")


@pytest.fixture(scope="module")
def data(made: Any, tmp_path_factory: pytest.TempPathFactory) -> Path:
    root = tmp_path_factory.mktemp("data") / "set"
    write_dataset(root, *made)
    return root


# The loss


def both(scores: Tensor, grades: Tensor, mask: Tensor, budget: int) -> tuple[tuple[Tensor, Tensor], tuple[Tensor, Tensor]]:
    out = []
    for limit in (2**62, budget):
        s = scores.clone().requires_grad_()
        loss = pairwise_logistic(s, grades, mask, limit)
        (gradient,) = torch.autograd.grad(loss * 3, s)
        out.append((loss.detach(), gradient))
    return out[0], out[1]


def cases(dtype: torch.dtype) -> dict[str, tuple[Tensor, Tensor, Tensor]]:
    g = torch.Generator().manual_seed(3)
    scores = torch.randn(7, 13, generator=g, dtype=dtype)
    grades, mask = torch.randint(0, 4, (7, 13), generator=g), torch.rand(7, 13, generator=g) < 0.7
    one = torch.zeros_like(mask)
    one[:, 4] = True
    return {
        "ragged": (scores, grades, mask),
        "all masked": (scores, grades, torch.zeros_like(mask)),
        "one candidate": (scores, grades, one),
        "all the same grade": (scores, torch.full_like(grades, 2), mask),
        "equal scores": (torch.zeros_like(scores), grades, mask),
        "one list has nothing": (scores, grades, mask & (torch.arange(7) != 2).unsqueeze(1)),
        "far apart": (scores * 1e4, grades, mask),
        "masked infinity": (scores.masked_fill(~mask, -torch.inf), grades, mask),
        "one list": (scores[:1], grades[:1], mask[:1]),
    }


@pytest.mark.parametrize("dtype", TOLERANCE)
@pytest.mark.parametrize("rows", [1, 3, 13, 20])
def test_the_loss_in_parts_is_the_loss(dtype: torch.dtype, rows: int) -> None:
    """Parts of one row, of a few rows, of one whole list, and of more than one list."""
    for name, (scores, grades, mask) in cases(dtype).items():
        whole, parts = both(scores, grades, mask, table_bytes(1, rows, 13, dtype))
        for a, b in zip(whole, parts, strict=True):
            assert torch.allclose(a, b, rtol=TOLERANCE[dtype], atol=TOLERANCE[dtype]), name
            assert bool(torch.isfinite(b).all()), name
        assert not parts[1][~mask].any(), name


def test_the_gradient_in_parts_against_differences() -> None:
    scores, grades, mask = cases(torch.float64)["ragged"]
    small = partial(pairwise_logistic, budget=table_bytes(1, 2, 13, torch.float64))
    s = scores.clone().requires_grad_()
    (found,) = torch.autograd.grad(small(s, grades, mask), s)
    for i, j in ((0, 0), (3, 5), (6, 12)):
        step = torch.zeros_like(scores)
        step[i, j] = 1e-6
        by_hand = (small(scores + step, grades, mask) - small(scores - step, grades, mask)) / 2e-6
        assert float(found[i, j]) == pytest.approx(float(by_hand), abs=1e-8)


def allocated(work: Callable[[], object]) -> int:
    """The most bytes that PyTorch held at once during `work`, beyond what it held before."""
    with torch.profiler.profile(activities=[torch.profiler.ProfilerActivity.CPU], profile_memory=True) as p:
        kept = work()
    del kept
    held = most = 0
    events: Any = p.profiler.kineto_results.events()
    for e in sorted((e for e in events if e.name() == "[memory]"), key=lambda e: e.start_ns()):
        held += e.nbytes()
        most = max(most, held)
    return most


@pytest.mark.parametrize("dtype", TOLERANCE)
def test_the_loss_keeps_to_its_budget(dtype: torch.dtype) -> None:
    lists, places = 6, 300
    scores = torch.randn(lists, places, dtype=dtype)
    grades, mask = torch.randint(0, 4, (lists, places)), torch.ones(lists, places, dtype=torch.bool)

    def step(budget: int) -> int:
        s = scores.clone().requires_grad_()
        return allocated(lambda: pairwise_logistic(s, grades, mask, budget).backward())  # type: ignore[no-untyped-call]

    whole, budget = table_bytes(lists, places, places, dtype), 1024 * 1024
    #: A few tables of scores, which grow with the batch and not with its square.
    beside = 16 * lists * places * 8
    assert whole / 2 < step(whole) <= whole + beside
    assert step(budget) <= budget + beside < whole / 4


def test_impossible_comparisons_are_refused_before_memory_is_taken() -> None:
    wide = torch.zeros(1, 1).expand(1024, 4096)
    with refused("LOSS_REFUSED"):
        pairwise_logistic(wide, wide, wide > 0)
    row = torch.zeros(1, 1000)
    with refused("LOSS_REFUSED"):
        pairwise_logistic(row, row, row == 0, budget=1000)


def test_todays_batches_take_the_same_way_as_before() -> None:
    """The largest batch that a recipe can ask for fits, so no trajectory changes by this."""
    assert table_bytes(256, 64, 64, torch.float32) <= PAIR_BYTES


# The scale


def test_a_running_scale_is_the_scale() -> None:
    g = torch.Generator().manual_seed(5)
    # Far from zero with a small spread, where adding up squares would lose every digit.
    rows = torch.randn(5000, 4, generator=g, dtype=torch.float64) * torch.tensor([1.0, 1e-3, 50.0, 0.0]) + torch.tensor([0.0, 1e6, -50.0, 7.0])
    found = Running(4)
    for a, b in ((0, 0), (0, 1), (1, 3), (3, 700), (700, 700), (700, 5000)):
        found.add(rows[a:b])
    mean, spread = found.result()
    assert mean.numpy() == pytest.approx(rows.numpy().mean(0), rel=1e-12, abs=1e-12)
    assert spread.numpy() == pytest.approx(rows.numpy().std(0), rel=1e-9, abs=1e-12) and float(spread[3]) == 0
    with refused("BATCH_REFUSED"):
        Running(4).result()
    huge = Running(1)
    huge.add(torch.tensor([[1e200], [-1e200]], dtype=torch.float64))
    with refused("NOT_FINITE"):
        huge.result()


# The reader


def test_a_split_on_the_disk_is_the_split_in_memory(made: Any, data: Path, tmp_path: Path) -> None:
    write_dataset(tmp_path / "parts", made[0], made[1], made[2], 7)
    names = sorted(p.name for p in (tmp_path / "parts").glob("samples-train*"))
    assert len(names) > 3 and names[0] == "samples-train.00000.jsonl"
    samples, labels, manifest = made
    split = {e["id"]: e["split"] for e in manifest["entries"]}
    own = [(s, labels[s.id]) for s in samples if split[s.id] == "train"]
    for root in (data, tmp_path / "parts"):
        stored = open_split(root, "training", manifest["sha256"])
        assert [(s.to_json(), k.to_json()) for s, k in stored] == [(s.to_json(), k.to_json()) for s, k in own]
        assert [s.id for s, _ in stored.read([9, 0, 20, 9])] == [own[i][0].id for i in (9, 0, 20, 9)]
        ranked = [s.id for s, k in own if k.expected == "rank"]
        assert [s.id for s, _ in stored.only_ranked()] == ranked and 0 < len(ranked) < len(own)
        assert stored.index_bytes == 105 * len(own)
        assert not stored.shares_a_family(open_split(root, "selection")) and stored.shares_a_family(stored)


def test_labels_in_another_order(data: Path, made: Any, tmp_path: Path) -> None:
    write_dataset(tmp_path / "d", *made)
    where = tmp_path / "d/labels-train.jsonl"
    where.write_text("".join(reversed(where.read_text().splitlines(keepends=True))))
    assert [(s.id, k.sample) for s, k in open_split(tmp_path / "d", "training")] == [(s.id, s.id) for s, _ in read_split(data, "training")]


def broken(root: Path, how: str) -> None:
    first, second = root / "samples-train.00000.jsonl", root / "samples-train.00001.jsonl"
    lines = first.read_bytes().splitlines(keepends=True)
    match how:
        case "a part is gone":
            second.unlink()
        case "there twice":
            (root / "samples-train.jsonl").write_bytes(first.read_bytes())
        case "cut":
            first.write_bytes(first.read_bytes()[:-20])
        case "one row less":
            first.write_bytes(b"".join(lines[1:]))
        case "one row twice":
            first.write_bytes(b"".join([*lines, lines[0]]))
        case "a row of validation":
            first.write_bytes(b"".join([*lines, (root / "samples-validation.00000.jsonl").read_bytes().splitlines(keepends=True)[0]]))
        case _:
            first.write_bytes(first.read_bytes().replace(b'"brief":"', b'"brief":"x', 1))


@pytest.mark.parametrize(("how", "code"), [
    ("a part is gone", "DATASET_INCOMPLETE"), ("there twice", "DATASET_INCOMPLETE"), ("cut", "DATASET_INCOMPLETE"),
    ("one row less", "DATASET_INCOMPLETE"), ("one row twice", "DATASET_INCOMPLETE"), ("a row of validation", "DATASET_INCOMPLETE"),
    ("changed", "DATASET_CHANGED"),
])  # fmt: skip
def test_broken_files(how: str, code: str, made: Any, tmp_path: Path) -> None:
    write_dataset(tmp_path / "d", made[0], made[1], made[2], 30)
    broken(tmp_path / "d", how)
    with refused(code):
        open_split(tmp_path / "d", "training")


def test_a_file_that_changes_after_it_was_checked(made: Any, tmp_path: Path) -> None:
    write_dataset(tmp_path / "d", *made)
    stored = open_split(tmp_path / "d", "training")
    where = tmp_path / "d/labels-train.jsonl"
    good, stored_first = where.read_bytes(), stored.read([0])
    where.write_bytes(good.replace(b'"grade":3', b'"grade":1'))
    with refused("DATASET_CHANGED"):
        stored.read(range(len(stored)))
    where.write_bytes(good)
    assert stored.read([0]) == stored_first


def test_a_permission_that_goes_while_a_split_is_looked_through(data: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    read: list[int] = []
    asked: list[int] = []
    real = files.read_labels

    def counted(value: object) -> Any:
        read.append(1)
        return real(value)

    monkeypatch.setattr(files, "read_labels", counted)

    def guard() -> None:
        asked.append(1)
        if len(asked) == 4:
            raise Refusal("TRAINING_NOT_AUTHORIZED", "withdrawn")

    with refused("TRAINING_NOT_AUTHORIZED"):
        open_split(data, "training", guard=guard)
    # Before the manifest, before row 1, before row 33, and not before row 65.
    assert len(read) == 64
    with refused("TRAINING_NOT_AUTHORIZED"):
        open_split(data, "training", guard=guard_that_refuses)
    assert len(read) == 64


def guard_that_refuses() -> None:
    raise Refusal("TRAINING_NOT_AUTHORIZED", "withdrawn")


# Reading ahead


def nothing() -> None:
    return None


@pytest.mark.parametrize("depth", [0, 1, 2, 5])
def test_ahead_keeps_the_order_and_its_bound(depth: int) -> None:
    read: list[int] = []

    def one(i: int) -> int:
        read.append(i)
        return i

    taken = []
    for i in ahead((partial(one, i) for i in range(40)), nothing, depth=depth):
        taken.append(i)
        # This one is in use, and no more than `depth` others were read.
        assert len(read) <= len(taken) + depth
    assert taken == read == list(range(40))


@pytest.mark.parametrize("depth", [0, 2])
def test_an_error_comes_at_its_place(depth: int) -> None:
    def one(i: int) -> int:
        if i == 3:
            raise ValueError("three")
        return i

    taken = []
    with pytest.raises(ValueError, match="three"):
        for i in ahead((partial(one, i) for i in range(9)), nothing, depth=depth):
            taken.append(i)
    assert taken == [0, 1, 2] and not [t for t in threading.enumerate() if t.name == "read-ahead"]


@pytest.mark.parametrize("depth", [0, 2])
@pytest.mark.parametrize("code", ["TRAINING_NOT_AUTHORIZED", "CANCELLED"])
def test_nothing_is_read_after_the_end_was_asked_for(depth: int, code: str) -> None:
    read, over = [], []

    def one(i: int) -> int:
        read.append(i)
        if i == 4:
            over.append(True)
        return i

    guard = (lambda: guard_that_refuses() if over else None) if code != "CANCELLED" else nothing
    halted = (lambda: bool(over)) if code == "CANCELLED" else (lambda: False)
    with refused(code):
        list(ahead((partial(one, i) for i in range(20)), guard, halted, depth=depth))
    assert read == [0, 1, 2, 3, 4]


def test_whoever_stops_taking_stops_the_reading() -> None:
    read: list[int] = []
    reads = ahead((partial(lambda i: read.append(i) or i, i) for i in range(1000)), nothing, depth=2)  # type: ignore[func-returns-value]
    assert [next(reads) for _ in range(3)] == [0, 1, 2]
    reads.close()  # type: ignore[attr-defined]
    after = len(read)
    assert after <= 5 and not [t for t in threading.enumerate() if t.name == "read-ahead"]


# All of it together


def eager(root: Path, size: int, seed: int, epoch: int) -> tuple[list[Batch], list[Batch]]:
    """What training did before: the whole split in memory, in the order of the files and in that of an epoch."""
    pairs = [(s.task, k) for s, k in read_split(root, "training") if k.expected == "rank"]
    order = torch.randperm(len(pairs), generator=torch.Generator().manual_seed(seed * 10_007 + epoch)).tolist()
    plain, mixed = pairs, [pairs[i] for i in order]
    return tuple([labelled(p[i : i + size]) for i in range(0, len(p), size)] for p in (plain, mixed))  # type: ignore[return-value]


@pytest.mark.parametrize("depth", [0, 2])
@pytest.mark.parametrize("name", ["pairwise-linear", "compact-set"])
def test_streamed_training_is_the_same_training(name: str, depth: int, data: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(stream, "ahead", partial(ahead, depth=depth))
    r = replace(recipe(name), batch=16)
    held = training._Data.read(data, r)
    plain, mixed = eager(data, r.batch, r.seed, 2)
    streamed = list(held.batches(held.training))
    assert len(streamed) == len(plain) == held.steps
    for a, b in zip(streamed, plain, strict=True):
        assert all(torch.equal(getattr(a, k), getattr(b, k)) for k in ("scene", "candidates", "mask", "grades"))

    model = held.model()
    for part, rows in (("scene", torch.cat([b.scene for b in plain])), ("candidate", torch.cat([b.candidates[b.mask] for b in plain]))):
        exact = rows.to(torch.float64)
        spread = exact.std(0, correction=0)
        assert torch.allclose(model.get_buffer(f"{part}_mean"), exact.mean(0).to(torch.float32), rtol=1e-6, atol=1e-7)
        wanted = torch.where(spread > 1e-6, spread, torch.ones_like(spread)).to(torch.float32)
        assert torch.allclose(model.get_buffer(f"{part}_scale"), wanted, rtol=1e-6, atol=1e-7)

    # The same batches in the same order give the same scores and gradients, bit for bit.
    for compute, batch in zip(held.epoch(model, 2), mixed, strict=True):
        found = []
        for loss in (compute(), LOSSES[r.loss](model(batch), batch.grades, batch.mask)):
            model.zero_grad(set_to_none=True)
            loss.backward()  # type: ignore[no-untyped-call]
            found.append([loss.detach(), *(p.grad.clone() for p in model.parameters() if p.grad is not None)])
        assert all(torch.equal(a, b) for a, b in zip(*found, strict=True))


def test_a_trajectory_with_reading_ahead_and_the_loss_in_parts() -> None:
    """Random numbers with random grades, so there is nothing to learn. Stopped after an epoch and gone on with."""
    r = replace(recipe("pairwise-linear"), epochs=6, patience=1000)
    numbers = [random_batch(i, lists=4, places=9) for i in range(5)]
    small = table_bytes(1, 2, 9, torch.float64)

    def go(streamed: bool, *stops: int) -> str:
        model = build(r.architecture, 1, torch.float64)
        optimizer, at, best = make_optimizer(model, r), None, None

        def loss(b: Batch) -> Tensor:
            return pairwise_logistic(model(b), b.grades, b.mask, small if streamed else PAIR_BYTES)

        def epoch(n: int) -> Iterator[Callable[[], Tensor]]:
            order = [(i + n) % 5 for i in range(5)]
            batches = ahead((partial(numbers.__getitem__, i) for i in order), nothing, depth=2) if streamed else (numbers[i] for i in order)
            for b in batches:
                yield partial(loss, b)

        for stop in (*stops, 99):
            out = fit(model, epoch, lambda: float(loss(numbers[0])), r, steps_per_epoch=5, optimizer=optimizer, progress=at, best_state=best,
                      paused=lambda stop=stop: at_epoch() >= stop, after_epoch=lambda p, _: seen.append(p.epoch))  # type: ignore[misc]  # fmt: skip
            at, best = out.progress, out.state
        assert at is not None and at.step == 30
        weights.append(copy_state(model))
        return state_digest(copy_state(model))

    seen: list[int] = []
    weights: list[dict[str, Tensor]] = []

    def at_epoch() -> int:
        return seen[-1]

    whole, again = go(True), go(True, 2, 4)
    assert whole == again
    go(False)
    # A bias shifts both of a pair alike, so its gradient is 0 but for the last bits, and AdamW turns those into tiny steps.
    assert abs(float(weights[0]["score.bias"] - weights[2]["score.bias"])) < 1e-6
    for k in set(weights[0]) - {"score.bias"}:
        assert torch.allclose(weights[0][k], weights[2][k], rtol=1e-10, atol=1e-12)


def test_validation_never_enters_the_scale(data: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    held = training._Data.read(data, recipe())
    read: list[str] = []
    real = Stored.read

    def noted(self: Stored, rows: Any) -> Any:
        read.append(self.name)
        return real(self, rows)

    monkeypatch.setattr(Stored, "read", noted)
    model = held.model()
    assert set(read) == {"train"} and len(read) == held.steps
    read.clear()
    with torch.no_grad():
        held.validate(model)
    assert set(read) == {"validation"}


def test_cancelled_while_the_data_is_read(data: Path, tmp_path: Path) -> None:
    def verify(request: Request) -> Grant:
        return Grant("made-up-for-a-test", request)

    asked: list[int] = []

    def cancelled() -> bool:
        asked.append(1)
        return len(asked) > limit

    most = 0
    for name, limit in (("at-once", 0), ("in-the-index", 3), ("in-the-scale", 12)):
        asked.clear()
        out = training.train(data, tmp_path / name, recipe(), CODE, verifier=verify, signals=training.Signals(cancelled=cancelled))
        assert (out.stop, out.state) == ("cancelled", {}) and ends(tmp_path / name) == ["running", "cancelled"] and not folders(tmp_path / name)
        # Nobody goes on asking after the answer, apart from the loop itself.
        most = max(most, len(asked) - limit)
    assert most <= 2


def test_withdrawn_while_the_data_is_read(data: Path, tmp_path: Path) -> None:
    held = read_manifest(data)["sha256"]
    assert held
    for limit in (1, 4, 12):
        left = iter(range(limit))

        def verify(request: Request, left: Iterator[int] = left) -> Grant:
            if next(left, None) is None:
                raise Refusal("TRAINING_NOT_AUTHORIZED", "withdrawn")
            return Grant("made-up-for-a-test", request)

        with refused("TRAINING_NOT_AUTHORIZED"):
            training.train(data, tmp_path / "out", recipe(), CODE, verifier=verify)
        # It never began, so nothing is there.
        assert not (tmp_path / "out").exists()


def test_a_run_cancelled_during_the_validation() -> None:
    def validate() -> float:
        raise Refusal("CANCELLED", "while it read")

    model = build("pairwise-linear/1", 0, torch.float64)
    out = fit(model, lambda _: [], validate, recipe("pairwise-linear"), steps_per_epoch=1)
    assert out.stop == "cancelled" and out.progress.epoch == 0


def test_one_family_in_both_splits_is_found(data: Path) -> None:
    train, chosen = open_split(data, "training"), open_split(data, "selection")
    mixed = replace(chosen, families=np.append(chosen.families, train.families[:1]))
    assert train.shares_a_family(mixed)
