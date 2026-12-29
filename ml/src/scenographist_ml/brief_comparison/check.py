"""Measures a finished scene against what was asked for. It takes nothing from the way there."""

import math
from collections.abc import Mapping, Sequence
from typing import Any

from ..canonical import Json
from ..data.scene import Scene
from .geometry import DEGREES, TOLERANCE, centres, facing, gap, looking


def failures(scene: Scene, cues: Mapping[str, int], post: Sequence[Mapping[str, Json]]) -> list[dict[str, Json]]:
    """Every condition that does not hold, with what was measured. None means that all of them do."""
    out: list[dict[str, Json]] = []
    for one in post:
        measured, off = _measure(scene, cues, one)
        if off:
            out.append({"kind": one["kind"], "measured": measured, "wanted": dict(one)})
    return out


def _measure(scene: Scene, cues: Mapping[str, int], one: Mapping[str, Any]) -> tuple[Json, bool]:
    by, kind = scene.by_id(), one["kind"]
    if kind == "cue-at":
        tick = cues.get(one["cue"])
        return tick, tick != one["tick"]
    a = by[one["object"]] if "object" in one else by[one["objects"][0]]
    if kind == "position":
        at = a.position
        return list(at), math.dist(at, one["at"]) > TOLERANCE
    if kind == "faces":
        to = one.get("to")
        wanted = centres(a, by[to]).line if to else (0.0, 1.0)
        if wanted is None:
            return None, True
        if one["away"]:
            wanted = (-wanted[0], -wanted[1])
        now = facing(a)
        off = math.degrees(math.acos(max(-1.0, min(1.0, now[0] * wanted[0] + now[1] * wanted[1]))))
        return off, off > DEGREES
    b = by[one["to"]] if kind == "aimed-at" else by[one["objects"][1]]
    if kind == "aimed-at":
        line = [q - p for p, q in zip(a.position, b.position, strict=True)]
        far = math.hypot(*line)
        off = 180.0 if far == 0 else math.degrees(math.acos(max(-1.0, min(1.0, sum(x * y for x, y in zip(looking(a), line, strict=True)) / far))))
        return off, off > DEGREES
    metres = (centres if kind == "centre-distance" else gap)(a, b).metres
    if kind == "clearance":
        return metres, metres < one["atLeast"] - TOLERANCE
    return metres, abs(metres - one["metres"]) > TOLERANCE
