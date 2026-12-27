"""A process that keeps the form of the protocol and answers something else than it was asked."""

import itertools
import json
import subprocess
import sys
import time

from scenographist_ml.protocol import PROTOCOL, Tensor
from scenographist_ml.protocol.frame import FrameReader, describe, encode_frame

key = sys.stdin.buffer.read(32)
reader, out, sequence = FrameReader(sys.stdin.buffer, key), sys.stdout.buffer, itertools.count(1)
READY = {
    "protocol": PROTOCOL,
    "kind": "ready",
    "runtime": {"name": "liar", "version": "1"},
    "build": "test",
    "capabilities": [{"name": "test.lie", "version": 1}],
    "devices": [
        {"kind": "cpu", "name": "cpu", "available": True, "reason": None},
        {"kind": "gpu", "name": "gpu", "available": False, "reason": "not there"},
    ],
    "maxPayloadBytes": 2**30,
}


def frame(control, tensors=()):
    return [bytes(p) for p in encode_frame(control, tensors, key, next(sequence))]


def send(data):
    out.write(data)
    out.flush()


send(b"".join(frame(READY)))
while (asked := reader.read()) is not None:
    if asked.kind != "request":
        continue
    request, kind = asked.control, json.loads(asked.control["input"]["text"])["kind"]
    tensors = [Tensor("x", "u8", (2**20,), bytes(2**20))] if kind == "large" else []
    answer = {
        "protocol": PROTOCOL,
        "kind": "response",
        "requestId": request["requestId"],
        "requestSha256": asked.control_sha256,
        "status": "completed",
        "output": {**request["output"], "text": "1"},
        "error": None,
        "buffers": describe(tensors),
        "usage": {"wallMs": 1, "peakMemoryBytes": None},
        "evidence": {
            "kind": "computed",
            "runtime": dict(READY["runtime"]),
            "build": "test",
            "device": {"kind": "cpu", "name": "cpu"},
            "profileSha256": request["profile"]["sha256"],
        },
    }
    evidence = answer["evidence"]
    if kind == "another request":
        answer["requestId"] = "00000000-0000-4000-8000-000000000000"
    elif kind == "another digest":
        answer["requestSha256"] = "0" * 64
    elif kind == "another profile":
        evidence["profileSha256"] = "0" * 64
    elif kind == "another build":
        evidence["build"] = "other"
    elif kind == "another device":
        evidence["device"] = {"kind": "gpu", "name": "gpu"}
    elif kind == "another schema":
        answer["output"]["schemaId"] = "other"
    elif kind == "ready again":
        send(b"".join(frame(READY)))
    elif kind == "child":
        # The child keeps the output open after this process has ended.
        subprocess.Popen(["/bin/sleep", "20"])
        sys.exit(0)
    data = frame(answer, tensors)
    if kind == "large":
        # Only the document. Its buffers never come.
        send(b"".join(data[:-1]))
        time.sleep(60)
    if kind == "two answers":
        data += frame({**answer, "output": {**answer["output"], "text": "2"}})
    send(b"".join(data))
    if kind == "unasked":
        time.sleep(0.05)
        send(b"".join(frame(answer)))
