"""The request loop in one process, over pipes. tests/native/worker.test.ts runs it as a child of the control plane."""

from __future__ import annotations

import io
import os
import threading
import unittest
import uuid
from collections.abc import Callable
from typing import Any, BinaryIO

from scenographist_ml.protocol import Answer, Failure, Frame, FrameReader, Job, Tensor, Worker, describe, encode_frame, serve

KEY = bytes(range(32))
SHA = "a" * 64


def echo(job: Job) -> Answer:
    return Answer("{}", list(job.tensors.values()))


def wait(job: Job) -> Answer:
    while True:
        job.check()


def refuse(_job: Job) -> Answer:
    raise Failure("INPUT_REFUSED", "not this")


class Parent:
    """The other end of the channel."""

    def __init__(self, worker: Worker) -> None:
        (child_in, self._out), (parent_in, child_out) = os.pipe(), os.pipe()
        self.out: BinaryIO = os.fdopen(self._out, "wb", 0)
        self.input: BinaryIO = os.fdopen(parent_in, "rb")
        self.left: list[int] = []
        streams = os.fdopen(child_in, "rb", 0), os.fdopen(child_out, "wb")

        def run() -> None:
            with streams[0], streams[1]:
                serve(worker, *streams, self.left.append)

        self.thread = threading.Thread(target=run, daemon=True)
        self.thread.start()
        self.out.write(KEY)
        self.reader = FrameReader(self.input, KEY)
        self.sequence = 0
        self.ready = self.read()

    def read(self) -> Frame:
        frame = self.reader.read()
        assert frame is not None
        return frame

    def send(self, control: dict[str, Any], tensors: tuple[Tensor, ...] = ()) -> None:
        self.sequence += 1
        self.out.write(b"".join(bytes(p) for p in encode_frame(control, tensors, KEY, self.sequence)))

    def ask(self, capability: str, tensors: tuple[Tensor, ...] = (), **change: Any) -> dict[str, Any]:
        request = {
            "protocol": "scenographist.native-compute/v1",
            "kind": "request",
            "requestId": str(uuid.uuid4()),
            "cancellationId": str(uuid.uuid4()),
            "caller": {"accountId": "a", "projectId": None},
            "scene": None,
            "capability": {"name": capability, "version": 1},
            "profile": {"id": "p", "revision": "1", "sha256": SHA},
            "budget": {"maxWallMs": 5000, "maxMemoryBytes": 2**30, "maxOutputBytes": 2**20},
            "input": {"schemaId": "in", "schemaSha256": SHA, "text": "{}"},
            "output": {"schemaId": "out", "schemaSha256": SHA},
            "buffers": describe(tensors),
            **change,
        }
        self.send(request, tensors)
        return request

    def cancel(self, request: dict[str, Any]) -> None:
        self.send({"protocol": request["protocol"], "kind": "cancel", "cancellationId": request["cancellationId"]})

    def close(self) -> None:
        self.out.close()
        self.thread.join(5)
        self.input.close()


HANDLERS: dict[tuple[str, int], Callable[[Job], Answer]] = {("test.echo", 1): echo, ("test.wait", 1): wait, ("test.refuse", 1): refuse}


class Serving(unittest.TestCase):
    def setUp(self) -> None:
        self.parent = Parent(Worker("fixture", "1", "test", "fixture", HANDLERS, SHA))
        self.addCleanup(self.parent.close)

    def code(self) -> str | None:
        error = self.parent.read().control["error"]
        return error and str(error["code"])

    def test_it_answers_with_what_it_was_given(self) -> None:
        self.assertEqual(self.parent.ready.kind, "ready")
        request = self.parent.ask("test.echo", (Tensor("x", "f32", (2, 1), b"12345678"),))
        frame = self.parent.read()
        self.assertEqual(frame.control["requestId"], request["requestId"])
        self.assertEqual([bytes(t.data) for t in frame.tensors], [b"12345678"])

    def test_refusals(self) -> None:
        self.parent.ask("test.refuse")
        self.assertEqual(self.code(), "INPUT_REFUSED")
        self.parent.ask("test.none")
        self.assertEqual(self.code(), "CAPABILITY_NOT_SERVED")
        self.parent.ask("test.echo", profile={"id": "p", "revision": "1", "sha256": "b" * 64})
        self.assertEqual(self.code(), "PROFILE_NOT_SERVED")

    def test_one_at_a_time_and_cancel(self) -> None:
        first = self.parent.ask("test.wait")
        self.parent.ask("test.echo")
        self.assertEqual(self.code(), "BUSY")
        self.parent.cancel(first)
        self.assertEqual(self.code(), "CANCELLED")
        self.parent.ask("test.echo", requestId=first["requestId"])
        self.assertEqual(self.code(), "REQUEST_ID_REUSED")

    def test_a_cancel_may_come_before_its_request(self) -> None:
        early = str(uuid.uuid4())
        self.parent.cancel({"protocol": "scenographist.native-compute/v1", "cancellationId": early})
        self.parent.ask("test.echo", cancellationId=early)
        self.assertEqual(self.code(), "CANCELLED")

    def test_a_broken_frame_ends_the_process(self) -> None:
        self.parent.out.write(b"x" * 64)
        self.parent.thread.join(5)
        self.assertEqual(self.parent.left, [3])

    def test_without_a_key_it_says_nothing(self) -> None:
        sink = io.BytesIO()
        serve(Worker("fixture", "1", "test", "fixture", HANDLERS), io.BytesIO(b"short"), sink)
        self.assertEqual(sink.getvalue(), b"")


if __name__ == "__main__":
    unittest.main()
