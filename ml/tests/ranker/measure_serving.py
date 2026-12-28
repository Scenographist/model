"""Times and memory of the shadow comparison with random numbers in place of a model, each in a process of its own.

    uv run --locked python -m tests.ranker.measure_serving

They say what the checks cost. They say nothing about a trained ranker, whose size and machine nobody has approved.
"""

import json
import subprocess
import sys
import tempfile
import time
from pathlib import Path
from statistics import quantiles

ROUNDS = 5


def one(kind: str, where: Path) -> dict[str, float]:
    from scenographist_ml.data.files import frozen  # noqa: PLC0415
    from scenographist_ml.errors import Refusal  # noqa: PLC0415
    from scenographist_ml.planner.baseline import revision_of  # noqa: PLC0415
    from scenographist_ml.ranker.serving import beside, resident_bytes  # noqa: PLC0415

    tasks = [s.task for s in frozen()[0]][:300]
    loaded = 0.0
    before, started = resident_bytes(), time.perf_counter()
    ranker: object = Refusal("NO_MODEL", "")
    if kind == "arithmetic":
        from .arithmetic_worker import Arithmetic  # noqa: PLC0415

        ranker = Arithmetic()
    elif kind == "random-weights":
        import torch  # noqa: F401, PLC0415

        loaded = (time.perf_counter() - started) * 1000
        from .test_serving import Issuer, opened_by  # noqa: PLC0415

        started = time.perf_counter()
        ranker = opened_by(Issuer(), where, budgets__requests=10_000)
    cold = (time.perf_counter() - started) * 1000
    took = []
    for t in tasks:
        started = time.perf_counter()
        _, receipt = beside(t, revision_of(t), ranker)  # type: ignore[arg-type]
        if receipt["candidates"]:
            took.append((time.perf_counter() - started) * 1000)
    cuts = quantiles(took, n=100)
    return {
        "torchImportMs": loaded,
        "openMs": cold,
        "tasks": len(took),
        "p50Ms": cuts[49],
        "p95Ms": cuts[94],
        "residentBefore": before,
        "residentAfter": resident_bytes(),
    }


def main() -> None:
    from .test_serving import pretended  # noqa: PLC0415

    with tempfile.TemporaryDirectory() as t:
        where = pretended(Path(t) / "best")
        out = {}
        for kind in ("none", "arithmetic", "random-weights"):
            runs = []
            for _ in range(ROUNDS):
                started = time.perf_counter()
                said = subprocess.run([sys.executable, "-m", __spec__.name, kind, str(where)], capture_output=True, text=True, check=True)
                runs.append({**json.loads(said.stdout), "processMs": (time.perf_counter() - started) * 1000})
            out[kind] = {k: round(sorted(r[k] for r in runs)[ROUNDS // 2], 2) for k in runs[0]}
    print(json.dumps({"evidence": "no-model", "rounds": ROUNDS, "medians": out}, indent=2))


if __name__ == "__main__":
    if len(sys.argv) == 3:
        print(json.dumps(one(sys.argv[1], Path(sys.argv[2]))))
    else:
        main()
