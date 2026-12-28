"""What became of each object between two revisions of a scene, from the scenes themselves and not from pictures."""

import math
from collections.abc import Mapping
from dataclasses import dataclass
from typing import Any, Literal

import numpy as np

from ...canonical import Json
from .views import Array

type Kind = Literal["same", "moved", "reshaped", "gone", "unclear"]
#: Smaller than this in metres is the same place.
EXACT = 1e-9


@dataclass(frozen=True)
class Change:
    kind: Kind
    repainted: bool
    #: World to world, for what stayed or moved in one piece. None otherwise.
    turn: Array | None = None
    shift: Array | None = None

    def to_json(self) -> dict[str, Json]:
        moved = None if self.kind != "moved" or self.shift is None or self.turn is None else self.shift.tolist()
        turned = None if moved is None or self.turn is None else math.degrees(math.atan2(self.turn[0, 2], self.turn[0, 0]))
        return {"kind": self.kind, "repainted": self.repainted, "shiftMetres": moved, "yawDegrees": turned}


@dataclass(frozen=True)
class Changes:
    before: str
    after: str
    objects: Mapping[int, Change]
    added: tuple[int, ...]


def _yaw(degrees: float) -> Array:
    c, s = math.cos(math.radians(degrees)), math.sin(math.radians(degrees))
    return np.array([[c, 0, s], [0, 1, 0], [-s, 0, c]])


def _one(old: Mapping[str, Any], new: Mapping[str, Any]) -> Change:
    repainted = old["color"] != new["color"]
    a, b = old["boxes"], new["boxes"]
    if old["name"] != new["name"]:
        # Whether that is the same thing with a new name or another thing under an old number, nobody has said.
        return Change("unclear", repainted)
    if a == b:
        return Change("same", repainted, np.eye(3), np.zeros(3))
    if len(a) != len(b) or any(x["size"] != y["size"] for x, y in zip(a, b, strict=True)):
        return Change("reshaped", repainted)
    turn = _yaw(b[0]["yawDeg"] - a[0]["yawDeg"])
    shift = np.array(b[0]["center"], dtype=float) - turn @ np.array(a[0]["center"], dtype=float)
    for x, y in zip(a, b, strict=True):
        off = turn @ np.array(x["center"], dtype=float) + shift - np.array(y["center"], dtype=float)
        if np.abs(off).max() > EXACT or np.abs(turn @ _yaw(x["yawDeg"]) - _yaw(y["yawDeg"])).max() > EXACT:
            return Change("reshaped", repainted)
    return Change("moved", repainted, turn, shift)


def changes(old: Mapping[str, Any], new: Mapping[str, Any]) -> Changes:
    """Objects are followed by number and name. The numbers are those of the scene, never those of a segmentation."""
    now = {o["id"]: o for o in new["objects"]}
    found = {o["id"]: _one(o, now[o["id"]]) if o["id"] in now else Change("gone", False) for o in old["objects"]}
    return Changes(old["revision"], new["revision"], found, tuple(sorted(set(now) - set(found))))
