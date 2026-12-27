"""A compute process for the tests. Its capabilities misbehave on request."""

import json
import os
import sys
import threading
import time

from scenographist_ml.protocol import Answer, Failure, Job, Tensor, Worker, canonical, serve


def echo(job: Job) -> Answer:
    return Answer(job.request["input"]["text"], [Tensor(t.name, t.dtype, t.shape, t.data) for t in job.tensors.values()])


def wait(job: Job) -> Answer:
    # Says that it runs, then waits until it is told to stop.
    while True:
        job.check()
        time.sleep(0.001)


def trouble(job: Job) -> Answer:
    kind = json.loads(job.request["input"]["text"])["kind"]
    if kind == "deaf":
        time.sleep(60)
    if kind == "crash":
        os._exit(9)
    if kind == "error":
        raise ValueError("a secret path")
    if kind == "refuse":
        raise Failure("INPUT_REFUSED", "not this")
    if kind == "rubbish":
        os.write(1, b"x" * 64)
        time.sleep(60)
    if kind == "print":
        print("a stray line")
    if kind == "large":
        return Answer("{}", [Tensor("x", "u8", (job.request["budget"]["maxOutputBytes"],), bytes(job.request["budget"]["maxOutputBytes"]))])
    if kind == "long":
        return Answer("x" * 1_000_001)
    if kind == "misshapen":
        return Answer("{}", [Tensor("x", "f64", (2,), b"1")])
    if kind == "environment":
        return Answer(canonical({"names": sorted(os.environ), "threads": threading.active_count()}))
    return Answer("{}")


if __name__ == "__main__":
    evidence = sys.argv[1] if len(sys.argv) > 1 else "fixture"
    serve(Worker("fixture", "1", "test", evidence, {("test.echo", 1): echo, ("test.wait", 1): wait, ("test.trouble", 1): trouble}))
