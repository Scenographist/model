"""Reads the worlds and the cases of `contracts/evaluation/brief-grounding`."""

from collections.abc import Mapping
from fractions import Fraction
from pathlib import Path
from typing import Any

from ..canonical import parse_json
from ..data.scene import TICKS_PER_SECOND, Scene, SceneObject
from ..data.schema import Timing
from ..errors import need
from .words import LOCALES
from .world import Viewpoint, World


def _three(v: Any) -> tuple[float, float, float]:
    x, y, z = map(float, v)
    return x, y, z


GROUP = {"camera": "cameras", "figure": "people"}
MAX_BYTES = 1 << 20


def load(path: Path) -> Any:
    return parse_json(path.read_text(encoding="utf-8"), MAX_BYTES)


def world(value: Mapping[str, Any]) -> World:
    ticks = {c["id"]: Fraction(c["at"]) * TICKS_PER_SECOND for c in value["cues"]}
    need(all(t.denominator == 1 for t in ticks.values()), "WORLD_REFUSED", "a cue starts between two ticks")
    objects = tuple(
        SceneObject(o["id"], o["parent"], o["name"], GROUP.get(o["kind"], "set"), "", o["kind"], {}, _three(o["at"]), _three(o["size"]), (0.0,
        float(o["yaw"]), 0.0), locked=o["locked"])
        for o in value["objects"]
    )  # fmt: skip
    named = [*value["objects"], *value["cues"], *value["viewpoints"]]
    names = {k: {n["id"]: (*n["also"].get(k, ()), *([n["name"]] if k == "en" else [])) for n in named} for k in LOCALES}
    return World(
        Scene(value["id"], value["revision"], value["discipline"], _three(value["bounds"]), objects),
        Timing(int(Fraction(value["duration"]) * TICKS_PER_SECOND), {i: int(t) for i, t in ticks.items()},
        frozenset(c["id"] for c in value["cues"] if c["muted"])),
        tuple(Viewpoint(v["id"], _three(v["at"]), _three(v["looks"])) for v in value["viewpoints"]),
        names, {o["id"]: frozenset(o["mayChange"]) for o in value["objects"]},
    )  # fmt: skip


def worlds(value: Mapping[str, Any]) -> dict[str, World]:
    return {w["id"]: world(w) for w in value["worlds"]}
