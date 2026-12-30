"""How a training run ends. It fits a line to four points under a made-up authority, and reads no data of this project."""

import json
import math
import shutil
import subprocess
import sys
from collections.abc import Callable, Iterator
from dataclasses import dataclass, replace
from functools import partial
from pathlib import Path
from typing import Any

import pytest
import torch
from torch import Tensor, nn

from scenographist_ml.errors import Refusal
from scenographist_ml.ranker import checkpoint, lifecycle
from scenographist_ml.ranker.authority import request_json, signed
from scenographist_ml.ranker.checkpoint import code_digest, read_manifest, read_tensors, state_digest
from scenographist_ml.ranker.config import Recipe
from scenographist_ml.ranker.grant import Request, no_authority
from scenographist_ml.ranker.lifecycle import history, refuse_unfinished
from scenographist_ml.ranker.loop import Outcome, Progress, make_optimizer
from scenographist_ml.ranker.model import weights
from scenographist_ml.ranker.train import Job, Signals, Start, alone, restore, run_job

from .test_authority import NOW, Issuer

RECIPE = Recipe("pairwise-linear/1", "pairwise-logistic", 0.1, 0.0, 100.0, 4, 1, 0, 400, 0.0, 10_000, 60, 0)
CODE, DATA = "c" * 40, "d" * 64
X = torch.tensor([[-1.0], [0.0], [1.0], [2.0]], dtype=torch.float64)
Y = 3 * X - 2


def refused(code: str) -> Any:
    return pytest.raises(Refusal, match=f"^{code}:")


class Line:
    """Three steps an epoch. `hook` runs before each of them and before each validation."""

    steps = 3

    def __init__(self) -> None:
        self.hook: Callable[[str], None] = lambda _: None
        self.asked = 0

    def loss(self, model: nn.Module) -> Tensor:
        out: Tensor = (model(X) - Y).square().mean()
        return out

    def epoch(self, model: nn.Module, number: int) -> Iterator[Callable[[], Tensor]]:
        for i in range(self.steps):
            self.hook(f"batch {number}.{i}")

            def compute(i: int = i) -> Tensor:
                self.asked += 1
                self.hook(f"loss {number}.{i}")
                return self.loss(model)

            yield compute

    def validate(self, model: nn.Module) -> float:
        self.hook("validation")
        return float(self.loss(model))


def line() -> nn.Linear:
    model = nn.Linear(1, 1, dtype=torch.float64)
    with torch.no_grad():
        model.weight.zero_()
        model.bias.zero_()
    return model


@dataclass
class Bench:
    """A run with everything a test may turn: the clock, the revocation counter, and what an operator asks for."""

    out: Path
    recipe: Recipe = RECIPE

    def __post_init__(self) -> None:
        self.issuer, self.now, self.seconds, self.data = Issuer(), NOW, 0.0, Line()
        self.cancel = self.pause = False
        self.signals = Signals(lambda: self.cancel, lambda: self.pause, lambda: self.seconds)

    def request(self, resume: str | None = None) -> Request:
        return Request(self.recipe.digest(), DATA, CODE, code_digest(), resume, run=self.out.name)

    def verifier(self, request: Request, **changes: Any) -> Any:
        budgets = {"steps": 10_000, "seconds": 60, "parametersAtMost": 2}
        grant = self.issuer.grant(request=json.loads(json.dumps(request_json(request))), budgets=budgets, **changes)
        return signed(self.issuer.sign(grant), self.recipe, self.issuer.authority, parameters=2, now_ms=lambda: self.now)

    def run(self, resume: Path | None = None, verifier: Any = None) -> Outcome:
        """What `train` does after it read its data."""
        request = self.request(read_manifest(resume)["sha256"] if resume else None)
        verifier = verifier or self.verifier(request)
        grant = verifier(request)
        with alone(self.out, resume):
            model = line()
            optimizer = make_optimizer(model, self.recipe)
            untrained, progress, best = weights(model), Progress(), None
            if resume:
                progress, best = restore(resume, model, optimizer, request)
            job = Job(self.out, self.recipe, request, verifier, grant, self.signals)
            return run_job(job, self.data, Start(model, optimizer, untrained, progress, best))

    @property
    def states(self) -> list[str]:
        return [h.state for h in history(self.out)]

    @property
    def folders(self) -> list[str]:
        return sorted(p.name for p in self.out.iterdir() if p.is_dir())

    def at(self, moment: str, work: Callable[[], None]) -> None:
        self.data.hook = lambda now: work() if now == moment else None

    def revoke(self) -> None:
        self.issuer.now += 1


@pytest.fixture
def bench(tmp_path: Path) -> Bench:
    return Bench(tmp_path / "run-1")


def test_a_run_to_its_own_end(bench: Bench) -> None:
    out = bench.run()
    assert (out.stop, out.progress.step) == ("epochs", 12)
    assert bench.states == ["running", "saved", "saved", "saved", "saved", "publishing", "finished"]
    assert bench.folders == ["best", "epoch-0003", "epoch-0004"]
    best = read_manifest(bench.out / "best")
    assert best["kind"] == "trained" and state_digest(read_tensors(bench.out / "best", best, "weights")) == state_digest(out.state)
    refuse_unfinished(bench.out / "best", best["sha256"])
    # The record has states, counts and digests only.
    raw = [json.loads(row) for row in (bench.out / "run.jsonl").read_text().splitlines()]
    assert raw[-1]["checkpoint"] == best["sha256"] and all(set(r) == lifecycle._FIELDS for r in raw)


@pytest.mark.parametrize("end", ["cancelled", "timed-out", "paused"])
def test_an_early_end_gives_no_ranker_although_an_epoch_was_good(end: str, bench: Bench) -> None:
    def ask() -> None:
        if end == "cancelled":
            bench.cancel = True
        elif end == "timed-out":
            bench.seconds = 61.0
        else:
            bench.pause = True

    bench.at("batch 1.1", ask)
    out = bench.run()
    assert out.progress.best_epoch >= 0 and out.state == {} and bench.states[-1] == end
    assert "best" not in bench.folders and bench.folders[0] == "epoch-0001"
    # Pausing waits for the end of the epoch. The others stop at the next step, and the steps since the last epoch are lost.
    assert bench.folders == (["epoch-0001", "epoch-0002"] if end == "paused" else ["epoch-0001"])


MOMENTS = ("batch 0.0", "loss 0.0", "loss 1.1", "validation", "batch 3.2")


@pytest.mark.parametrize("moment", MOMENTS)
@pytest.mark.parametrize("how", ["revoked", "expired"])
def test_a_lost_permission_ends_the_run_and_takes_its_weights(moment: str, how: str, bench: Bench) -> None:
    def lose() -> None:
        if how == "revoked":
            bench.revoke()
        else:
            bench.now += 2000

    bench.at(moment, lose)
    before = 0

    def counted(now: str) -> None:
        nonlocal before
        if now == moment and not before:
            before = bench.data.asked + 1
            lose()

    bench.data.hook = counted
    with refused("TRAINING_NOT_AUTHORIZED"):
        bench.run()
    assert bench.states[-1] == "revoked" and bench.folders == []
    # No further batch was read.
    assert bench.data.asked <= before


def test_no_weight_changes_after_a_withdrawal_during_the_backward_pass(bench: Bench) -> None:
    seen: list[Tensor] = []
    real = bench.data.loss

    def loss(model: nn.Module) -> Tensor:
        seen[:] = [p.detach().clone() for p in model.parameters()] + [*model.parameters()]
        if bench.data.asked == 5:
            bench.revoke()
        return real(model)

    bench.data.loss = loss  # type: ignore[method-assign]
    with refused("TRAINING_NOT_AUTHORIZED"):
        bench.run()
    assert torch.equal(seen[0], seen[2]) and torch.equal(seen[1], seen[3])


def nth(n: int, work: Callable[[], None], real: Any) -> Any:
    """Calls `real`, and does `work` before the n-th time."""
    count = iter(range(1000))

    def call(*given: Any) -> Any:
        if next(count) == n:
            work()
        return real(*given)

    return call


def test_every_moment_of_publishing(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    """A withdrawal, a cancellation and a fault at each write, each sync and each line of a run of four epochs."""

    def fault() -> None:
        raise OSError(28, "no space left")

    tried = {"revoked": 0, "cancelled": 0, "failed": 0}
    real = {"write_new": checkpoint.__dict__["write_new"], "_sync": checkpoint._sync, "fsync": lifecycle.os.fsync}  # type: ignore[attr-defined]
    for name, calls in (("write_new", 18), ("_sync", 10), ("fsync", 36)):
        for n in range(calls):
            for end in tried:
                b = Bench(tmp_path / f"run-{name.strip('_').replace('_', '')}-{n}-{end}")
                works: dict[str, Callable[[], None]] = {"revoked": b.revoke, "cancelled": partial(setattr, b, "cancel", True), "failed": fault}
                with monkeypatch.context() as m:
                    where = lifecycle.os if name == "fsync" else checkpoint  # type: ignore[attr-defined]
                    m.setattr(where, name, nth(n, works[end], real[name]))
                    try:
                        b.run()
                    except (Refusal, OSError):
                        pass
                last = b.states[-1] if b.states else "nothing"
                assert not list(b.out.glob(".staging-*"))
                for folder in b.folders:
                    # Whatever has a name is whole.
                    manifest = read_manifest(b.out / folder)
                    for part in manifest["files"]:
                        read_tensors(b.out / folder, manifest, part)
                if "best" in b.folders:
                    # Only a decision that was already made survives. Anything later is a new decision.
                    assert last == "finished", (name, n, end)
                    refuse_unfinished(b.out / "best", read_manifest(b.out / "best")["sha256"])
                elif end == "revoked":
                    assert last == "revoked" and b.folders == [], (name, n)
                tried[end] += "best" not in b.folders
    assert min(tried.values()) >= 50


def test_a_run_that_goes_on_equals_one_that_never_stopped(tmp_path: Path) -> None:
    whole = Bench(tmp_path / "whole").run()
    b = Bench(tmp_path / "parts")
    b.at("batch 1.2", lambda: setattr(b, "pause", True))
    assert b.run().stop == "paused"
    b.pause, b.data = False, Line()
    # A pause asked for in the last epoch leaves nothing to do but to finish.
    b.at("batch 3.2", lambda: setattr(b, "pause", True))
    assert b.run(b.out / "epoch-0002").stop == "paused"
    b.pause, b.data = False, Line()
    end = b.run(b.out / "epoch-0004")
    assert b.data.asked == 0 and state_digest(end.state) == state_digest(whole.state)
    assert b.states[-2:] == ["publishing", "finished"] and b.states.count("paused") == 2


def test_going_on_stops_where_patience_ran_out(tmp_path: Path) -> None:
    scores = {"a": iter([1.0, 2.0, 0.0]), "b": iter([1.0, 2.0, 0.0])}
    whole, parts = (Bench(tmp_path / n, replace(RECIPE, patience=1)) for n in scores)
    whole.data.validate = lambda model: next(scores["a"])  # type: ignore[method-assign]
    assert whole.run().stop == "patience"
    parts.data.validate = lambda model: next(scores["b"])  # type: ignore[method-assign]
    parts.at("batch 1.0", lambda: setattr(parts, "pause", True))
    parts.run()
    parts.pause = False
    assert parts.run(parts.out / "epoch-0002").stop == "patience" and next(scores["b"]) == 0.0


def test_what_a_permission_is_for(bench: Bench, tmp_path: Path) -> None:
    bench.at("batch 1.2", lambda: setattr(bench, "pause", True))
    bench.run()
    bench.pause, paused = False, bench.out / "epoch-0002"
    asked = bench.data.asked
    # Of another run, for a new run only, for another pause, for another purpose, too late, and none at all.
    right = bench.request(read_manifest(paused)["sha256"])
    others = [replace(right, run="run-2"), replace(right, resume_sha256=None), replace(right, resume_sha256="0" * 64)]
    for verifier in (*(bench.verifier(o) for o in others), bench.verifier(right, purpose="serving"), no_authority):
        with refused("TRAINING_NOT_AUTHORIZED"):
            bench.run(paused, verifier)
    late = bench.verifier(right)
    bench.now += 2000
    with refused("TRAINING_NOT_AUTHORIZED"):
        bench.run(paused, late)
    bench.now = NOW
    # A changed manifest and changed bytes. Neither gets as far as a step.
    copy = tmp_path / "copy"
    shutil.copytree(bench.out, copy)
    whole = json.loads((paused / "manifest.json").read_text())
    (paused / "manifest.json").write_text(json.dumps({**whole, "progress": {**whole["progress"], "step": 5}}))
    with refused("CHECKPOINT_REFUSED"):
        bench.run(paused, bench.verifier(right))
    shutil.rmtree(paused)
    shutil.copytree(copy / "epoch-0002", paused)
    data = bytearray((paused / "optimizer.safetensors").read_bytes())
    data[-1] ^= 1
    (paused / "optimizer.safetensors").write_bytes(data)
    with pytest.raises(Refusal):
        bench.run(paused, bench.verifier(right))
    assert bench.data.asked == asked and bench.states[-1] == "paused"


def test_a_folder_is_for_one_run(bench: Bench) -> None:
    bench.at("batch 1.2", lambda: setattr(bench, "cancel", True))
    bench.run()
    bench.cancel, bench.data = False, Line()
    # A new run can't take the folder of an old one, and the old one goes on from its last epoch only.
    with refused("RUN_ENDED"):
        bench.run()
    assert bench.run(bench.out / "epoch-0001").stop == "epochs"
    with refused("RUN_ENDED"):
        bench.run(bench.out / "epoch-0004")
    gone = Bench(bench.out.parent / "run-2")
    gone.at("batch 2.0", gone.revoke)
    with refused("TRAINING_NOT_AUTHORIZED"):
        gone.run()
    # Also under a permission that holds.
    gone.issuer.now = 1
    with refused("RUN_ENDED"):
        gone.run()


def test_two_runs_at_once(bench: Bench) -> None:
    seen = []

    def second() -> None:
        with refused("RUN_BUSY"):
            Bench(bench.out).run()
        seen.append(1)

    bench.at("batch 0.1", second)
    assert bench.run().stop == "epochs" and seen


def test_a_killed_process(bench: Bench) -> None:
    """The lock goes with it, the last whole line holds, and the run is `failed` once somebody looks."""
    bench.at("batch 2.0", lambda: setattr(bench, "pause", True))
    bench.run()
    path = bench.out / "run.jsonl"
    rows = path.read_bytes().splitlines(keepends=True)
    # Killed while it wrote the line after the third epoch.
    path.write_bytes(b"".join(rows[:-1]) + rows[-1][:20])
    assert bench.states[-1] == "saved"
    code = f"import fcntl,os; h=os.open({str(bench.out)!r},os.O_RDONLY); fcntl.flock(h,fcntl.LOCK_EX); os.kill(os.getpid(),9)"
    assert subprocess.run([sys.executable, "-c", code], check=False).returncode == -9
    bench.pause = False
    assert bench.run(bench.out / "epoch-0003").stop == "epochs"
    lines = history(bench.out)
    assert (lines[4].state, lines[4].reason) == ("failed", "INTERRUPTED") and lines[-1].state == "finished"


@pytest.mark.parametrize("whole", [True, False])
def test_killed_between_the_name_and_the_last_line(whole: bool, bench: Bench) -> None:
    bench.run()
    path = bench.out / "run.jsonl"
    path.write_bytes(b"".join(path.read_bytes().splitlines(keepends=True)[:-1]))
    if not whole:
        (bench.out / "best" / "weights.safetensors").write_bytes(b"cut")
    with refused("RUN_ENDED"):
        bench.run()
    assert bench.states[-1] == "failed"
    if whole:
        assert "best" not in bench.folders
    else:
        with refused("NOT_FINISHED"):
            refuse_unfinished(bench.out / "best", "0" * 64)


def test_a_changed_record(bench: Bench, monkeypatch: pytest.MonkeyPatch) -> None:
    bench.run()
    path, best = bench.out / "run.jsonl", read_manifest(bench.out / "best")["sha256"]
    rows = path.read_bytes().splitlines(keepends=True)
    path.write_bytes(b"".join(rows[:2] + rows[3:]))
    with refused("RUN_RECORD_REFUSED"):
        history(bench.out)
    # A ranker whose run was not finished doesn't open, although its own files are right. No other way to its folder helps.
    link = bench.out.parent / "link"
    link.symlink_to(bench.out / "best")
    monkeypatch.chdir(bench.out / "best")
    for kept in (b"".join(rows[:3]), b"", rows[0][:-1]):
        path.write_bytes(kept)
        for way in (bench.out / "best", link, Path()):
            with refused("NOT_FINISHED"):
                refuse_unfinished(way, best)
    path.write_bytes(b"".join(rows))
    for way in (bench.out / "best", link, Path()):
        refuse_unfinished(way, best)


def test_an_epoch_that_got_its_name_before_a_fault_goes_with_the_permission(bench: Bench, monkeypatch: pytest.MonkeyPatch) -> None:
    """The second epoch has its name when the disk fails, and in the same moment the permission is withdrawn."""
    real = checkpoint._sync

    def sync(folder: Path) -> None:
        if folder == bench.out and (bench.out / "epoch-0002").exists():
            bench.revoke()
            raise OSError(5, "the disk is gone")
        real(folder)

    monkeypatch.setattr(checkpoint, "_sync", sync)
    with pytest.raises(OSError, match="disk"):
        bench.run()
    assert (bench.states[-1], bench.folders) == ("revoked", [])


@pytest.mark.parametrize(
    ("cancel", "seconds", "end"), [(True, 0.0, "cancelled"), (False, 99.0, "timed-out"), (True, 99.0, "cancelled"), (False, 0.0, "paused")]
)
def test_a_pause_is_the_weakest_early_end(cancel: bool, seconds: float, end: str, bench: Bench) -> None:
    def ask() -> None:
        bench.pause, bench.cancel, bench.seconds = True, cancel, seconds

    bench.at("validation", ask)
    bench.run()
    assert (bench.states[-1], bench.folders) == (end, ["epoch-0001"])


def test_the_strongest_end_counts(tmp_path: Path) -> None:
    def broken() -> None:
        raise RuntimeError

    b = Bench(tmp_path / "all")

    def everything() -> None:
        b.cancel, b.pause, b.seconds = True, True, 99.0
        b.revoke()
        broken()

    b.at("loss 1.0", everything)
    with pytest.raises(RuntimeError):
        b.run()
    assert b.states[-1] == "revoked" and b.folders == []
    c = Bench(tmp_path / "cancel")

    def two() -> None:
        c.cancel, c.seconds = True, 99.0

    c.at("batch 1.0", two)
    assert c.run().stop == "cancelled" and c.states[-1] == "cancelled"
    d = Bench(tmp_path / "fault")
    d.at("loss 1.0", broken)
    with pytest.raises(RuntimeError):
        d.run()
    assert (d.states[-1], history(d.out)[-1].reason, d.folders) == ("failed", "RuntimeError", ["epoch-0001"])
    # An authority that can't answer permits nothing.
    e = Bench(tmp_path / "mute")
    request = e.request()
    real = e.verifier(request)
    silent: list[int] = []

    def mute(r: Request) -> Any:
        if silent:
            raise ConnectionError
        return real(r)

    e.at("batch 1.0", lambda: silent.append(1))
    with pytest.raises(ConnectionError):
        e.run(None, mute)
    assert e.states[-1] == "revoked" and e.folders == []


def test_code_that_changed_during_the_run(bench: Bench, monkeypatch: pytest.MonkeyPatch) -> None:
    bench.at("batch 3.2", lambda: monkeypatch.setattr(checkpoint, "code_digest", lambda: "0" * 64))
    with refused("CODE_CHANGED"):
        bench.run()
    assert bench.states[-1] == "failed" and "best" not in bench.folders


def test_a_run_that_learned_nothing(bench: Bench) -> None:
    bench.data.validate = lambda model: math.inf  # type: ignore[method-assign]
    with refused("NOT_FINITE"):
        bench.run()
    assert bench.states == ["running", "failed"] and bench.folders == []


@pytest.mark.parametrize("name", ["", "Run", "../x", "a" * 65, "-a"])
def test_names_of_runs(name: str) -> None:
    with refused("CONFIG_REFUSED"):
        lifecycle.run_name(name)


@pytest.mark.parametrize("event", ["revoked", "cancelled", "expired", "time"])
def test_a_named_checkpoint_cannot_score_before_authorized_finish(bench: Bench, event: str, monkeypatch: pytest.MonkeyPatch) -> None:
    real = checkpoint._sync
    observed: list[str] = []

    def sync(directory: Path) -> None:
        real(directory)
        best = bench.out / "best"
        if directory != bench.out or not best.exists():
            return
        expected = read_manifest(best)["sha256"]
        try:
            refuse_unfinished(best, expected)
        except Refusal as error:
            observed.append(error.code)
        else:
            observed.append("scoreable")
        if event == "revoked":
            bench.revoke()
        elif event == "cancelled":
            bench.cancel = True
        elif event == "expired":
            bench.now += 2_000
        else:
            bench.seconds = 300.0

    monkeypatch.setattr(checkpoint, "_sync", sync)
    if event in ("revoked", "expired"):
        with refused("TRAINING_NOT_AUTHORIZED"):
            bench.run()
        assert bench.states[-1] == "revoked"
    else:
        expected = "cancelled" if event == "cancelled" else "seconds"
        assert bench.run().stop == expected
        assert bench.states[-1] == ("cancelled" if event == "cancelled" else "timed-out")
    assert observed == ["NOT_FINISHED"]
    assert "best" not in bench.folders
