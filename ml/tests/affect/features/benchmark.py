"""Reproduce the CPU and memory receipt for original, two-station feature fragments."""

import argparse
import json
import math
import resource
import statistics
from pathlib import Path
from time import perf_counter_ns

from scenographist_ml.affect.features import FeatureCache, extract_features
from scenographist_ml.canonical import digest_of, sha256_hex
from tests.affect.features.test_features import CASES, allow_fixture, native_payload, pack, scenario


def measure(samples: list[int]) -> dict[str, float]:
    return {
        "p50Ms": round(statistics.median(samples) / 1e6, 3),
        "p95Ms": round(sorted(samples)[math.ceil(0.95 * len(samples)) - 1] / 1e6, 3),
        "stationsPerSecond": round(len(samples) * 1e9 / sum(samples), 3),
    }


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--batches", type=int, default=30)
    args = parser.parse_args()
    if not 3 <= args.batches <= 200:
        parser.error("--batches must be between 3 and 200")

    inputs = {case["id"]: case["data"] for case in CASES}
    scale = sha256_hex("synthetic-scale-before-edit")
    previous, current = sha256_hex("before-render"), sha256_hex("after-render")
    transition = {
        "size": [32, 32],
        "previous": [40] * 1024,
        "current": [60] * 256 + [40] * 768,
        "previousSha256": previous,
        "currentSha256": current,
    }
    workload = []
    for station in (1, 2):
        bound, dim = scenario(station, alternate=station == 2)
        rgb = [[0.125 if (x + y + station) % 4 else 0.75, 0.25, 0.5] for x in range(32) for y in range(32)]
        depth = [float(3 + (index + station) % 8) for index in range(len(rgb))]
        pcm = [0.0, 0.5, 0.0, -0.5] * 2_000
        lighting = inputs["shared-edge-wall"]["input"]
        fragments = {
            "space": pack(bound, "space", inputs[f"room-{'a' if station == 1 else 'b'}"], deps=(scale,)),
            "sight": pack(bound, "sight", native_payload(bound)),
            "materials": pack(bound, "materials", inputs["material-contrast"]),
            "image": pack(bound, "image", {**inputs["black-and-white"], "size": [32, 32], "rgb": rgb, "depthM": depth}),
            "visual-transition": pack(bound, "visual-transition", transition, deps=(previous, current)),
            "lighting": pack(bound, "lighting", {"kind": "point-source", "input": {**lighting, "lamps": lighting["lamps"] * 8}}),
            "acoustics": pack(bound, "acoustics", {**inputs["alternate-audio"], "input": {**inputs["alternate-audio"]["input"], "samples": pcm}}),
            "timing": pack(bound, "timing", inputs["cue-density-and-sync"]),
            "motion": pack(bound, "motion", inputs["moving-cue-registered"]),
            "route": pack(bound, "route", inputs["right-angle-route"]),
        }
        workload.append((bound, dim, fragments))
    cold, warm, edit = [], [], []
    cache = FeatureCache()
    payload_receipt = digest_of([{family: sha256_hex(raw) for family, raw in values.items()} for _, _, values in workload])
    for bound, dim, values in workload:
        extract_features(bound, dim, values, authorize=allow_fixture, cache=cache)

    for _ in range(args.batches):
        for bound, dim, values in workload:
            before = perf_counter_ns()
            baseline = extract_features(bound, dim, values, authorize=allow_fixture)
            cold.append(perf_counter_ns() - before)
            before = perf_counter_ns()
            result = extract_features(bound, dim, values, authorize=allow_fixture, cache=cache)
            warm.append(perf_counter_ns() - before)
            if baseline != result:
                raise RuntimeError("cold and cached outputs differ")

        before = perf_counter_ns()
        count = cache.invalidate("project-1", [scale])
        if count != 2:
            raise RuntimeError("scale invalidation did not retire exactly two station fragments")
        for bound, dim, values in workload:
            extract_features(bound, dim, values, authorize=allow_fixture, cache=cache)
        edit.append(perf_counter_ns() - before)

    hits, misses = cache.counts
    invalidation = measure(edit)
    invalidation["stationsPerSecond"] *= len(workload)
    receipt = {
        "batches": args.batches,
        "stationsPerBatch": len(workload),
        "cold": measure(cold),
        "warm": measure(warm),
        "invalidateAndReadTwoStations": invalidation,
        "workloadSha256": payload_receipt,
        "cacheHits": hits,
        "cacheMisses": misses,
        "peakRssKiB": resource.getrusage(resource.RUSAGE_SELF).ru_maxrss,
        "cpu": next(row.split(":", 1)[1].strip() for row in Path("/proc/cpuinfo").read_text().splitlines() if row.startswith("model name")),
    }
    print(json.dumps(receipt, indent=2, sort_keys=True))


if __name__ == "__main__":
    main()
