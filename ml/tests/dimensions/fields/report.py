"""Reproduce the exact geometry and bounded synthetic field receipts."""

import argparse
import json
import statistics
import time
import tracemalloc
from dataclasses import replace
from fractions import Fraction

from scenographist_ml.data.scene import TICKS_PER_SECOND
from scenographist_ml.dimensions.fields.field import GridAxis, along, compare_at, sample, sliced
from scenographist_ml.dimensions.fields.forms import Length, extrude, profile
from scenographist_ml.errors import Refusal

from .test_fields import BASE, GATE, ROUTE, field

AXES = (
    GridAxis("x", Fraction(0), Fraction(1, 2), 8),
    GridAxis("z", Fraction(0), Fraction(1, 2), 8),
    GridAxis("y", Fraction(0), Fraction(1, 2), 4),
    GridAxis("tick", 0, TICKS_PER_SECOND, 4),
    GridAxis("q", Fraction(0), Fraction(1, 4), 4),
)


def report() -> None:
    prism = extrude(profile(((0, 0), (2, 0), (2, 3), (0, 3), (0, 0)), "m"), Length("4", "m"))
    cut = prism.section(Length("2", "m"))
    if cut is None:
        raise RuntimeError("the independently known section was absent")
    point = along(BASE, ROUTE, Fraction(5))
    changed = compare_at(field(), point, Fraction(3, 4), GATE)
    print(
        json.dumps(
            {
                "schema": "scenographist-model.design-field-replay/v1",
                "evidence": "original synthetic profiles and unitless field, no measurement",
                "rectangleMetres": [[str(v) for v in vertex] for vertex in prism.profile.vertices],
                "heightMetres": str(prism.height_m),
                "areaSquareMetres": str(prism.profile.area_m2),
                "volumeCubicMetres": str(prism.volume_m3),
                "sectionSquareMetresAt2Metres": str(cut.area_m2),
                "sharedPoint": {
                    "xyzMetres": [str(v) for v in point.xyz],
                    "tick": point.tick,
                    "q": str(point.q),
                    "routeStationMetres": 5,
                    "value": str(sample(field(), point, GATE).value),
                    "valueAtThreeQuarters": str(changed.after.value),
                    "delta": str(changed.difference),
                },
            },
            indent=2,
        )
    )


def measure() -> None:
    source = field()
    for dimensions in range(1, 6):
        axes = AXES[:dimensions]
        times = []
        for _ in range(11):
            now = time.perf_counter_ns()
            cells = sliced(source, BASE, axes, GATE)
            times.append((time.perf_counter_ns() - now) / 1e6)
        tracemalloc.start()
        sliced(source, BASE, axes, GATE)
        _, peak = tracemalloc.get_traced_memory()
        tracemalloc.stop()
        error = Fraction(0)
        for cell in cells:
            x, y, z = cell.point.xyz
            q = cell.point.q
            if not isinstance(q, Fraction) or cell.value is None:
                raise RuntimeError("the exhaustive numeric fixture returned an unavailable scalar")
            analytic = x / 4 + y + z / 4 + Fraction(cell.point.tick, 4 * TICKS_PER_SECOND) + q
            error = max(error, abs(cell.value - analytic))
        print(
            json.dumps(
                {
                    "dimensions": dimensions,
                    "cells": len(cells),
                    "runs": 11,
                    "msP50": statistics.median(times),
                    "msP95": max(times),
                    "maxAbsoluteError": str(error),
                    "peakTracedBytes": peak,
                }
            )
        )

    calls = 0

    def counted(point: object) -> Fraction:
        nonlocal calls
        calls += 1
        return Fraction(1)

    cancelled = replace(source, evaluate=counted)

    def stop() -> None:
        if calls:
            raise Refusal("CANCELLED", "a newer request arrived")

    start = time.perf_counter_ns()
    try:
        sliced(cancelled, BASE, AXES, GATE, stop=stop)
    except Refusal as refusal:
        if refusal.code != "CANCELLED":
            raise
    else:
        raise RuntimeError("the cancelled slice returned")
    print(json.dumps({"cancelAfterCells": calls, "cellsAvoided": 4096 - calls, "cancelMs": (time.perf_counter_ns() - start) / 1e6}))


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--measure", action="store_true")
    if parser.parse_args().measure:
        measure()
    else:
        report()
