"""The loop of a compute process: one request at a time, cancel at any moment.

The parent starts the process, writes a 32-byte key and then frames to its input.
The process answers on its output and logs only to stderr. When the input ends,
the parent is gone and the process stops, also in the middle of a job.
"""

from __future__ import annotations

import os
import sys
import threading
import time
from collections import OrderedDict
from collections.abc import Callable, Mapping, Sequence
from dataclasses import dataclass, field
from typing import Any, BinaryIO, Final

try:
    import resource
except ImportError:  # not on Windows
    resource = None  # type: ignore[assignment]

from .contract import LIMITS, PROTOCOL, ProtocolError
from .frame import KEY_BYTES, Frame, FrameReader, Tensor, describe, encode_frame

REMEMBERED: Final = 4096
# As in the contract, /output/text.
MAX_TEXT: Final = 1_000_000


class Failure(Exception):
    """An answer that is not a result. ``status`` is refused, cancelled or failed."""

    def __init__(self, code: str, message: str, status: str = "refused") -> None:
        super().__init__(f"{code}: {message}")
        self.code = code
        self.message = message
        self.status = status


@dataclass(frozen=True, slots=True)
class Job:
    """What a handler sees. It must call ``check`` often enough to stop in time."""

    request: Mapping[str, Any]
    tensors: Mapping[str, Tensor]
    cancelled: threading.Event
    deadline: float

    def check(self) -> None:
        if self.cancelled.is_set():
            raise Failure("CANCELLED", "the caller cancelled", "cancelled")
        if time.monotonic() > self.deadline:
            raise Failure("DEADLINE_EXCEEDED", "the time budget is used up", "failed")


@dataclass(frozen=True, slots=True)
class Answer:
    text: str
    tensors: Sequence[Tensor] = ()


Handler = Callable[[Job], Answer]


@dataclass(frozen=True, slots=True)
class Worker:
    name: str
    version: str
    build: str
    """``fixture``, ``computed`` or ``model``."""
    evidence: str
    handlers: Mapping[tuple[str, int], Handler]
    profile_sha256: str | None = None
    """When set, a request for another profile is refused."""
    devices: Sequence[Mapping[str, Any]] = field(default_factory=lambda: [{"kind": "cpu", "name": "cpu", "available": True, "reason": None}])
    max_payload_bytes: int = LIMITS["payloadBytes"]


class _Channel:
    def __init__(self, out: BinaryIO, key: bytes) -> None:
        self._out = out
        self._key = key
        self._sequence = 0
        self._lock = threading.Lock()

    def send(self, control: dict[str, Any], tensors: Sequence[Tensor] = ()) -> None:
        with self._lock:
            parts = encode_frame(control, tensors, self._key, self._sequence + 1)
            self._sequence += 1
            for part in parts:
                self._out.write(part)
            self._out.flush()


def _peak_memory() -> int | None:
    # On Linux getrusage also counts the parent, from the moment before this program started.
    try:
        with open("/proc/self/status", encoding="ascii") as status:
            return next(int(line.split()[1]) * 1024 for line in status if line.startswith("VmHWM:"))
    except (OSError, StopIteration):
        pass
    if resource is None:
        return None
    peak = resource.getrusage(resource.RUSAGE_SELF).ru_maxrss
    return peak if sys.platform == "darwin" else peak * 1024


def _run(worker: Worker, frame: Frame, cancelled: threading.Event) -> tuple[dict[str, Any], Sequence[Tensor]]:
    request, started = frame.control, time.monotonic()
    budget = request["budget"]
    status = "completed"
    output: dict[str, Any] | None = None
    error: dict[str, str] | None = None
    tensors: Sequence[Tensor] = ()
    infos: list[dict[str, Any]] = []
    try:
        handler = worker.handlers.get((request["capability"]["name"], request["capability"]["version"]))
        if handler is None:
            raise Failure("CAPABILITY_NOT_SERVED", "this process does not serve that capability")
        if worker.profile_sha256 not in (None, request["profile"]["sha256"]):
            raise Failure("PROFILE_NOT_SERVED", "this process runs another profile")
        job = Job(request, {t.name: t for t in frame.tensors}, cancelled, started + budget["maxWallMs"] / 1000)
        job.check()
        answer = handler(job)
        job.check()
        size = len(answer.text.encode("utf-8")) + sum(memoryview(t.data).nbytes for t in answer.tensors)
        if size > budget["maxOutputBytes"]:
            raise Failure("OUTPUT_TOO_LARGE", f"{size} bytes; the budget is {budget['maxOutputBytes']}", "failed")
        tensors, infos = answer.tensors, describe(answer.tensors)
        output = {**request["output"], "text": answer.text}
    except Failure as failure:
        status, tensors, infos = failure.status, (), []
        error = {"code": failure.code, "message": failure.message[:1000]}
    except MemoryError:
        status, error = "failed", {"code": "MEMORY_BUDGET_EXCEEDED", "message": "out of memory"}
    except Exception as unexpected:  # a handler may not end the process
        print(f"{type(unexpected).__name__} in a handler", file=sys.stderr, flush=True)
        status, error = "failed", {"code": "INTERNAL_ERROR", "message": type(unexpected).__name__}
    device = next(d for d in worker.devices if d["available"])
    return {
        "protocol": PROTOCOL,
        "kind": "response",
        "requestId": request["requestId"],
        "requestSha256": frame.control_sha256,
        "status": status,
        "output": output,
        "error": error,
        "buffers": infos,
        "usage": {"wallMs": round((time.monotonic() - started) * 1000), "peakMemoryBytes": _peak_memory()},
        "evidence": {
            "kind": worker.evidence,
            "runtime": {"name": worker.name, "version": worker.version},
            "build": worker.build,
            "device": {"kind": device["kind"], "name": device["name"]},
            "profileSha256": request["profile"]["sha256"],
        },
    }, tensors


def _refusal(worker: Worker, frame: Frame, code: str, message: str, status: str = "refused") -> dict[str, Any]:
    def refuse(_job: Job) -> Answer:
        raise Failure(code, message, status)

    capability = frame.control["capability"]
    refusing = Worker(
        worker.name,
        worker.version,
        worker.build,
        worker.evidence,
        {(capability["name"], capability["version"]): refuse},
        None,
        worker.devices,
    )
    return _run(refusing, frame, threading.Event())[0]


def serve(worker: Worker, source: BinaryIO | None = None, sink: BinaryIO | None = None, leave: Callable[[int], None] = os._exit) -> None:
    """Serves until the input ends. Returns only when no job was running then."""
    source = sys.stdin.buffer if source is None else source
    sink = sys.stdout.buffer if sink is None else sink
    # A stray print() must not break a frame.
    sys.stdout = sys.stderr
    key = source.read(KEY_BYTES)
    if len(key) != KEY_BYTES:
        return
    channel = _Channel(sink, key)
    reader = FrameReader(source, key, worker.max_payload_bytes)
    channel.send(
        {
            "protocol": PROTOCOL,
            "kind": "ready",
            "runtime": {"name": worker.name, "version": worker.version},
            "build": worker.build,
            "capabilities": [{"name": n, "version": v} for n, v in sorted(worker.handlers)],
            "devices": [dict(d) for d in worker.devices],
            "maxPayloadBytes": worker.max_payload_bytes,
        }
    )

    lock = threading.Condition()
    waiting: list[tuple[Frame, threading.Event]] = []
    current: list[tuple[str, threading.Event]] = []
    seen: OrderedDict[str, str] = OrderedDict()
    cancelled_early: OrderedDict[str, None] = OrderedDict()
    ended = threading.Event()

    def listen() -> None:
        code = 0
        try:
            while (frame := reader.read()) is not None:
                take(frame)
                # What was sent may be private, and the next frame may be hours away.
                del frame
        except ProtocolError as error:
            print(f"channel closed: {error}", file=sys.stderr, flush=True)
            code = 3
        with lock:
            busy = bool(current)
            ended.set()
            lock.notify_all()
        if busy or code:
            leave(code)

    def take(frame: Frame) -> None:
        if frame.kind == "cancel":
            with lock:
                for cancellation, event in current:
                    if cancellation == frame.control["cancellationId"]:
                        event.set()
                        return
                cancelled_early[frame.control["cancellationId"]] = None
                if len(cancelled_early) > REMEMBERED:
                    cancelled_early.popitem(last=False)
            return
        if frame.kind != "request":
            raise ProtocolError("BAD_FRAME", "only a request or a cancel may arrive here")
        request_id = frame.control["requestId"]
        with lock:
            reused = seen.setdefault(request_id, frame.control_sha256) != frame.control_sha256
            if len(seen) > REMEMBERED:
                seen.popitem(last=False)
            busy = bool(current)
            if not reused and not busy:
                event = threading.Event()
                if cancelled_early.pop(frame.control["cancellationId"], False) is None:
                    event.set()
                current.append((frame.control["cancellationId"], event))
                waiting.append((frame, event))
                lock.notify_all()
                return
        if reused:
            channel.send(_refusal(worker, frame, "REQUEST_ID_REUSED", "this request id was used for another request"))
        else:
            channel.send(_refusal(worker, frame, "BUSY", "one request at a time"))

    threading.Thread(target=listen, name="reader", daemon=True).start()
    while True:
        with lock:
            lock.wait_for(lambda: waiting or ended.is_set())
            if not waiting:
                return
            frame, event = waiting.pop()
        control, tensors = _run(worker, frame, event)
        # The next request may come as soon as this answer is out.
        with lock:
            current.clear()
        try:
            channel.send(control, tensors)
        except ProtocolError as error:
            # Nothing was written: the answer itself is not allowed, most often because it is too long.
            large = error.code == "FRAME_TOO_LARGE" or len((control["output"] or {}).get("text", "")) > MAX_TEXT
            code = "OUTPUT_TOO_LARGE" if large else "INTERNAL_ERROR"
            channel.send(_refusal(worker, frame, code, "the answer does not fit into a frame", "failed"))
        # Neither the question nor the answer stays while the process waits.
        del frame, event, control, tensors
