"""Reproduce the synthetic scenario matrix and sample local comparison costs."""

import argparse
import json
import statistics
import time
import tracemalloc
from dataclasses import asdict, replace

from scenographist_ml.data.scene import TICKS_PER_SECOND
from scenographist_ml.dimensions.scenarios import Change, VariantChoice, compare

from .test_compare import ACCESS, AT, AXIS, QUIET, STANDARD, authored, gate

SCENES = (("gallery", 3, 4), ("stage", 4, 3), ("exhibition", 3, 5))
EDITS = (
    ("quiet", QUIET),
    ("partition", VariantChoice("standard", Change("partition", 1_500))),
    ("arrival", VariantChoice("standard", Change("arrival", TICKS_PER_SECOND))),
    ("seated", VariantChoice("standard", Change("eye-height", 900))),
    ("grade", VariantChoice("standard", Change("grade", "cool"))),
)


def report() -> None:
    rows = []
    for name, width, length in SCENES:
        scene = authored(name, width, length)
        allowed = gate(replace(ACCESS, revision=scene.revision))
        baseline = compare(scene, AXIS, STANDARD, STANDARD, AT, gate=allowed)
        effects = {}
        for edit, choice in EDITS:
            result = compare(scene, AXIS, STANDARD, choice, AT, gate=allowed)
            effects[edit] = {row.target: asdict(row.after) for row in result.trace}
        rows.append({"scene": name, "baseline": {key: asdict(value) for key, value in baseline.before.items()}, "effects": effects})
    print(
        json.dumps(
            {
                "schema": "scenographist-model.scenario-matrix/v1",
                "evidence": "original synthetic fixtures",
                "axis": AXIS.id,
                "tick": AT,
                "rows": rows,
            },
            indent=2,
        )
    )


def measure() -> None:
    scene = authored()
    allowed = gate()
    for edit, choice in EDITS:
        measurements = {}
        for label, incremental in (("incremental", True), ("full", False)):
            times = []
            for _ in range(250):
                start = time.perf_counter_ns()
                result = compare(scene, AXIS, STANDARD, choice, AT, gate=allowed, incremental=incremental)
                times.append((time.perf_counter_ns() - start) / 1_000)
            tracemalloc.start()
            compare(scene, AXIS, STANDARD, choice, AT, gate=allowed, incremental=incremental)
            _, peak = tracemalloc.get_traced_memory()
            tracemalloc.stop()
            measurements[label] = {
                "rulesEvaluated": result.computed,
                "microsecondsP50": statistics.median(times),
                "microsecondsP95": sorted(times)[237],
                "peakTracedBytes": peak,
            }
        print(json.dumps({"edit": edit, "samples": 250, **measurements}))


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--measure", action="store_true")
    if parser.parse_args().measure:
        measure()
    else:
        report()
