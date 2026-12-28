"""Where the time of one gradient goes when another process asks for it.

PR 308 measures 65,536 rows of 64 numbers in float64, which is 34 MB for each gradient. This takes the same shape and
times the calculation alone, with the rows sent each time, and with the rows sent once.
"""

import subprocess
import sys
import time
from collections.abc import Callable
from typing import Any

import numpy as np
import torch

from ..canonical import Json
from ..errors import need
from ..evaluation.metrics import quantile

ROWS, WIDTH = 65_536, 64
type Array = np.ndarray[Any, np.dtype[np.float64]]

_CHILD = """
import sys, numpy as np, torch
torch.set_num_threads(int(sys.argv[3]))
rows, width, held = int(sys.argv[1]), int(sys.argv[2]), None
data, out = sys.stdin.buffer, sys.stdout.buffer
while kind := data.read(1):
    if kind == b"x":
        whole = bytearray(data.read(rows * (width + 1) * 8))
        held = torch.from_numpy(np.frombuffer(whole, dtype=np.float64)).reshape(rows, width + 1)
    w = torch.from_numpy(np.frombuffer(bytearray(data.read(width * 8)), dtype=np.float64)).requires_grad_()
    ((held[:, :-1] @ w - held[:, -1]) ** 2).mean().backward()
    out.write(w.grad.numpy().tobytes()); out.flush()
"""


def _table(rows: int, width: int) -> Array:
    """Small whole numbers, the last column being what is to be learned."""
    x = np.random.default_rng(7).integers(-3, 4, (rows, width)).astype(np.float64)
    want = x @ np.arange(1, width + 1, dtype=np.float64)
    return np.concatenate([x, want[:, None]], axis=1)


def _times(work: Callable[[], object], rounds: int) -> dict[str, Json]:
    ms = []
    for n in range(rounds + 3):
        start = time.perf_counter()
        work()
        if n >= 3:
            ms.append((time.perf_counter() - start) * 1e3)
    return {"count": rounds, "p50Ms": quantile(ms, 0.5), "p95Ms": quantile(ms, 0.95)}


def handover(rows: int = ROWS, width: int = WIDTH, rounds: int = 20, threads: int = 4) -> dict[str, Json]:
    """Three ways to the same gradient, which has to be that of the formula each time."""
    table = _table(rows, width)
    x, y = table[:, :-1], table[:, -1]
    weights = np.zeros(width)
    exact = 2 * x.T @ (x @ weights - y) / rows
    held = torch.from_numpy(table)
    before = torch.get_num_threads()

    def inside() -> Array:
        w = torch.zeros(width, dtype=torch.float64, requires_grad=True)
        torch.autograd.backward(((held[:, :-1] @ w - held[:, -1]) ** 2).mean())
        assert w.grad is not None  # noqa: S101 - for the type checker
        found: Array = w.grad.numpy()
        return found

    command = [sys.executable, "-c", _CHILD, str(rows), str(width), str(threads)]
    with subprocess.Popen(command, stdin=subprocess.PIPE, stdout=subprocess.PIPE) as child:  # noqa: S603 - our own interpreter
        assert child.stdin is not None and child.stdout is not None  # noqa: S101 - for the type checker
        to, back = child.stdin, child.stdout

        def ask(whole: bool) -> Array:
            to.write(b"x" + table.tobytes() if whole else b"w")
            to.write(weights.tobytes())
            to.flush()
            found: Array = np.frombuffer(back.read(width * 8), dtype=np.float64)
            return found

        try:
            torch.set_num_threads(threads)
            need(all(np.allclose(f, exact, rtol=1e-10) for f in (inside(), ask(True), ask(False))), "NOT_IN_AGREEMENT", "another gradient")
            out: dict[str, Json] = {
                "rows": rows, "width": width, "bytesSent": table.nbytes, "threads": threads, "inOneProcess": _times(inside, rounds),
                "rowsSentEachTime": _times(lambda: ask(True), rounds), "rowsSentOnce": _times(lambda: ask(False), rounds),
            }  # fmt: skip
        finally:
            torch.set_num_threads(before)
            to.close()
    return out
