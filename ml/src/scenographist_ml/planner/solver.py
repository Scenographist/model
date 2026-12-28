"""Asks the native layout solver (#230) for permitted layouts, and reads its answers strictly.

The solver is a program of this repository, `sceno-native`. It is started only if its bytes have the expected
digest, without a shell, an environment or arguments, and it is ended when the caller stops or the time is over.
Frames are those of `docs/native/interface.md`. #222 will replace them, and `Solver` is where.
"""

import contextlib
import json
import os
import struct
import subprocess
from collections.abc import Callable, Mapping, Sequence
from dataclasses import dataclass
from pathlib import Path
from typing import Any, Protocol

from ..canonical import Json, parse_json, sha256_hex
from ..errors import Refusal, need

SOLVE, CONFIRM = 7, 8
CONTRACT = "sceno.native.layouts/v1"
STATUSES = frozenset({"alternatives", "infeasible", "exhausted", "cannot-measure", "stale"})
#: Id of the layout that changes nothing. It is given when it is allowed and no other is better in every goal.
UNCHANGED = "unchanged"
MAX_QUESTION = 1024 * 1024
MAX_ANSWER = 16 * 1024 * 1024
#: Steps of the solver. Its own default is ten times as many.
STEPS = 100_000_000
_MAGIC = b"SCENONAT"
_HEAD, _ROW = struct.Struct("<8sIIQQI4s"), struct.Struct("<IIQ8s")


class Solver(Protocol):
    name: str
    #: Digest of the program, or of the file that a test reads its answers from.
    sha256: str

    def ask(self, operation: int, texts: Sequence[bytes], check: Callable[[], None]) -> bytes: ...


@dataclass(frozen=True, slots=True)
class Alternative:
    id: str
    #: Object to its slide on the floor in metres, as x and z.
    slides: Mapping[str, tuple[float, float]]
    #: Cue to the ticks by which it starts later.
    shifts: Mapping[str, int]
    #: As the solver wrote them. It wants to see the same again when it confirms.
    moves: Sequence[Json]


@dataclass(frozen=True, slots=True)
class Solved:
    status: str
    alternatives: tuple[Alternative, ...]
    #: Limit, reason and objects of each proof. Only for `infeasible`.
    conflicts: tuple[Mapping[str, Json], ...]
    answer_sha256: str


def frame(operation: int, texts: Sequence[bytes], number: int = 0, steps: int = STEPS) -> bytes:
    head = _MAGIC + struct.pack("<IIQQI", 1, operation, number, steps, len(texts))
    out = head + bytes.fromhex(sha256_hex(head))[:4]
    for tag, text in enumerate(texts, 1):
        row = struct.pack("<IIQ", tag, 1, len(text))
        out += row + bytes.fromhex(sha256_hex(row + text))[:8]
    return out + b"".join(texts)


def read_frame(raw: bytes, number: int = 0) -> list[bytes]:
    """The sections of one answer. A damaged frame, one more frame and an answer to something else are refused."""

    def bad(what: str) -> Refusal:
        return Refusal("SOLVER_FAILED", what)

    if len(raw) < _HEAD.size:
        raise bad("the answer is too short")
    magic, version, refused, asked, _, count, check = _HEAD.unpack_from(raw)
    if (magic, version, asked) != (_MAGIC, 1, number) or refused not in (0, 1) or bytes.fromhex(sha256_hex(raw[:36]))[:4] != check:
        raise bad("not an answer to this request")
    at = _HEAD.size + count * _ROW.size
    if not 1 <= count <= 32 or len(raw) < at:
        raise bad("a frame without its sections")
    sections = []
    for i in range(count):
        place = _HEAD.size + i * _ROW.size
        tag, kind, size, check = _ROW.unpack_from(raw, place)
        text = raw[at : at + size]
        if (tag, kind, len(text)) != (i + 1, 1, size) or bytes.fromhex(sha256_hex(raw[place : place + 16] + text))[:8] != check:
            raise bad("a damaged section")
        sections.append(text)
        at += size
    if at != len(raw):
        raise bad("something follows the answer")
    if refused:
        code = sections[0].decode("ascii", "replace")
        raise Refusal("SOLVER_STALE" if code == "STALE" else "SOLVER_REFUSED", code[:64])
    return sections


class NativeSolver:
    """One new process for each request, so cancelling is ending it and no request can leave something for the next."""

    name = "sceno-native"

    def __init__(self, program: Path, sha256: str, *, seconds: float = 10.0) -> None:
        self.program, self.sha256, self.seconds = program.resolve(), sha256, seconds
        self._verify()

    def _verify(self) -> None:
        need(self.program.is_file() and sha256_hex(self.program.read_bytes()) == self.sha256, "SOLVER_UNTRUSTED", "not the program of that digest")

    def ask(self, operation: int, texts: Sequence[bytes], check: Callable[[], None]) -> bytes:
        self._verify()
        check()
        child = subprocess.Popen(  # noqa: S603 - a checked program, no arguments, no shell
            [str(self.program)], stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL, env={}, cwd=os.sep,
        )  # fmt: skip
        waited = 0.0
        sent: bytes | None = frame(operation, texts)
        try:
            while True:
                try:
                    out, _ = child.communicate(sent, timeout=0.02)
                    break
                except subprocess.TimeoutExpired:
                    # What is left of it is still being written.
                    sent = None
                    waited += 0.02
                    check()
                    need(waited < self.seconds, "BUDGET_EXCEEDED", "the solver took too long")
        finally:
            if child.poll() is None:
                child.kill()
            child.wait()
            for pipe in (child.stdin, child.stdout):
                if pipe is not None:
                    # What was not sent to an ended program can't be sent any more.
                    with contextlib.suppress(BrokenPipeError):
                        pipe.close()
        need(child.returncode == 0 and len(out) <= MAX_ANSWER, "SOLVER_FAILED", "the solver ended without an answer")
        return read_frame(out)[0]


def _shape(ok: object) -> None:
    need(ok, "SOLVER_FAILED", "an answer of another shape")


def _answer(raw: bytes, question_sha256: str) -> dict[str, Any]:
    value = parse_json(raw)
    if not isinstance(value, dict) or value.get("contract") != CONTRACT:
        raise Refusal("SOLVER_FAILED", "an answer of another shape")
    need(value.get("problem") == question_sha256, "SOLVER_FAILED", "an answer to another question")
    return value


def _whole(value: object) -> bool:
    return type(value) is int


def _alternative(value: Any) -> Alternative:
    _shape(isinstance(value, dict) and isinstance(value.get("id"), str) and isinstance(value.get("moves"), list))
    slides: dict[str, tuple[float, float]] = {}
    shifts: dict[str, int] = {}
    for m in value["moves"]:
        _shape(isinstance(m, dict))
        if set(m) == {"object", "by"}:
            by = m["by"]
            _shape(isinstance(by, list) and len(by) == 2 and all(isinstance(v, int | float) and not isinstance(v, bool) for v in by))
            _shape(m["object"] not in slides)
            slides[str(m["object"])] = (float(by[0]), float(by[1]))
        else:
            _shape(set(m) == {"cue", "ticks"} and _whole(m["ticks"]) and m["cue"] not in shifts)
            shifts[str(m["cue"])] = m["ticks"]
    return Alternative(value["id"], slides, shifts, tuple(value["moves"]))


def solve(solver: Solver, question: bytes, check: Callable[[], None]) -> Solved:
    need(len(question) <= MAX_QUESTION, "QUESTION_TOO_LARGE", f"over {MAX_QUESTION} bytes")
    raw = solver.ask(SOLVE, [question], check)
    value = _answer(raw, sha256_hex(question))
    status = value.get("status")
    _shape(status in STATUSES)
    found = value.get("alternatives", [])
    _shape(isinstance(found, list) and bool(found) is (status == "alternatives"))
    alternatives = tuple(_alternative(a) for a in found)
    _shape(len({a.id for a in alternatives}) == len(alternatives) and all(a.moves or a.id == UNCHANGED for a in alternatives))
    conflicts = value.get("conflicts", []) if status == "infeasible" else []
    _shape(isinstance(conflicts, list) and all(isinstance(c, dict) for c in conflicts) and bool(conflicts) is (status == "infeasible"))
    proofs = tuple({"limit": str(c.get("limit")), "why": str(c.get("why")), "ids": [str(i) for i in c.get("ids", [])]} for c in conflicts)
    return Solved(str(status), alternatives, proofs, sha256_hex(raw))


def confirm(solver: Solver, question: bytes, order: Sequence[Alternative], check: Callable[[], None]) -> str:
    """Has the solver check a chosen order again. Gives the digest of its answer, or refuses."""
    asked: list[Json] = [{"id": a.id, "moves": list(a.moves)} for a in order]
    # Numbers go back as Python writes them, shortest and exact, so that the solver reads the same ones.
    raw = solver.ask(CONFIRM, [question, json.dumps({"problem": sha256_hex(question), "order": asked}).encode()], check)
    got = _answer(raw, sha256_hex(question)).get("order")
    _shape(isinstance(got, list) and len(got) == len(order))
    for a, g in zip(order, got or [], strict=True):
        _shape(isinstance(g, dict) and g.get("id") == a.id and g.get("moves") == list(a.moves))
        need(g.get("failures") == [], "SOLVER_REFUSED", "a layout did not pass the second time")
    return sha256_hex(raw)
