"""Reads one untrusted file in a process of its own.

The process has limits on memory, time, files and output, starts without the
environment, and an audit hook that ends it when code asks for a socket, a
program or a file to write. That stops accidents and simple attacks. It is no
boundary against an exploit of the interpreter itself: for files from strangers,
run the whole program inside a container without a network as well.
"""

import contextlib
import json
import os
import selectors
import subprocess
import sys
import threading
import time
from collections.abc import Callable, Sequence
from pathlib import Path
from typing import IO, Any

from ..canonical import parse_json, sha256_hex
from ..errors import Refusal, need

MAX_BYTES = 32 * 1024 * 1024
MEMORY = 1024 * 1024 * 1024
SECONDS = 20
MAX_OUTPUT = 8 * 1024 * 1024
#: Seconds between two looks at whether the file may still be read.
WATCH_EVERY = 0.05

#: Loads the package by path and nothing from the working directory.
_START = "import sys; sys.path[:0] = {paths!r}; from scenographist_ml.vision.worker import main; main()"


def read_isolated(load: Callable[[], bytes], sha256: str, authorized: Callable[[], bool], kind: str, page: int = 0) -> Any:
    """Asks for permission, then loads, then checks the digest, then decodes and keeps asking, then asks once more."""
    need(kind in ("png", "pdf"), "KIND_REFUSED", "a PNG or a PDF")
    need(authorized(), "NOT_AUTHORIZED", "the file may not be read")
    data = load()
    need(len(data) <= MAX_BYTES, "FILE_TOO_LARGE", f"over {MAX_BYTES} bytes")
    need(sha256_hex(data) == sha256, "SOURCE_DIGEST_MISMATCH", "these are not the bytes that were authorized")

    def still() -> None:
        need(authorized(), "NOT_AUTHORIZED", "the file may not be read any more")

    out = run_worker([kind, str(page)], data, watch=still)
    # Rights can be withdrawn at the last moment too. Then nobody gets the result.
    still()
    return out


def run_worker(arguments: Sequence[str], data: bytes, seconds: float = SECONDS, watch: Callable[[], None] = lambda: None) -> Any:
    """`watch` is called again and again while the reader works. If it refuses, the reader is ended at once."""
    paths = [str(Path(__file__).resolve().parents[2]), *(p for p in sys.path if p.endswith("site-packages"))]
    # -B: a compiled copy of a module would be a file to write, which the reader may not do.
    command = [sys.executable, "-B", "-I", "-S", "-c", _START.format(paths=paths), *arguments]
    out, started = bytearray(), time.monotonic()
    with subprocess.Popen(command, stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL, env={}, cwd="/") as child:  # noqa: S603
        assert child.stdin is not None and child.stdout is not None  # noqa: S101 - for the type checker
        feeder = threading.Thread(target=_feed, args=(child.stdin, data), daemon=True)
        feeder.start()
        try:
            with selectors.DefaultSelector() as ready:
                ready.register(child.stdout, selectors.EVENT_READ)
                while True:
                    left = seconds - (time.monotonic() - started)
                    need(left > 0, "DECODER_TIMEOUT", "the file took too long to read")
                    if ready.select(min(left, WATCH_EVERY)):
                        part = os.read(child.stdout.fileno(), 1 << 16)
                        if not part:
                            break
                        out += part
                        # Counted while it arrives, so that a reader can't fill the memory of this process.
                        need(len(out) <= MAX_OUTPUT, "DECODER_FAILED", "too much output")
                    watch()
            child.wait(timeout=max(0.1, seconds - (time.monotonic() - started)))
        except subprocess.TimeoutExpired as error:
            raise Refusal("DECODER_TIMEOUT", "the file took too long to read") from error
        finally:
            child.kill()
            child.wait()
            feeder.join()
    if child.returncode != 0:
        raise Refusal("DECODER_FAILED", f"the reader stopped with {child.returncode}")
    answer = parse_json(bytes(out), MAX_OUTPUT)
    if "refused" in answer:
        raise Refusal(answer["refused"], answer["message"])
    return answer["result"]


def _feed(pipe: IO[bytes], data: bytes) -> None:
    # A reader that ends early closes its side, and its exit code says why.
    with contextlib.suppress(BrokenPipeError), pipe:
        pipe.write(data)


def print_answer(value: object) -> None:
    sys.stdout.write(json.dumps(value, allow_nan=False))
    sys.stdout.flush()
