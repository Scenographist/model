"""Measure validation, reads, authored comparison and exact replay on the checked exhibition."""

import json
import math
import resource
import statistics
from collections.abc import Callable
from time import perf_counter_ns

from scenographist_ml.affect.journey import bind_journey, compare_paths, rehearsal, view
from scenographist_ml.canonical import canonical
from scenographist_ml.dimensions.timeline.clock import TICKS
from scenographist_ml.dimensions.timeline.recording import recording
from tests.affect.journey.test_journey import FIXTURE, fixture


def main() -> None:
    context, wire, _ = fixture()
    raw = canonical(wire)
    bound = bind_journey(raw, context)
    trace = recording(
        context.timeline,
        [
            {"id": "play", "kind": "play", "at": 0},
            {"id": "threshold", "kind": "presence", "at": 6 * TICKS, "zones": ["zone-b"]},
        ],
    )
    measures: dict[str, Callable[[], object]] = {
        "bind": lambda: bind_journey(raw, context),
        "view": lambda: view(bound, "main", "main", at=7 * TICKS),
        "compare": lambda: compare_paths(bound, ("main", "main"), ("quiet", "quiet")),
        "rehearsal": lambda: rehearsal(bound, "main", "main", trace),
    }
    timings = {}
    rounds = 40
    for name, run in measures.items():
        expected = run()
        samples = []
        for _ in range(rounds):
            start = perf_counter_ns()
            actual = run()
            samples.append(perf_counter_ns() - start)
            if actual != expected:
                raise RuntimeError(f"{name} produced a different result")
        timings[name] = {
            "p50Ms": round(statistics.median(samples) / 1e6, 3),
            "p95Ms": round(sorted(samples)[math.ceil(0.95 * rounds) - 1] / 1e6, 3),
            "perSecond": round(rounds * 1e9 / sum(samples), 3),
        }
    print(
        json.dumps(
            {
                "fixture": FIXTURE.name,
                "journeySha256": bound.journey.digest(),
                "rounds": rounds,
                "workload": {"paths": len(bound.paths), "beats": sum(len(path.beats) for path in bound.paths)},
                "operations": timings,
                "peakRssKiB": resource.getrusage(resource.RUSAGE_SELF).ru_maxrss,
            },
            indent=2,
        )
    )


if __name__ == "__main__":
    main()
