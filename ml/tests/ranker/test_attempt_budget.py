"""Public arithmetic and private temporary receipts only."""

import contextlib
import os
import signal
import subprocess
import sys
import time
from collections.abc import Iterator
from dataclasses import replace
from pathlib import Path
from typing import Any

import pytest

from scenographist_ml.canonical import parse_json
from scenographist_ml.errors import Refusal
from scenographist_ml.ranker import attempt_budget, checkpoint, train
from scenographist_ml.ranker.grant import Grant, Request

from .test_lifecycle import CODE, DATA, RECIPE, Line, line, refused

PARENT = "a" * 64
OTHER = "b" * 64


class FixtureWork(Line):
    def model(self) -> Any:
        return line()


def root_at(tmp_path: Path) -> Path:
    root = tmp_path / "authority"
    root.mkdir(mode=0o700)
    return root


def grant(root: Path, parent: str | None = None, *, run: str = "run") -> Grant:
    return Grant("arithmetic-approval" if parent is None else "fresh-resume-approval", Request("1" * 64, DATA, CODE, "2" * 64, parent, run=run), root)


def record(root: Path) -> dict[str, Any]:
    value: dict[str, Any] = parse_json(next(root.glob("*.json")).read_bytes())
    return value


def test_three_interrupted_resumes_are_charged_once_and_exhaust_the_run(tmp_path: Path) -> None:
    root = root_at(tmp_path)
    now = [100.0]

    def clock() -> float:
        return now[0]

    with attempt_budget.reserve(grant(root), 10, 4, clock) as initial:
        initial.charge_step()
        initial.next_parent = PARENT
        now[0] += 1
    for attempt_number in range(1, 4):
        with pytest.raises(OSError, match="lost the disk"), attempt_budget.reserve(grant(root, PARENT), 10, 4, clock) as resumed:
            assert resumed.previous_steps == attempt_number
            assert resumed.previous_ms == 1_000 + 3_000 * (attempt_number - 1)
            resumed.charge_step()
            now[0] += 3
            raise OSError("lost the disk")
    kept = record(root)
    assert (kept["usedMs"], kept["usedSteps"], kept["attempts"], kept["active"]) == (10_000, 4, 4, None)
    with refused("ATTEMPT_RECORD"):
        resumed.settle()
    assert record(root) == kept
    with refused("ATTEMPT_EXHAUSTED"), attempt_budget.reserve(grant(root, PARENT), 10, 4, clock):
        pytest.fail("the spent reservation was opened")


def test_parent_fork_binding_and_private_store_are_checked(tmp_path: Path) -> None:
    root = root_at(tmp_path)
    with refused("ATTEMPT_RECORD"), attempt_budget.reserve(grant(root, PARENT), 15, 5, lambda: 10.0):
        pytest.fail("unrecorded legacy pause")
    with attempt_budget.reserve(grant(root), 15, 5, lambda: 10.0) as attempt:
        attempt.next_parent = PARENT
        with refused("ATTEMPT_BUSY"), attempt_budget.reserve(grant(root), 15, 5, lambda: 10.0):
            pytest.fail("two owners")
    for named, code in ((grant(root, OTHER), "ATTEMPT_PARENT"), (grant(root, PARENT, run="other"), "ATTEMPT_RECORD")):
        with refused(code), attempt_budget.reserve(named, 15, 5, lambda: 10.0):
            pytest.fail("unbound resume")
    with refused("ATTEMPT_BINDING"), attempt_budget.reserve(grant(root, PARENT), 15, 6, lambda: 10.0):
        pytest.fail("changed cap")
    root.chmod(0o755)
    with refused("ATTEMPT_AUTHORITY"), attempt_budget.reserve(grant(root, PARENT), 15, 5, lambda: 10.0):
        pytest.fail("unreviewed or public store")


def test_a_clock_rollback_leaves_an_uncertain_reservation(tmp_path: Path) -> None:
    root = root_at(tmp_path)
    now = [100.0]
    with refused("ATTEMPT_CLOCK"), attempt_budget.reserve(grant(root), 10, 10, lambda: now[0]) as attempt:
        now[0] = 99
        attempt.charge_step()
    assert record(root)["active"] is not None
    with refused("ATTEMPT_UNCERTAIN"), attempt_budget.reserve(grant(root), 10, 10, lambda: 200):
        pytest.fail("rollback reopened the budget")


def test_hard_kill_and_two_concurrent_readers_never_regrant_work(tmp_path: Path) -> None:
    root = root_at(tmp_path)
    print_ready = "import time; print('reserved', flush=True); time.sleep(20)"
    code = (
        "from pathlib import Path\nfrom scenographist_ml.ranker import attempt_budget\n"
        "from scenographist_ml.ranker.grant import Grant, Request\n"
        f"g = Grant('arithmetic-approval', Request('1'*64, {DATA!r}, {CODE!r}, '2'*64), Path({str(root)!r}))\n"
        f"with attempt_budget.reserve(g, 10, 10, lambda: 20):\n    {print_ready}\n"
    )
    with subprocess.Popen([sys.executable, "-c", code], stdout=subprocess.PIPE, text=True) as child:
        try:
            assert child.stdout is not None and child.stdout.readline().strip() == "reserved"
            with refused("ATTEMPT_BUSY"), attempt_budget.reserve(grant(root), 10, 10, time.monotonic):
                pytest.fail("the child lost ownership while alive")
        finally:
            child.kill()
        assert child.wait(timeout=10) == -signal.SIGKILL
    with refused("ATTEMPT_UNCERTAIN"), attempt_budget.reserve(grant(root), 10, 10, time.monotonic):
        pytest.fail("a killed process got a fresh budget")
    receipt = next(root.glob("*.json"))
    receipt.write_bytes(receipt.read_bytes()[:-25])
    with refused("ATTEMPT_RECORD"), attempt_budget.reserve(grant(root), 10, 10, time.monotonic):
        pytest.fail("a torn record got a fresh budget")


def test_a_failed_settlement_never_releases_the_reservation(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    root = root_at(tmp_path)
    real = os.replace

    def replace_before_commit(src: Path, dest: Path, *args: Any, **kwargs: Any) -> None:
        if record(root)["active"]:
            raise OSError(28, "disk full")
        real(src, dest, *args, **kwargs)

    with pytest.raises(OSError, match="disk full"), attempt_budget.reserve(grant(root), 10, 10, time.monotonic):
        monkeypatch.setattr(os, "replace", replace_before_commit)
    assert record(root)["active"] is not None
    assert {p.suffix for p in root.iterdir()} == {".json", ".lock"}
    with refused("ATTEMPT_UNCERTAIN"), attempt_budget.reserve(grant(root), 10, 10, time.monotonic):
        pytest.fail("a failed settlement got a fresh budget")


def test_training_entry_keeps_time_across_failed_reads_in_different_output_folders(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    root = root_at(tmp_path)
    now = [0.0]
    r = replace(RECIPE, maxSeconds=6)
    at = [0]
    failed = [False]
    withdrawn = [False]
    work = FixtureWork()

    @contextlib.contextmanager
    def read(_root: Path, _recipe: Any, _digest: str, guard: Any) -> Iterator[Any]:
        guard()
        at[0] += 1
        now[0] += 1.5
        if failed[0]:
            raise OSError("input fault")
        yield work

    monkeypatch.setattr(train._Data, "read", read)
    monkeypatch.setattr(
        train, "request_for", lambda _, r, revision, resume, name: Request(r.digest(), DATA, revision, checkpoint.code_digest(), resume, run=name)
    )

    def verify(request: Request) -> Grant:
        if withdrawn[0]:
            raise Refusal("TRAINING_NOT_AUTHORIZED", "withdrawn")
        return Grant("synthetic-control", request, root)

    first = tmp_path / "1" / "same-run"
    out = train.train(tmp_path, first, r, CODE, verifier=verify, signals=train.Signals(paused=lambda: True, clock=lambda: now[0]))
    assert out.stop == "paused" and not out.state
    parent = first / "epoch-0001"
    digest = str(checkpoint.read_manifest(parent)["sha256"])
    failed[0] = True
    args = {"verifier": verify, "resume": parent, "resume_sha256": digest, "signals": train.Signals(clock=lambda: now[0])}
    for hop in (2, 3, 4):
        with pytest.raises(OSError, match="input fault"):
            train.train(tmp_path, tmp_path / str(hop) / "same-run", r, CODE, **args)  # type: ignore[arg-type]
        assert record(root)["usedMs"] == hop * 1500
    with refused("ATTEMPT_EXHAUSTED"):
        train.train(tmp_path, tmp_path / "5" / "same-run", r, CODE, **args)  # type: ignore[arg-type]
    withdrawn[0] = True
    with refused("TRAINING_NOT_AUTHORIZED"):
        train.train(tmp_path, tmp_path / "6" / "same-run", r, CODE, **args)  # type: ignore[arg-type]
    assert at == [4] and not list(tmp_path.rglob("best"))


def test_clean_authorized_resume_reaches_the_same_arithmetic_solution(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    root = root_at(tmp_path)
    work = FixtureWork()

    @contextlib.contextmanager
    def read(_root: Path, _recipe: Any, _digest: str, guard: Any) -> Iterator[Any]:
        guard()
        yield work

    monkeypatch.setattr(train._Data, "read", read)
    monkeypatch.setattr(
        train, "request_for", lambda _, r, revision, resume, name: Request(r.digest(), DATA, revision, checkpoint.code_digest(), resume, run=name)
    )

    def verify(request: Request) -> Grant:
        return Grant("synthetic-control", request, root)

    full = train.train(tmp_path, tmp_path / "full", RECIPE, CODE, verifier=verify, signals=train.Signals(clock=lambda: 0.0))
    cold = tmp_path / "old" / "resume"
    paused = train.train(tmp_path, cold, RECIPE, CODE, verifier=verify, signals=train.Signals(paused=lambda: True, clock=lambda: 0.0))
    assert paused.stop == "paused"
    parent = cold / "epoch-0001"
    resumed = train.train(
        tmp_path,
        tmp_path / "new" / "resume",
        RECIPE,
        CODE,
        verifier=verify,
        resume=parent,
        resume_sha256=str(checkpoint.read_manifest(parent)["sha256"]),
        signals=train.Signals(clock=lambda: 0.0),
    )
    assert (resumed.progress.step, resumed.progress.epoch) == (full.progress.step, full.progress.epoch)
    assert checkpoint.state_digest(resumed.state) == checkpoint.state_digest(full.state)
    assert len(list(root.glob("*.json"))) == 2


def test_budget_must_settle_before_the_trained_result_can_score(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    root = root_at(tmp_path)

    @contextlib.contextmanager
    def read(_root: Path, _recipe: Any, _digest: str, guard: Any) -> Iterator[Any]:
        guard()
        yield FixtureWork()

    def request(_data: Path, recipe: Any, revision: str, resume: str | None, name: str) -> Request:
        return Request(recipe.digest(), DATA, revision, checkpoint.code_digest(), resume, run=name)

    real_write = attempt_budget._write

    def write(path: Path, body: dict[str, Any]) -> None:
        if body["active"] is None:
            pending = tmp_path / "run" / "best"
            m = checkpoint.read_manifest(pending)
            with refused("NOT_FINISHED"):
                checkpoint.load_ranker(pending, m["sha256"])
            raise OSError(28, "disk full")
        real_write(path, body)

    monkeypatch.setattr(train._Data, "read", read)
    monkeypatch.setattr(train, "request_for", request)
    monkeypatch.setattr(attempt_budget, "_write", write)
    with pytest.raises(OSError, match="disk full"):
        train.train(tmp_path, tmp_path / "run", RECIPE, CODE, verifier=lambda q: Grant("fixture", q, root))
    assert record(root)["active"] and not (tmp_path / "run" / "best").exists()
