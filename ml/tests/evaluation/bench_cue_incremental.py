"""Measure full and incremental reports on the frozen synthetic acceptance matrix (#396)."""

import argparse
import json
import math
import platform
import resource
import time
from pathlib import Path
from typing import Any

from scenographist_ml.canonical import sha256_hex
from scenographist_ml.evaluation.cue_cases import dense
from scenographist_ml.evaluation.cue_incremental import Incremental, Scope
from scenographist_ml.evaluation.cue_proposals import check
from scenographist_ml.evaluation.cue_time import CLOCKS

from .test_cue_incremental import request, scope, shift

ROOT = Path(__file__).resolve().parents[3]
PLAN = ROOT / "contracts/evaluation/cue-proposals/incremental.v1.json"


def spread(values: list[float]) -> dict[str, float]:
    times = sorted(values)
    return {f"p{p}Ms": times[math.ceil(len(times) * p / 100) - 1] for p in (50, 95)}


def run(mode: str, size: int, flavour: str, times: int) -> dict[str, Any]:
    scene, _ = dense(size, 2)
    per = CLOCKS[2]
    count = {"one": 1, "one-percent": math.ceil(size / 100), "ten-percent": math.ceil(size / 10), "all": size}[flavour]
    cues = scene["score"]["cues"]
    picks = [cues[i * size // count]["id"] for i in range(count)]
    replay = Incremental()
    seed = scope(scene)
    empty = request(scene)
    before = time.perf_counter()
    if mode == "incremental":
        replay.evaluate(scene, empty, None, None, scope=seed, current=lambda: seed)
    else:
        check(scene, empty, None)
    build_ms = (time.perf_counter() - before) * 1000
    elapsed, digests = [], []
    path_counts: dict[str, int] = {}
    actual_rules: list[int] = []
    for trial in range(times):
        scene["revision"] += 1
        # The source changes as well as the request. An adjacent rule can see the one-tick source shift.
        cues[trial % size]["trigger"]["at"] += 1
        wish = request(scene, *(shift(i, 1, per) for i in picks))
        granted = scope(scene)

        def authorized(granted: Scope = granted) -> Scope:
            return granted

        start = time.perf_counter()
        if mode == "incremental":
            answer = replay.evaluate(scene, wish, None, None, scope=granted, current=authorized)
            report = answer.report
            path_counts[answer.mode] = path_counts.get(answer.mode, 0) + 1
            actual_rules.append(answer.before_rules + answer.after_rules)
        else:
            report = check(scene, wish, None)
        elapsed.append((time.perf_counter() - start) * 1000)
        digests.append(report["sha256"])
    return {
        "mode": mode, "cues": size, "scenario": flavour, "requested": count,
        "firstReportMs": build_ms, **spread(elapsed), "peakRssKiB": resource.getrusage(resource.RUSAGE_SELF).ru_maxrss,
        "runs": times, "paths": path_counts, "actualRuleEvaluations": actual_rules, "digests": digests,
        "planSha256": sha256_hex(PLAN.read_bytes()), "python": platform.python_version(),
    }  # fmt: skip


def paired(size: int, flavour: str, times: int) -> dict[str, Any]:
    """Alternate method order on each revision before comparing p95 under shared-host load."""
    scene, _ = dense(size, 2)
    per = CLOCKS[2]
    count = {"one": 1, "one-percent": math.ceil(size / 100), "ten-percent": math.ceil(size / 10), "all": size}[flavour]
    cues = scene["score"]["cues"]
    picks = [cues[i * size // count]["id"] for i in range(count)]
    replay = Incremental()
    authorized = scope(scene)
    replay.evaluate(scene, request(scene), None, None, scope=authorized, current=lambda: authorized)
    elapsed: dict[str, list[float]] = {"full": [], "incremental": []}
    digests = []
    for trial in range(times):
        scene["revision"] += 1
        cues[trial % size]["trigger"]["at"] += 1
        wish = request(scene, *(shift(i, 1, per) for i in picks))
        authorized = scope(scene)

        def live(granted: Scope = authorized) -> Scope:
            return granted

        methods = ("full", "incremental") if trial % 2 == 0 else ("incremental", "full")
        reports = {}
        for mode in methods:
            start = time.perf_counter()
            if mode == "full":
                reports[mode] = check(scene, wish, None)
            else:
                reports[mode] = replay.evaluate(scene, wish, None, None, scope=authorized, current=live).report
            elapsed[mode].append((time.perf_counter() - start) * 1000)
        assert reports["full"] == reports["incremental"]
        digests.append(reports["full"]["sha256"])
    return {
        "mode": "paired", "cues": size, "scenario": flavour, "requested": count,
        "samples": elapsed, "full": spread(elapsed["full"]), "incremental": spread(elapsed["incremental"]),
        "planSha256": sha256_hex(PLAN.read_bytes()), "python": platform.python_version(), "digests": digests,
    }  # fmt: skip


def main() -> None:
    plan = json.loads(PLAN.read_bytes())["benchmark"]
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("mode", choices=("full", "incremental", "paired"))
    parser.add_argument("size", type=int, choices=plan["cueCounts"])
    parser.add_argument("scenario", choices=plan["scenarios"])
    args = parser.parse_args()
    times = plan["timedRepetitionsPerCell"]
    result = paired(args.size, args.scenario, times) if args.mode == "paired" else run(args.mode, args.size, args.scenario, times)
    print(json.dumps(result))


if __name__ == "__main__":
    main()
