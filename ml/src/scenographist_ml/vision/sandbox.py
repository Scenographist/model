"""Reads one untrusted file in a process of its own.

The process has limits on memory, time, files and output, starts without the
environment, and an audit hook that ends it when code asks for a socket, a
program or a file to write. That stops accidents and simple attacks. It is no
boundary against an exploit of the interpreter itself: for files from strangers,
run the whole program inside a container without a network as well.
"""

import json
import subprocess
import sys
from collections.abc import Callable, Sequence
from pathlib import Path
from typing import Any

from ..canonical import parse_json, sha256_hex
from ..errors import Refusal, need

MAX_BYTES = 32 * 1024 * 1024
MEMORY = 1024 * 1024 * 1024
SECONDS = 20
MAX_OUTPUT = 8 * 1024 * 1024

#: Loads the package by path and nothing from the working directory.
_START = "import sys; sys.path[:0] = {paths!r}; from scenographist_ml.vision.worker import main; main()"


def read_isolated(load: Callable[[], bytes], sha256: str, authorized: Callable[[], bool], kind: str, page: int = 0) -> Any:
    """Asks for permission, then loads, then checks the digest, then decodes, then asks again."""
    need(kind in ("png", "pdf"), "KIND_REFUSED", "a PNG or a PDF")
    need(authorized(), "NOT_AUTHORIZED", "the file may not be read")
    data = load()
    need(len(data) <= MAX_BYTES, "FILE_TOO_LARGE", f"over {MAX_BYTES} bytes")
    need(sha256_hex(data) == sha256, "SOURCE_DIGEST_MISMATCH", "these are not the bytes that were authorized")
    out = run_worker([kind, str(page)], data)
    # Rights can be withdrawn while a decoder runs. Then nobody gets the result.
    need(authorized(), "NOT_AUTHORIZED", "the file may not be read any more")
    return out


def run_worker(arguments: Sequence[str], data: bytes, seconds: float = SECONDS) -> Any:
    paths = [str(Path(__file__).resolve().parents[2]), *(p for p in sys.path if p.endswith("site-packages"))]
    # -B: a compiled copy of a module would be a file to write, which the reader may not do.
    command = [sys.executable, "-B", "-I", "-S", "-c", _START.format(paths=paths), *arguments]
    try:
        done = subprocess.run(command, input=data, capture_output=True, timeout=seconds, env={}, cwd="/", check=False)  # noqa: S603
    except subprocess.TimeoutExpired as error:
        raise Refusal("DECODER_TIMEOUT", "the file took too long to read") from error
    need(len(done.stdout) <= MAX_OUTPUT, "DECODER_FAILED", "too much output")
    if done.returncode != 0:
        raise Refusal("DECODER_FAILED", f"the reader stopped with {done.returncode}")
    answer = parse_json(done.stdout, MAX_OUTPUT)
    if "refused" in answer:
        raise Refusal(answer["refused"], answer["message"])
    return answer["result"]


def print_answer(value: object) -> None:
    sys.stdout.write(json.dumps(value, allow_nan=False))
    sys.stdout.flush()
