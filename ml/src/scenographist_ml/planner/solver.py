"""Asks the native layout solver (#230) for permitted layouts, and reads its answers strictly.

The solver is a program of this repository, `sceno-native`. It is started only if its bytes have the expected
digest, without a shell, an environment or arguments, and it is ended when the caller stops or the time is over.
It speaks the one internal protocol (`contracts/native-compute`); `docs/native/interface.md` has its operations.
"""

import contextlib
import json
import os
import queue
import subprocess
import threading
import time
import uuid
from collections.abc import Callable, Mapping, Sequence
from dataclasses import dataclass
from pathlib import Path
from typing import Any, Protocol

from ..canonical import Json, parse_json, sha256_hex
from ..errors import Refusal, need
from ..protocol import KEY_BYTES, PROTOCOL, FrameReader, ProtocolError, Tensor, describe, encode_frame
from ..protocol.frame import Readable

SOLVE, CONFIRM = 7, 8
CONTRACT = "sceno.native.layouts/v1"
STATUSES = frozenset({"alternatives", "infeasible", "exhausted", "cannot-measure", "stale"})
#: Id of the layout that changes nothing. It is given when it is allowed and no other is better in every goal.
UNCHANGED = "unchanged"
MAX_QUESTION = 1024 * 1024
MAX_ANSWER = 16 * 1024 * 1024
#: Steps of the solver. Its own default is ten times as many.
STEPS = 100_000_000
NAMES = {SOLVE: "layout.solve", CONFIRM: "layout.confirm"}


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


def ask_frame(operation: int, texts: Sequence[bytes], key: bytes, seconds: float, steps: int = STEPS) -> tuple[str, bytes]:
    """The id of a request, and its frame. The texts go beside it as they are, so the solver digests the same bytes."""
    need(operation in NAMES and all(texts), "SOLVER_FAILED", "not a question for the solver")
    schema: dict[str, Json] = {"schemaId": "sceno-native.steps", "schemaSha256": sha256_hex(b"sceno-native.steps")}
    tensors = [Tensor(f"text_{i}", "u8", (len(t),), t) for i, t in enumerate(texts, 1)]
    request: dict[str, object] = {
        "protocol": PROTOCOL, "kind": "request", "requestId": str(uuid.uuid4()), "cancellationId": str(uuid.uuid4()),
        "caller": {"accountId": "sceno-ml-planner", "projectId": None}, "scene": None,
        "capability": {"name": NAMES[operation], "version": 1}, "profile": {"id": "none", "revision": "1", "sha256": "0" * 64},
        "budget": {"maxWallMs": max(1, int(seconds * 1000)), "maxMemoryBytes": 2**32, "maxOutputBytes": MAX_ANSWER},
        "input": {**schema, "text": json.dumps({"steps": steps}, separators=(",", ":"))}, "output": schema, "buffers": describe(tensors),
    }  # fmt: skip
    return str(request["requestId"]), b"".join(encode_frame(request, tensors, key, 1))


def read_reply(source: Readable, key: bytes, request_id: str) -> bytes:
    """The one text of the answer. Whatever is damaged, or an answer to something else, is refused."""
    reader = FrameReader(source, key, MAX_ANSWER)
    try:
        ready, reply = reader.read(), reader.read()
    except ProtocolError as error:
        raise Refusal("SOLVER_FAILED", f"a damaged answer: {error.code}") from None
    if ready is None or reply is None or (ready.kind, reply.kind) != ("ready", "response"):
        raise Refusal("SOLVER_FAILED", "the solver ended without an answer")
    ours = ready.control["runtime"]["name"] == NativeSolver.name and reply.control["requestId"] == request_id
    need(ours, "SOLVER_FAILED", "an answer to something else")
    if reply.control["status"] != "completed":
        code = str((reply.control["error"] or {}).get("code"))
        raise Refusal("SOLVER_STALE" if code == "STALE" else "SOLVER_REFUSED", code[:64])
    need([t.name for t in reply.tensors] == ["text_1"], "SOLVER_FAILED", "an answer without its text")
    return bytes(reply.tensors[0].data)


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
        key, got = os.urandom(KEY_BYTES), queue.SimpleQueue[bytes | Exception]()
        request_id, question = ask_frame(operation, texts, key, self.seconds)
        source, sink = child.stdout, child.stdin
        if source is None or sink is None:
            raise Refusal("SOLVER_FAILED", "a program without its pipes")

        def talk() -> None:
            try:
                # A program that ended early may still have said why.
                with contextlib.suppress(BrokenPipeError):
                    sink.write(key + question)
                    sink.flush()
                got.put(read_reply(source, key, request_id))
            except Exception as error:  # raised again below, in the thread that asked
                got.put(error)

        # The solver takes the end of its input as a cancellation, so the pipe stays open until the answer is here.
        thread = threading.Thread(target=talk, daemon=True)
        thread.start()
        until = time.monotonic() + self.seconds
        try:
            while True:
                try:
                    answer = got.get(timeout=0.02)
                    break
                except queue.Empty:
                    check()
                    need(time.monotonic() < until, "BUDGET_EXCEEDED", "the solver took too long")
        finally:
            child.kill()
            child.wait()
            thread.join()
            # What was not sent to an ended program can't be sent any more.
            with contextlib.suppress(BrokenPipeError):
                sink.close()
            source.close()
        if isinstance(answer, Exception):
            raise answer
        return answer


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
