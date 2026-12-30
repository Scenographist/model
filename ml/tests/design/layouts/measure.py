"""Offline replay and measurements for the original architecture layouts."""

import argparse
import json
import platform
import resource
import statistics
from collections.abc import Callable, Sequence
from dataclasses import asdict
from pathlib import Path
from time import perf_counter

from scenographist_ml.canonical import sha256_hex
from scenographist_ml.design.layouts.search import study
from scenographist_ml.planner.solver import CONFIRM, NativeSolver

from .fixtures import SCENES, authored
from .test_study import still


class Timed:
    def __init__(self, native: NativeSolver) -> None:
        self.native = native
        self.name, self.sha256 = native.name, native.sha256
        self.first: float | None = None
        self.started = perf_counter()

    def ask(self, operation: int, texts: Sequence[bytes], check: Callable[[], None]) -> bytes:
        response = self.native.ask(operation, texts, check)
        if operation == CONFIRM and self.first is None:
            self.first = (perf_counter() - self.started) * 1000
        return response


def point(times: list[float]) -> dict[str, float]:
    return {"p50": statistics.median(times), "p95": sorted(times)[(95 * len(times) + 99) // 100 - 1]}


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--program", required=True, type=Path)
    parser.add_argument("--bench", choices=SCENES)
    parser.add_argument("--fillers", type=int, default=0)
    args = parser.parse_args()
    native = NativeSolver(args.program, sha256_hex(args.program.read_bytes()))
    if not args.bench:
        rows = []
        for name in SCENES:
            programme = authored(name)
            found = study(programme, native, expected_revision=7, seed=14, cap=16, stop=still)
            rows.append({"input": asdict(programme), "study": asdict(found)})
        print(json.dumps({"schema": "scenographist-model.layout-study/v1", "nativeSha256": native.sha256, "rows": rows}, sort_keys=True))
        return

    programme = authored(args.bench, fillers=args.fillers)
    first, total, topologies = [], [], []
    programmes = set()
    for seed in range(14, 34):
        timer = Timed(native)
        found = study(programme, timer, expected_revision=7, seed=seed, cap=16, stop=still)
        total.append((perf_counter() - timer.started) * 1000)
        assert timer.first is not None
        first.append(timer.first)
        topologies.append(len(found.options))
        programmes.add(found.programme)
    print(
        json.dumps(
            {
                "schema": "scenographist-model.layout-study-measurement/v1",
                "programSha256": native.sha256,
                "programmeSha256": sorted(programmes),
                "machine": platform.machine(),
                "kernel": platform.release(),
                "python": platform.python_version(),
                "scene": args.bench,
                "seeds": list(range(14, 34)),
                "blocks": len(programme.blocks),
                "cap": 16,
                "topologies": topologies,
                "firstConfirmedMs": point(first),
                "wholeStudyMs": point(total),
                "parentPeakKiB": resource.getrusage(resource.RUSAGE_SELF).ru_maxrss,
                "largestChildPeakKiB": resource.getrusage(resource.RUSAGE_CHILDREN).ru_maxrss,
            },
            sort_keys=True,
        )
    )


if __name__ == "__main__":
    main()
