"""Reproduce the public arithmetic fixture, its negative controls and unavailable arms."""

from __future__ import annotations

import hashlib
import json
import sys
from dataclasses import replace
from fractions import Fraction
from pathlib import Path
from typing import Any, cast

from . import Case, Observation, grid, load, score, summary


def _reference(layers: tuple[str, ...], *, frame_known: bool, permitted: bool, current: bool) -> Observation:
    if not permitted or not current:
        return Observation("refuse", {}, "permission-missing" if not permitted else "stale-source", 1, 1)
    if not frame_known:
        return Observation("ask", {}, "ambiguous-frame", 1, 1)
    origin = (10_000, 20_000)
    dx, dy = 600, 200
    world = [origin[0] - dy, origin[1] + dx, 900]
    start, end = Fraction(1001, 24), Fraction(1005, 24)
    replayed: dict[str, object] = {
        "1D": {"occurrence": "gallery-leg-2", "stationMm": 2 * 1200},
        "2D": {"axes": "east-north", "planMm": [15 * 100, 24 * 100]},
        "3D": {"frame": "site-world", "worldMm": world, "renderGeometryMm": world.copy()},
        "4D": {"clock": "cue-master", "startSeconds": list(start.as_integer_ratio()), "endSeconds": list(end.as_integer_ratio())},
        "5D": {"scenario": "quiet-visit", "cost": {"currency": "USD", "minor": 3 * 40}, "sensory": {"unit": "mdB", "level": 41 * 1000}},
    }
    return Observation("proceed", {layer: replayed[layer] for layer in layers}, wall_ms=1, tool_calls=1)


def observe(case: Case) -> Observation:
    return _reference(case.layers, frame_known=case.frame_known, permitted=case.permitted, current=case.current)


def replay(folder: Path) -> dict[str, object]:
    spec = cast("dict[str, Any]", load(folder))
    cases = grid(tuple((row["name"], row["lineage"]) for row in spec["sequences"]))
    budget = spec["budget"]

    def arm(observations: tuple[Observation | None, ...]) -> dict[str, object]:
        return summary(
            tuple(
                score(case, observation, spec["observations"], wall_budget_ms=budget["wallMs"], tool_budget=budget["toolCalls"])
                for case, observation in zip(cases, observations, strict=True)
            )
        )

    unavailable = arm((None,) * len(cases))
    gallery = next(case for case in cases if case.id == "gallery-route-to-quiet-visit")
    originals = observe(gallery)
    controls = {}
    for fault in spec["faults"]:
        values = {**originals.values, fault["layer"]: {**cast("dict[str, object]", originals.values[fault["layer"]]), fault["field"]: fault["value"]}}
        result = score(
            gallery, replace(originals, values=values), spec["observations"], wall_budget_ms=budget["wallMs"], tool_budget=budget["toolCalls"]
        )
        controls[fault["name"]] = summary((result,))

    return {
        "schema": "sceno.ml.dimensional-replay/v1",
        "scope": "public synthetic fixtures with stipulated tool and wall observations",
        "inputSha256": hashlib.sha256((folder / "cases.v1.json").read_bytes()).hexdigest(),
        "commonSource": "synthetic-dimensional-calibration-v1",
        "lineage": {case.id: case.lineage for case in cases},
        "budget": budget,
        "arms": {
            "arithmetic-fixture": arm(tuple(observe(case) for case in cases)),
            "always-proceed": arm(tuple(_reference(case.layers, frame_known=True, permitted=True, current=True) for case in cases)),
            "always-ask": arm((Observation("ask", {}, "ambiguous-frame", 1, 1),) * len(cases)),
            "always-refuse": arm((Observation("refuse", {}, "permission-missing", 1, 1),) * len(cases)),
            "retrieval": unavailable,
            "constrained-planner": unavailable,
            "learned": unavailable,
        },
        "mutants": controls,
        "professionalReview": spec["professionalReview"],
        "qualifies": False,
    }


if __name__ == "__main__":
    print(json.dumps(replay(Path(sys.argv[1])), indent=2))
