"""Private, authority-owned reservation for one logical ranker run."""

import contextlib
import math
import os
import stat
import tempfile
from collections.abc import Callable, Iterator
from dataclasses import dataclass, field
from pathlib import Path
from threading import Lock
from typing import Any

from ..canonical import Json, canonical, digest_of, parse_json
from ..errors import Refusal, need
from ..runtime.artifacts import read_file
from .grant import Grant

_SCHEMA = "scenographist-model.attempt-budget/v1"
_FIELDS = {"schema", "binding", "usedMs", "usedSteps", "attempts", "parent", "active", "finished"}
_LIMIT = 8192


def _digest(value: object) -> bool:
    return isinstance(value, str) and len(value) == 64 and all(c in "0123456789abcdef" for c in value)


def _identity(grant: Grant, seconds: int, steps: int) -> str:
    q = grant.request
    return digest_of({
        "run": q.run, "purpose": q.purpose, "recipe": q.recipe_sha256, "data": q.manifest_sha256,
        "revision": q.code_revision, "code": q.code_sha256, "seconds": seconds, "steps": steps,
    })  # fmt: skip


def _read(where: Path, binding: str, ceiling_ms: int, ceiling_steps: int) -> dict[str, Any]:
    try:
        stored = parse_json(read_file(where.parent, where.name, _LIMIT), _LIMIT)
    except Refusal as error:
        raise Refusal("ATTEMPT_RECORD", "the authority's reservation is missing or unreadable") from error
    need(isinstance(stored, dict) and set(stored) == _FIELDS | {"sha256"}, "ATTEMPT_RECORD", "wrong reservation fields")
    body = {key: value for key, value in stored.items() if key != "sha256"}
    need(digest_of(body) == stored["sha256"] and body["schema"] == _SCHEMA, "ATTEMPT_RECORD", "the reservation was damaged")
    need(body["binding"] == binding, "ATTEMPT_BINDING", "the logical run has a different recipe, code, data or budget")
    counts = (("usedMs", ceiling_ms), ("usedSteps", ceiling_steps), ("attempts", (1 << 53) - 1))
    need(all(type(body[k]) is int and 0 <= body[k] <= limit for k, limit in counts), "ATTEMPT_RECORD", "invalid totals")
    need(body["parent"] is None or _digest(body["parent"]), "ATTEMPT_RECORD", "invalid parent")
    need(type(body["finished"]) is bool, "ATTEMPT_RECORD", "invalid terminal state")
    active = body["active"]
    if active is not None:
        need(
            isinstance(active, dict)
            and set(active) == {"grant", "parent"}
            and isinstance(active["grant"], str)
            and active["parent"] == body["parent"],
            "ATTEMPT_RECORD",
            "invalid open attempt",
        )
    return body


def _write(where: Path, body: dict[str, Json]) -> None:
    raw = (canonical({**body, "sha256": digest_of(body)}) + "\n").encode()
    need(len(raw) <= _LIMIT, "ATTEMPT_RECORD", "the reservation is too large")
    descriptor, name = tempfile.mkstemp(prefix=f".{where.name}.", dir=where.parent)
    stage = Path(name)
    try:
        with os.fdopen(descriptor, "wb") as file:
            file.write(raw)
            file.flush()
            os.fsync(file.fileno())
        stage.replace(where)
        fd = os.open(where.parent, os.O_RDONLY | os.O_DIRECTORY)
        try:
            os.fsync(fd)
        finally:
            os.close(fd)
    finally:
        stage.unlink(missing_ok=True)


@dataclass(slots=True)
class Attempt:
    """One running attempt. On uncertain termination all its remaining capacity stays reserved."""

    path: Path
    record: dict[str, Any]
    max_ms: int
    max_steps: int
    clock: Callable[[], float]
    previous_ms: int = field(init=False)
    previous_steps: int = field(init=False)
    _began: float = field(init=False)
    _last: float = field(init=False)
    _invalid_clock: bool = field(default=False, init=False)
    _guard: Lock = field(default_factory=Lock, init=False)
    _charged_steps: int = field(default=0, init=False)
    next_parent: str | None = None
    finished: bool = False
    settlement_attempted: bool = field(default=False, init=False)

    def __post_init__(self) -> None:
        self.previous_ms, self.previous_steps = self.record["usedMs"], self.record["usedSteps"]
        self._began = self._last = self.clock()
        need(math.isfinite(self._began), "ATTEMPT_CLOCK", "a finite monotonic clock is required")

    def used(self) -> float:
        with self._guard:
            now = self.clock()
            self._invalid_clock |= not math.isfinite(now) or now < self._last
            need(not self._invalid_clock, "ATTEMPT_CLOCK", "monotonic time is uncertain; the reservation stays open")
            self._last = now
            return self.previous_ms / 1000 + (now - self._began)

    def charge_step(self) -> None:
        need(self.used() < self.max_ms / 1000, "OUT_OF_TIME", "the run's cumulative seconds were spent")
        need(self.previous_steps + self._charged_steps < self.max_steps, "ATTEMPT_STEPS", "the run's cumulative steps were spent")
        # Even if the optimizer faults, its attempted update consumes a step.
        self._charged_steps += 1

    def settle(self) -> None:
        need(not self.settlement_attempted, "ATTEMPT_RECORD", "settlement already attempted")
        self.settlement_attempted = True
        observed = _read(self.path, self.record["binding"], self.max_ms, self.max_steps)
        need(observed == self.record and observed["active"] is not None, "ATTEMPT_RECORD", "the reservation was already settled or changed")
        used_ms = min(self.max_ms, max(self.previous_ms, math.ceil(self.used() * 1000)))
        need(self.next_parent is None or _digest(self.next_parent), "ATTEMPT_RECORD", "invalid checkpoint for settlement")
        _write(self.path, {
            **observed, "usedMs": used_ms, "usedSteps": self.previous_steps + self._charged_steps, "active": None,
            "parent": self.next_parent or observed["parent"], "finished": self.finished,
        })  # fmt: skip


def _root(grant: Grant) -> Path:
    root = grant.attempt_root
    if root is None:
        raise Refusal("ATTEMPT_AUTHORITY", "the reviewed authority must supply a shared attempt store")
    try:
        info = root.lstat()
    except OSError as error:
        raise Refusal("ATTEMPT_AUTHORITY", "the authority's attempt store is unavailable") from error
    need(
        root.is_absolute() and stat.S_ISDIR(info.st_mode) and info.st_uid == os.geteuid() and info.st_mode & 0o077 == 0,
        "ATTEMPT_AUTHORITY",
        "a private authority-owned store is required",
    )
    return root


@contextlib.contextmanager
def reserve(grant: Grant, max_seconds: int, max_steps: int, clock: Callable[[], float]) -> Iterator[Attempt]:
    """Take the authority's lock and durably reserve the balance before any protected work."""
    try:
        import fcntl  # noqa: PLC0415 - not on Windows
    except ImportError as error:
        raise Refusal("PLATFORM_REFUSED", "attempt reservations need Linux or macOS file locks") from error
    root = _root(grant)
    stem = digest_of({"run": grant.request.run})
    path, lock = root / f"{stem}.json", root / f"{stem}.lock"
    binding = _identity(grant, max_seconds, max_steps)
    max_ms = max_seconds * 1000
    parent = grant.request.resume_sha256
    flags = os.O_RDWR | os.O_NOFOLLOW | os.O_NONBLOCK
    try:
        if parent is not None:
            fd, fresh = os.open(lock, flags), False
        else:
            try:
                fd, fresh = os.open(lock, flags | os.O_CREAT | os.O_EXCL, 0o600), True
            except FileExistsError:
                fd, fresh = os.open(lock, flags), False
    except OSError as error:
        raise Refusal("ATTEMPT_RECORD", "the logical run has no available authority lock") from error
    try:
        need(stat.S_ISREG(os.fstat(fd).st_mode), "ATTEMPT_RECORD", "the lock must be a regular file")
        try:
            fcntl.flock(fd, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except BlockingIOError as error:
            raise Refusal("ATTEMPT_BUSY", "another attempt owns this logical run") from error
        if fresh:
            need(not path.exists(), "ATTEMPT_RECORD", "a reservation exists without its original lock")
            body: dict[str, Any] = {
                "schema": _SCHEMA, "binding": binding, "usedMs": 0, "usedSteps": 0, "attempts": 0,
                "parent": None, "active": None, "finished": False,
            }  # fmt: skip
        else:
            body = _read(path, binding, max_ms, max_steps)
        need(body["active"] is None, "ATTEMPT_UNCERTAIN", "the previous attempt must be reconciled by the authority")
        need(not body["finished"], "RUN_ENDED", "this logical run already finished")
        need(body["parent"] == parent, "ATTEMPT_PARENT", "only the latest authority-recorded checkpoint may resume")
        need(body["usedMs"] < max_ms and body["usedSteps"] < max_steps, "ATTEMPT_EXHAUSTED", "the run's budget is exhausted")
        attempt = Attempt(
            path, {**body, "attempts": body["attempts"] + 1, "active": {"grant": grant.reference, "parent": parent}}, max_ms, max_steps, clock
        )
        _write(path, attempt.record)
        try:
            yield attempt
        finally:
            if not attempt.settlement_attempted:
                attempt.settle()
    finally:
        os.close(fd)
