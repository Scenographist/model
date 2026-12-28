"""Reading row by row, measuring in parts and comparing in tiles, each against doing it all at once.

What may differ, decided before the first run: nothing for tensors, order, losses and slopes of the usual path; 1e-12 of
the value for float64 and 2e-6 for float32 where sums are made in another order (scale, tiles).
"""

import copy
import gc
import json
import math
import os
import shutil
import threading
import weakref
from collections.abc import Callable, Iterator
from dataclasses import replace
from pathlib import Path
from typing import Any

import numpy as np
import pytest
import torch
from torch import Tensor, nn

from scenographist_ml.canonical import canonical, digest_of
from scenographist_ml.data.files import read_manifest, read_split, write_dataset
from scenographist_ml.data.generate import generate
from scenographist_ml.data.labels import label
from scenographist_ml.data.schema import read_sample, sample_digest
from scenographist_ml.data.splits import build_manifest
from scenographist_ml.data.stream import MAX_PREFETCH, prefetched, rows
from scenographist_ml.errors import Refusal
from scenographist_ml.ranker import bench, lifecycle, loss
from scenographist_ml.ranker import train as training
from scenographist_ml.ranker.checkpoint import save, state_digest
from scenographist_ml.ranker.config import Recipe
from scenographist_ml.ranker.grant import Grant, Request
from scenographist_ml.ranker.loop import Progress, copy_state, fit, make_optimizer
from scenographist_ml.ranker.loss import pair_bytes, pairwise_dense, pairwise_logistic
from scenographist_ml.ranker.model import Spread, build
from scenographist_ml.ranker.spool import Spool

from .helpers import random_batch

RECIPE = Recipe("compact-set/1", "pairwise-logistic", 0.01, 0.0, 1.0, 4, 8, 0, 4, 0.0, 1000, 60, 7)
CODE = "c" * 40
CLOSE = {torch.float64: 1e-12, torch.float32: 2e-6}


def refused(code: str) -> Any:
    return pytest.raises(Refusal, match=f"^{code}:")


@pytest.fixture(scope="module")
def data(tmp_path_factory: pytest.TempPathFactory) -> Path:
    root = tmp_path_factory.mktemp("data") / "set"
    samples = generate(12, 1, "ranker-tests")
    labels = {s.id: label(s) for s in samples}
    write_dataset(root, samples, labels, build_manifest(samples, labels, "ranker-tests"))
    return root


def same(a: Any, b: Any) -> bool:
    return all(torch.equal(getattr(a, k), getattr(b, k)) for k in ("scene", "candidates", "mask", "grades"))


# Tiles


def by_hand(s: Any, grades: Any, mask: Any) -> tuple[float, Any]:
    """Loops over pairs, in Python's own numbers."""
    value, slope, lists = 0.0, np.zeros(s.shape), 0
    for row in range(len(s)):
        found = [(i, j) for i in range(s.shape[1]) for j in range(s.shape[1]) if mask[row, i] and mask[row, j] and grades[row, i] > grades[row, j]]
        lists += bool(found)
        for i, j in found:
            d = float(s[row, j] - s[row, i])
            value += (d + math.log1p(math.exp(-d)) if d > 0 else math.log1p(math.exp(d))) / len(found)
            push = 1 / (1 + math.exp(-d)) if d > -700 else 0.0
            slope[row, j] += push / len(found)
            slope[row, i] -= push / len(found)
    return value / max(1, lists), slope / max(1, lists)


def cases(dtype: torch.dtype) -> Iterator[tuple[str, Tensor, Tensor, Tensor]]:
    g = torch.Generator().manual_seed(3)
    ragged = random_batch(4, lists=6, places=9)
    s = torch.randn(6, 9, generator=g, dtype=dtype)
    yes = torch.ones(6, 9, dtype=torch.bool)
    yield "ragged", s, ragged.grades, ragged.mask
    yield "tied grades", s, torch.full((6, 9), 2), yes
    yield "tied scores", torch.zeros(6, 9, dtype=dtype), ragged.grades, ragged.mask
    yield "nothing allowed", s, ragged.grades, ~yes
    one = ~yes
    one[:, 4] = True
    yield "one place each", s, ragged.grades, one
    some = ragged.mask.clone()
    some[1:4] = False
    yield "some lists empty", s, ragged.grades, some
    yield "far apart", s * 1e4, ragged.grades, ragged.mask
    yield "one place wide", s[:, :1], ragged.grades[:, :1], ragged.mask[:, :1]


@pytest.mark.parametrize("dtype", list(CLOSE), ids=str)
@pytest.mark.parametrize("rows_at_once", [1, 2, 7, 53, 1000])
def test_tiles_give_the_same_loss_and_slope(dtype: torch.dtype, rows_at_once: int) -> None:
    for name, s, grades, mask in cases(dtype):
        budget = pair_bytes(rows_at_once, s.shape[1], dtype)
        # Masked scores are minus infinity in a real pass.
        a, b = (torch.where(mask, s, -torch.inf).requires_grad_() for _ in range(2))
        dense, tiled = pairwise_dense(a, grades, mask), pairwise_logistic(b, grades, mask, budget)
        (left,), (right,) = torch.autograd.grad(dense * 3, a), torch.autograd.grad(tiled * 3, b)
        assert tiled.dtype == dtype and torch.isfinite(right).all(), name
        assert torch.allclose(dense, tiled, rtol=CLOSE[dtype], atol=CLOSE[dtype]), name
        assert torch.allclose(left, right, rtol=CLOSE[dtype], atol=CLOSE[dtype]), name
        assert not right[~mask].any(), name
        if dtype == torch.float64:
            value, slope = by_hand(s.numpy(), grades.numpy(), mask.numpy())
            assert float(tiled.detach()) == pytest.approx(value, rel=1e-12, abs=1e-15), name
            assert right.numpy() / 3 == pytest.approx(slope, rel=1e-12, abs=1e-15), name
        if name in ("tied grades", "nothing allowed", "one place each", "one place wide"):
            assert float(tiled.detach()) == 0 and not right.any()


def test_a_tile_never_grows_over_the_budget(monkeypatch: pytest.MonkeyPatch) -> None:
    largest: list[int] = []
    real = torch.nn.functional.softplus

    def noted(x: Tensor) -> Tensor:
        largest.append(x.numel())
        return real(x)

    monkeypatch.setattr(loss, "softplus", noted)
    s, grades = torch.zeros(4, 100), torch.zeros(4, 100, dtype=torch.int64)
    yes, budget = torch.ones(4, 100, dtype=torch.bool), 50_000
    pairwise_logistic(s, grades, yes, budget)
    assert max(largest) * 20 <= budget and sum(largest) == 4 * 100 * 100
    # Refused by its size alone. The real tensor would need 4 TB of pairs.
    wide = torch.zeros(1).expand(1, 1_000_000)
    with refused("BUDGET_REFUSED"):
        pairwise_logistic(wide, wide.long(), wide.bool())


def test_the_whole_network_learns_the_same_from_tiles() -> None:
    model, b = build("compact-set/1", 5, torch.float64), random_batch(2, lists=5, places=8)
    slopes = []
    for budget in (10**9, pair_bytes(3, 8, torch.float64)):
        model.zero_grad()
        pairwise_logistic(model(b), b.grades, b.mask, budget).backward()  # type: ignore[no-untyped-call]
        slopes.append([p.grad.clone() for p in model.parameters() if p.grad is not None])
    assert slopes[0] and all(torch.allclose(x, y, rtol=1e-10, atol=1e-13) for x, y in zip(*slopes, strict=True))


# Mean and spread in parts


@pytest.mark.parametrize("cuts", [[], [1], [7, 7, 8], list(range(1, 200))])
@pytest.mark.parametrize(("shift", "size"), [(0.0, 1.0), (1e6, 1e-2), (-3.0, 1e8)])
def test_parts_measure_what_the_whole_measures(cuts: list[int], shift: float, size: float) -> None:
    x = np.random.default_rng(1).normal(size=(200, 4)) * size + shift
    s = Spread(4)
    for part in np.split(x, cuts):
        s.add(torch.tensor(part))
    # NumPy sums in another way, in long double.
    exact = x.astype(np.longdouble)
    assert s.count == 200
    assert s.mean.numpy() == pytest.approx(exact.mean(0).astype(float), rel=1e-12, abs=1e-12 * size)
    # A spread of 1e-2 beside a million has lost 8 of 16 digits before anybody measures it.
    assert s.spread().numpy() == pytest.approx(exact.std(0).astype(float), rel=1e-7 if shift == 1e6 else 1e-12)


def test_a_measurement_that_cannot_be() -> None:
    s = Spread(1)
    s.add(torch.ones(1, 1))
    with refused("BATCH_REFUSED"):
        s.spread()
    s.add(torch.full((1, 1), 1e200, dtype=torch.float64))
    with refused("NOT_FINITE"):
        s.spread()
    model, b = build("compact-set/1", 0), random_batch(1, dtype=torch.float32)
    before = state_digest(model.state_dict())

    def broken() -> Iterator[Any]:
        yield b
        raise Refusal("CANCELLED", "in the middle")

    with refused("CANCELLED"):
        model.fit_scale(broken())
    assert state_digest(model.state_dict()) == before


# Rows, and the file with the numbers


def test_rows_are_those_of_the_reader_that_holds_everything(data: Path) -> None:
    manifest = read_manifest(data)
    for purpose in ("training", "selection", "evaluation"):
        assert list(rows(data, purpose, manifest)) == read_split(data, purpose)
    with refused("PURPOSE_REFUSED"):
        next(rows(data, "everything", manifest))  # type: ignore[arg-type]


def damage(root: Path, how: str) -> None:
    samples, labels, own = root / "samples-train.jsonl", root / "labels-train.jsonl", root / "samples-validation.jsonl"
    first, second, *rest = samples.read_text().splitlines(keepends=True)
    if how == "a row twice":
        samples.write_text("".join([first, first, second, *rest]))
    elif how == "a row gone":
        samples.write_text("".join([second, *rest]))
    elif how == "a row of validation":
        samples.write_text(own.read_text().splitlines(keepends=True)[0] + "".join([first, second, *rest]))
    elif how == "two labels swapped":
        a, b, *others = map(json.loads, labels.read_text().splitlines())
        a["candidates"], b["candidates"] = b["candidates"], a["candidates"]
        labels.write_text("".join(canonical(v) + "\n" for v in (a, b, *others)))
    elif how == "a grade raised":
        found = [json.loads(line) for line in labels.read_text().splitlines()]
        next(c for v in found for c in v["candidates"].values() if c["grade"] == 0)["grade"] = 3
        labels.write_text("".join(canonical(v) + "\n" for v in found))
    elif how == "a label too many":
        labels.write_text(labels.read_text() + canonical({**json.loads(labels.read_text().splitlines()[0]), "sample": "another"}) + "\n")
    else:
        samples.write_text(first.rstrip("\n") + " " * 3_000_000 + "\n")


@pytest.mark.parametrize(("how", "code"), [
    ("a row twice", "DATASET_INCOMPLETE"), ("a row gone", "DATASET_INCOMPLETE"), ("a row of validation", "DATASET_INCOMPLETE"),
    ("two labels swapped", "DATASET_CHANGED"), ("a grade raised", "DATASET_CHANGED"), ("a label too many", "DATASET_INCOMPLETE"),
    ("a row too long", "JSON_REFUSED"),
])  # fmt: skip
def test_damaged_rows(how: str, code: str, data: Path, tmp_path: Path) -> None:
    shutil.copytree(data, tmp_path / "set")
    damage(tmp_path / "set", how)
    with refused(code), training._Data.read(tmp_path / "set", RECIPE):
        raise AssertionError("damaged data was used")


def test_a_manifest_that_hides_a_shared_family_is_refused(data: Path, tmp_path: Path) -> None:
    """Every digest is right, and the manifest gives a validation row another family than the row itself has."""
    root = tmp_path / "set"
    shutil.copytree(data, root)
    manifest: Any = json.loads((root / "manifest.json").read_text())
    ours = json.loads((root / "samples-train.jsonl").read_text().splitlines()[0])["family"]
    line, *rest = (root / "samples-validation.jsonl").read_text().splitlines()
    sample = {**json.loads(line), "family": ours}
    (root / "samples-validation.jsonl").write_text("".join(row + "\n" for row in (canonical(sample), *rest)))
    own = [json.loads(row) for row in (root / "labels-validation.jsonl").read_text().splitlines()]
    entry = next(e for e in manifest["entries"] if e["id"] == sample["id"])
    changed = next(v for v in own if v["sample"] == sample["id"])
    changed["sampleSha256"] = entry["sampleSha256"] = sample_digest(read_sample(sample))
    entry["labelsSha256"] = digest_of(changed)
    (root / "labels-validation.jsonl").write_text("".join(canonical(v) + "\n" for v in own))
    body = {k: v for k, v in manifest.items() if k != "sha256"}
    (root / "manifest.json").write_text(canonical({**body, "sha256": digest_of(body)}))
    with refused("DATASET_CHANGED"), training._Data.read(root, RECIPE):
        raise AssertionError("a family was in two splits")


def test_batches_scale_scores_and_slopes_are_those_of_before(data: Path) -> None:
    held = [p for p in read_split(data, "training") if p[1].expected == "rank"]
    old = build(RECIPE.architecture, RECIPE.seed)
    bench.eager_scale(old, bench.eager_batches(held, RECIPE.batch))
    with training._Data.read(data, RECIPE) as d:
        new = d.model()
        for (name, a), b in zip(old.state_dict().items(), new.state_dict().values(), strict=True):
            assert torch.allclose(a, b, rtol=CLOSE[torch.float32], atol=0), name
        new.load_state_dict(old.state_dict())
        for number in (0, 3):
            order = bench.eager_order(len(held), RECIPE, number)
            want = bench.eager_batches([held[i] for i in order], RECIPE.batch)
            got = list(d._batches(d.training, d.order(number)))
            assert len(got) == len(want) == d.steps and all(map(same, got, want))
            for compute, b in zip(d.epoch(new, number), want, strict=True):
                old.zero_grad()
                new.zero_grad()
                left, right = training._loss(old, b, RECIPE), compute()
                left.backward()  # type: ignore[no-untyped-call]
                right.backward()  # type: ignore[no-untyped-call]
                assert torch.equal(left, right)
                for p, q in zip(old.parameters(), new.parameters(), strict=True):
                    assert p.grad is not None and q.grad is not None and torch.equal(p.grad, q.grad)
            # From the middle of an epoch: the same rest, and nothing before it was read.
            assert all(map(same, d._batches(d.training, d.order(number)[2 * RECIPE.batch :]), want[2:]))
        assert len(list(d.epoch(new, 0, skip=d.steps))) == 0
        with refused("RESUME_REFUSED"):
            next(iter(d.epoch(new, 0, skip=d.steps + 1)))


def test_only_training_rows_set_the_scale(data: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    with training._Data.read(data, RECIPE) as d:
        read: list[int] = []
        real = d.training.read

        def noted(self: Spool, which: Any) -> Any:
            assert self is d.training
            read.extend(which)
            return real(which)

        monkeypatch.setattr(Spool, "read", noted)
        d.model()
        assert read == list(range(len(d.training)))


def test_what_stays_in_memory_is_ten_bytes_a_list(data: Path) -> None:
    with training._Data.read(data, RECIPE, ahead=2) as d:
        assert d.training.index_bytes == 10 * len(d.training) + 8
        with refused("BATCH_REFUSED"):
            d.training.read([])
        with refused("BATCH_REFUSED"):
            d.training.read([len(d.training)])
        alive: weakref.WeakSet[Tensor] = weakref.WeakSet()
        most = 0
        real = d.training.read

        def noted(which: Any) -> Any:
            b = real(which)
            alive.add(b.candidates)
            return b

        d.training.read = noted  # type: ignore[method-assign]
        for b in d._batches(d.training, d.order(0)):
            most = max(most, len(alive))
            del b
        assert 1 <= most <= 4
        gc.collect()
    # Nobody can read the numbers after the run.
    with pytest.raises(ValueError, match="closed file"):
        real([0])


def test_the_file_with_the_numbers_has_no_name(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("TMPDIR", str(tmp_path))
    monkeypatch.setattr("tempfile.tempdir", None)
    with Spool(lambda: None) as spool:
        spool.add(random_batch(0, lists=1, dtype=torch.float32))
        with refused("BATCH_REFUSED"):
            spool.add(random_batch(0, lists=2, dtype=torch.float32))
        assert not os.listdir(tmp_path) and same(spool.read([0]), random_batch(0, lists=1, dtype=torch.float32))
        monkeypatch.setattr("scenographist_ml.ranker.spool.MAX_SPOOL_BYTES", 10)
        with refused("DATASET_TOO_LARGE"):
            spool.add(random_batch(0, lists=1, dtype=torch.float32))
        assert len(spool) == 1


# Reading ahead


@pytest.mark.parametrize("depth", [0, 1, 3, MAX_PREFETCH])
def test_ahead_keeps_the_order_and_its_bound(depth: int) -> None:
    made: list[int] = []

    def source() -> Iterator[int]:
        for i in range(40):
            made.append(i)
            yield i

    for i, got in enumerate(prefetched(source(), depth)):
        assert got == i and len(made) - i <= depth + 2
    assert made == list(range(40))


def test_ahead_brings_a_fault_in_its_place_and_stops_when_nobody_reads() -> None:
    def faulty() -> Iterator[int]:
        yield from (0, 1)
        raise Refusal("DATASET_CHANGED", "row 2")

    got = []
    with refused("DATASET_CHANGED"):
        for i in prefetched(faulty(), 2):
            got.append(i)
    assert got == [0, 1]
    made: list[int] = []

    def endless() -> Iterator[int]:
        while True:
            made.append(len(made))
            yield made[-1]

    stream = prefetched(endless(), 2)
    assert next(stream) == 0
    stream.close()  # type: ignore[attr-defined]
    assert len(made) <= 4 and not [t for t in threading.enumerate() if t.name == "prefetch"]
    with refused("BUDGET_REFUSED"):
        next(prefetched([1], MAX_PREFETCH + 1))


# Going on after a stop, and stopping


def fitted(d: Any, where: list[float], start: tuple[Any, Any, Progress] | None = None, stop: Callable[[], bool] = lambda: False) -> Any:
    """Steps on a line whose points are only where a batch lies in its epoch. No grade and no feature takes part."""
    model = nn.Linear(1, 1, dtype=torch.float64)
    with torch.no_grad():
        model.weight.zero_()
        model.bias.zero_()
    optimizer = make_optimizer(model, RECIPE)
    if start:
        model.load_state_dict(start[0])
        optimizer.load_state_dict(start[1])

    def epoch(number: int) -> Iterator[Callable[[], Tensor]]:
        for b in d._batches(d.training, d.order(number)):
            x = torch.tensor([[float(b.scene.to(torch.float64).sum()) % 1]], dtype=torch.float64)
            where.append(float(x))
            yield lambda x=x: (model(x) - 3 * x + 2).square().mean()  # type: ignore[misc]

    saved: list[Any] = []

    def keep(at: Progress, _: Any) -> None:
        saved.append((copy_state(model), copy.deepcopy(optimizer.state_dict()), replace(at)))

    out = fit(model, epoch, lambda: 1.0, RECIPE, steps_per_epoch=d.steps, optimizer=optimizer, progress=replace(start[2]) if start else None,
              after_epoch=keep, cancelled=stop)  # fmt: skip
    return model, saved, out


def test_a_stopped_run_goes_on_with_the_same_batches_and_numbers(data: Path) -> None:
    with training._Data.read(data, RECIPE) as d:
        whole: list[float] = []
        model, _, out = fitted(d, whole)
        assert out.progress.step == 4 * d.steps == len(whole)
        cut: list[float] = []
        _, kept, stopped = fitted(d, cut, stop=lambda: len(cut) > 2 * d.steps + 1)
        assert stopped.stop == "cancelled" and len(kept) == 2
        rest: list[float] = []
        again, *_ = fitted(d, rest, kept[-1])
        assert whole[: 2 * d.steps] + rest == whole
        assert torch.equal(model.weight, again.weight) and torch.equal(model.bias, again.bias)


def test_a_withdrawal_or_a_cancel_while_reading_stops_the_reading(data: Path, tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    read: list[str] = []

    def noted(*given: Any) -> Any:
        for s, own in rows(*given):
            read.append(s.id)
            yield s, own

    def verifier(request: Request) -> Grant:
        if read and not cancels:
            raise Refusal("TRAINING_NOT_AUTHORIZED", "withdrawn")
        return Grant("made-up-for-a-test", request)

    monkeypatch.setattr(training, "rows", noted)
    monkeypatch.setattr(training, "fit", lambda *_, **__: pytest.fail("a step"))
    cancels = False
    with refused("TRAINING_NOT_AUTHORIZED"):
        training.train(data, tmp_path / "a", RECIPE, CODE, verifier=verifier)
    # The rest of the 32 rows that were permitted, and not one more.
    assert len(read) == 32 and not (tmp_path / "a").exists()
    read.clear()
    cancels = True
    signals = training.Signals(cancelled=lambda: bool(read))
    out = training.train(data, tmp_path / "b", RECIPE, CODE, verifier=verifier, signals=signals)
    assert (out.stop, out.state, len(read)) == ("cancelled", {}, 32)
    assert [line.state for line in lifecycle.history(tmp_path / "b")] == ["running", "cancelled"]
    assert sorted(p.name for p in (tmp_path / "b").iterdir()) == [lifecycle.NAME]


def test_reading_counts_against_the_seconds_that_were_permitted(data: Path, tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    now, read = [100.0], []

    def slow(*given: Any) -> Any:
        for s, own in rows(*given):
            read.append(s.id)
            now[0] += each
            yield s, own

    def verifier(request: Request) -> Grant:
        return Grant("made-up-for-a-test", request)

    begun: list[Progress] = []

    def noted(*_: Any, **given: Any) -> Any:
        begun.append(replace(given["progress"]))
        raise Refusal("ENOUGH", "no step is made here")

    monkeypatch.setattr(training, "rows", slow)
    monkeypatch.setattr(training, "fit", noted)
    signals = training.Signals(clock=lambda: now[0])
    each = float(RECIPE.maxSeconds)
    out = training.train(data, tmp_path / "a", RECIPE, CODE, verifier=verifier, signals=signals)
    # The rest of the 32 rows that were permitted before the time was over.
    assert (out.stop, out.state, len(read), begun) == ("seconds", {}, 32, [])
    assert [line.state for line in lifecycle.history(tmp_path / "a")] == ["running", "timed-out"]
    assert sorted(p.name for p in (tmp_path / "a").iterdir()) == [lifecycle.NAME]
    # What was read in time is not given back: the loop starts with those seconds used.
    read.clear()
    now[0], each = 100.0, 0.001
    with refused("ENOUGH"):
        training.train(data, tmp_path / "b", RECIPE, CODE, verifier=verifier, signals=signals)
    assert begun[0].seconds == pytest.approx(len(read) * each) and read


def test_every_attempt_after_a_pause_uses_the_same_seconds(data: Path, tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    """A made-up pause with random weights. No loop runs here, so no weight changes."""
    now, each, out = [100.0], [0.0], tmp_path / "run"

    def slow(*given: Any) -> Any:
        for row in rows(*given):
            now[0] += each[0]
            yield row

    def verifier(request: Request) -> Grant:
        return Grant("made-up-for-a-test", request)

    with training._Data.read(data, RECIPE) as d:
        steps, lists = d.steps, len(d.training) + len(d.validation)
    model = build(RECIPE.architecture, 1)
    optimizer = make_optimizer(model, RECIPE)
    m = save(out / "epoch-0001", "paused", copy_state(model), RECIPE, code_revision=CODE, manifest_sha256=read_manifest(data)["sha256"],
             grant="made-up-for-a-test", progress=Progress(1, steps, 1.0, 0, 20.0), optimizer=optimizer, current=copy_state(model))  # fmt: skip

    def paused_at_20() -> None:
        record = lifecycle.Record(out, "run", "none", "none")
        record.used = lambda: 20_000
        record.add("paused", 1, steps)

    paused_at_20()
    given, pause = list[float](), out / "epoch-0001"

    def noted(*args: Any, **named: Any) -> Any:
        given.append(named["progress"].seconds)
        now[0] += 1000
        # The loop looks at the time itself, so a read for it doesn't end the run as a fault.
        with torch.no_grad():
            assert math.isfinite(args[2]())
        raise Refusal("ENOUGH", "no step is made here")

    def again(out: Path = out) -> Any:
        monkeypatch.setattr(training, "rows", slow)
        monkeypatch.setattr(training, "fit", noted)
        signals = training.Signals(clock=lambda: now[0])
        paused = {"resume": pause, "resume_sha256": str(m["sha256"])}
        return training.train(data, out, RECIPE, CODE, verifier=verifier, signals=signals, **paused)  # type: ignore[arg-type]

    # 20 of 60 seconds are gone. Reading the first 32 rows takes 41 more.
    each[0] = 41 / 32
    end = again()
    assert (end.stop, end.progress.seconds, given) == ("seconds", pytest.approx(61), [])
    assert lifecycle.history(out)[-1].used_ms == 61_000
    # The next one from the same pause has nothing left, however fast it reads.
    each[0] = 0.0
    assert again().stop == "seconds" and given == []
    # Another name needs another permission, and still doesn't get back what was used beside the pause.
    assert again(tmp_path / "other").stop == "seconds" and given == []
    # Without any record the seconds in the pause itself count.
    (out / lifecycle.NAME).unlink()
    with refused("ENOUGH"):
        again(tmp_path / "third")
    assert given.pop() == pytest.approx(20)
    # Without that attempt it goes on with what the pause and the reading took.
    paused_at_20()
    each[0] = 0.01
    with refused("ENOUGH"):
        again()
    assert 20 + 0.01 * lists <= given[0] < 40


@pytest.mark.parametrize("how", ["withdrawn", "cancelled"])
def test_no_batch_is_read_ahead_after_the_end(how: str, data: Path) -> None:
    gone: list[bool] = []

    def guard() -> None:
        if gone:
            raise Refusal("TRAINING_NOT_AUTHORIZED" if how == "withdrawn" else "CANCELLED", how)

    with training._Data.read(data, RECIPE, guard=guard) as d:
        got = 0
        stream = d._batches(d.training, d.order(0))
        with refused("TRAINING_NOT_AUTHORIZED" if how == "withdrawn" else "CANCELLED"):
            for _ in stream:
                got += 1
                gone.append(True)
        # What waited already comes out, and the loop asks before it uses it. Nothing more was read.
        assert got <= 4 < d.steps
        model = nn.Linear(1, 1)
        if how == "cancelled":
            gone.clear()

            def losses(_: int) -> Iterator[Callable[[], Tensor]]:
                for _b in d._batches(d.training, d.order(0)):
                    gone.append(True)
                    yield lambda: model(torch.ones(1, 1)).sum()

            out = fit(model, losses, lambda: 0.0, RECIPE, steps_per_epoch=d.steps)
            assert out.stop == "cancelled" and out.progress.epoch == 0
            # Also when it comes while the validation is read.
            ranker = build(RECIPE.architecture, 1)
            out = fit(model, lambda _: [lambda: model(torch.ones(1, 1)).sum()], lambda: d.validate(ranker), RECIPE, steps_per_epoch=1)
            assert out.stop == "cancelled" and out.progress.epoch == 0


def test_copies_for_the_measurement_are_whole_and_say_what_they_are(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    samples = generate(12, 1, "ranker-tests")
    labels = {s.id: label(s) for s in samples}
    monkeypatch.setattr(bench, "frozen", lambda: (samples, labels, build_manifest(samples, labels, "ranker-tests")))
    digest = bench.scaled(tmp_path / "x2", 2)
    manifest = read_manifest(tmp_path / "x2")
    assert manifest["sha256"] == digest == digest_of({k: v for k, v in manifest.items() if k != "sha256"}) and manifest["copies"] == 2
    a, b = (bench.once(tmp_path / "x2", RECIPE, mode, steps=3) for mode in ("eager", "streamed"))
    for key in ("lists", "batchesReadSha256", "startingStateSha256", "lossSum", "validationSum"):
        assert a[key] == b[key], key
