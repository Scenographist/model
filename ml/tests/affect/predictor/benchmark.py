"""Reproduce the cohort controls and measure the same CPU model arms."""

import json
import resource
import sys
import tracemalloc
from statistics import median, quantiles
from time import perf_counter

from scenographist_ml.affect.predictor import evaluate
from scenographist_ml.affect.predictor.contract import ARMS, PARTITIONS, read_packet, read_plan
from scenographist_ml.affect.predictor.evaluation import _estimate, _fit
from scenographist_ml.canonical import canonical, digest_of

from .fixtures import CONFIG, encoded, fixture_authority, synthetic


def benchmark() -> None:
    fixture = synthetic()
    wire = encoded(fixture)
    plan = read_plan(wire[0])
    train, calibration, held = (read_packet(raw, plan, split) for split, raw in zip(PARTITIONS, wire[1:], strict=True))
    start = perf_counter()
    models = _fit(plan, train, calibration)
    fit_seconds = perf_counter() - start
    points = tuple(row.condition for row in held.cohorts)
    scopes = {}
    for arm in ARMS:
        latencies = []
        for _ in range(10):
            for point in points:
                start = perf_counter()
                _estimate(arm, point, models, plan)
                latencies.append((perf_counter() - start) * 1e6)
        tracemalloc.start()
        for point in points:
            _estimate(arm, point, models, plan)
        _, peak = tracemalloc.get_traced_memory()
        tracemalloc.stop()
        scopes[arm] = {
            "p50Microseconds": median(latencies),
            "p95Microseconds": quantiles(latencies, n=20, method="inclusive")[18],
            "cohortsPerSecond": len(latencies) * 1e6 / sum(latencies),
            "predictionTracedPeakBytes": peak,
        }
    print(
        json.dumps(
            {
                "synthetic": True,
                "fixtureSha256": digest_of(CONFIG),
                "fitAndCalibrateSeconds": fit_seconds,
                "processPeakRssKiB": resource.getrusage(resource.RUSAGE_SELF).ru_maxrss,
                "arms": scopes,
            },
            indent=2,
        )
    )


def scores() -> None:
    for kind in ("signal", "null", "shuffle"):
        fixture = synthetic(kind)
        output = evaluate(*encoded(fixture), authorize=fixture_authority(*fixture)).report()
        print(canonical({"condition": kind, "fixtureSha256": digest_of(CONFIG), "report": output}))


if __name__ == "__main__":
    if sys.argv[1:] == ["--scores"]:
        scores()
    else:
        benchmark()
