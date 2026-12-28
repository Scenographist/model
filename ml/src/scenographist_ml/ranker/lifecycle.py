"""What happened to a training run, one line for each change of state, in `run.jsonl` beside its checkpoints.

    running -> saved -> running ... -> publishing -> finished
       |         |                         |
       +---------+-------------------------+--> revoked, cancelled, timed-out, failed or paused

When several ends come together the earliest in `ENDS` counts. A line holds states, counts and digests, and never a
label, a score of a task or a name of a person. Each line names the digest of the one before it.
"""

import os
import re
import time
from collections.abc import Callable
from dataclasses import dataclass
from pathlib import Path
from typing import Any, Literal

from ..canonical import Json, canonical, parse_json, sha256_hex
from ..errors import Refusal, need

type State = Literal["running", "saved", "publishing", "revoked", "cancelled", "timed-out", "failed", "paused", "finished"]
#: The strongest first. Only `finished` leaves a ranker that can score.
ENDS: tuple[State, ...] = ("revoked", "cancelled", "timed-out", "failed", "paused", "finished")
#: After these a run goes on only under a new permission that names its paused epoch.
CAN_GO_ON: tuple[State, ...] = ("cancelled", "timed-out", "failed", "paused")
NAME = "run.jsonl"
MAX_BYTES = 4 * 1024 * 1024
_START = "0" * 64
_FIELDS = {"sequence", "previous", "run", "state", "reason", "epoch", "step", "checkpoint", "request", "grant", "atMs", "usedMs"}


@dataclass(frozen=True, slots=True)
class Line:
    state: State
    run: str
    epoch: int
    step: int
    #: Digest of the checkpoint's manifest that this line is about.
    checkpoint: str | None
    reason: str | None
    #: Milliseconds of its permitted time that the run had used, with those before a pause.
    used_ms: int = 0


def _whole_lines(data: bytes) -> list[bytes]:
    """Without a last line that a kill cut short. The state before it still holds."""
    return data.split(b"\n")[:-1]


def _read(data: bytes) -> tuple[list[Line], str]:
    lines, previous = [], _START
    for i, raw in enumerate(_whole_lines(data)):
        v: Any = parse_json(raw)
        ok = isinstance(v, dict) and set(v) == _FIELDS and v["sequence"] == i and v["previous"] == previous
        ok = ok and type(v["usedMs"]) is int and v["usedMs"] >= 0
        need(ok and v["state"] in ("running", "saved", "publishing", *ENDS), "RUN_RECORD_REFUSED", f"line {i + 1} doesn't follow the one before it")
        lines.append(Line(v["state"], v["run"], v["epoch"], v["step"], v["checkpoint"], v["reason"], v["usedMs"]))
        previous = sha256_hex(raw)
    return lines, previous


def history(out: Path) -> list[Line]:
    where = out / NAME
    if not where.exists():
        return []
    need(where.stat().st_size <= MAX_BYTES, "RUN_RECORD_REFUSED", "too long")
    return _read(where.read_bytes())[0]


class Record:
    """The only writer of the file. Whoever makes one holds the lock on the folder."""

    def __init__(self, out: Path, run: str, request_sha256: str, grant: str, now_ms: Callable[[], int] = lambda: time.time_ns() // 1_000_000) -> None:
        #: Milliseconds of its permitted time that the run has used. Whoever runs it puts its clock here.
        self.used: Callable[[], int] = lambda: 0
        self.path, self.run, self.request, self.grant, self.now = out / NAME, run, request_sha256, grant, now_ms
        data = self.path.read_bytes() if self.path.exists() else b""
        need(len(data) <= MAX_BYTES, "RUN_RECORD_REFUSED", "too long")
        lines, self.previous = _read(data)
        self.count, self.length = len(lines), len(data) - len(data.rpartition(b"\n")[2])
        self.last = lines[-1] if lines else None

    def add(self, state: State, epoch: int = 0, step: int = 0, checkpoint: str | None = None, reason: str | None = None) -> None:
        # It never gets less, so whoever only settles a record gives nothing back.
        used = max(self.used(), self.last.used_ms if self.last else 0)
        body: dict[str, Json] = {
            "sequence": self.count, "previous": self.previous, "run": self.run, "state": state, "reason": reason, "epoch": epoch, "step": step,
            "checkpoint": checkpoint, "request": self.request, "grant": self.grant, "atMs": self.now(), "usedMs": used,
        }  # fmt: skip
        raw = canonical(body).encode()
        with self.path.open("r+b" if self.path.exists() else "xb") as f:
            f.truncate(self.length)
            f.seek(self.length)
            f.write(raw + b"\n")
            f.flush()
            os.fsync(f.fileno())
        self.count, self.length, self.previous = self.count + 1, self.length + len(raw) + 1, sha256_hex(raw)
        self.last = Line(state, self.run, epoch, step, checkpoint, reason, used)

    def settle(self, best: str | None) -> Line | None:
        """What a killed run left open. A result that got its name was permitted right before, so it counts."""
        last = self.last
        if last is not None and last.state not in ENDS:
            if last.state == "publishing" and best is not None and best == last.checkpoint:
                self.add("finished", last.epoch, last.step, best, "SETTLED")
            else:
                self.add("failed", last.epoch, last.step, last.checkpoint, "INTERRUPTED")
        return self.last


def run_name(value: object) -> str:
    need(isinstance(value, str) and re.fullmatch(r"[a-z0-9][a-z0-9-]{0,63}", value), "CONFIG_REFUSED", "a run has a short name of a-z, 0-9 and -")
    return str(value)


def refuse_unfinished(directory: Path, sha256: str) -> None:
    """A checkpoint beside a record counts only if the record says that the run finished with exactly it."""
    beside = directory.resolve().parent
    lines = history(beside)
    if (beside / NAME).exists():
        need(lines, "NOT_FINISHED", "its run has an empty record")
        last = lines[-1]
        if last.state not in ("publishing", "finished") or last.checkpoint != sha256:
            raise Refusal("NOT_FINISHED", f"its run is {last.state}")
