"""Bind template geometry to a calibrated room and prove it with the native layout checker."""

import re
from collections.abc import Callable, Mapping, Sequence
from dataclasses import dataclass
from fractions import Fraction
from itertools import combinations
from typing import cast

from ...canonical import Json, canonical, sha256_hex
from ...errors import Refusal, need
from ...planner.solver import UNCHANGED, Solver, solve
from .schema import MAX_MM, GridPoint, Recipe, Size

type Point = tuple[Fraction, Fraction, Fraction]
type SizeKeys = tuple[str, str, str]
_AXES = ("x", "y", "z")


@dataclass(frozen=True, slots=True)
class Room:
    id: str
    frame: str
    scene_digest: str
    calibration_digest: str
    origin_mm: Size
    size_mm: Size
    turn: int
    known: bool

    def __post_init__(self) -> None:
        need(bool(self.id and self.frame) and 0 <= self.turn <= 3 and type(self.turn) is int, "TEMPLATE_REFUSED", "invalid room frame or turn")
        need(
            len(self.origin_mm) == len(self.size_mm) == 3
            and all(type(v) is int and abs(v) <= MAX_MM for v in self.origin_mm)
            and all(type(v) is int and 0 < v <= MAX_MM for v in self.size_mm),
            "TEMPLATE_REFUSED",
            "invalid room dimensions",
        )
        need(
            all(re.fullmatch(r"[a-f0-9]{64}", digest) for digest in (self.scene_digest, self.calibration_digest)),
            "TEMPLATE_REFUSED",
            "invalid scene or calibration digest",
        )

    def anchor(self, grid: GridPoint) -> Point:
        a = Fraction(grid[0] * self.size_mm[0], 20_000)
        b = Fraction(grid[1] * self.size_mm[2], 20_000)
        dx, dz = turn(a, b, self.turn)
        x, y, z = self.origin_mm
        return x + dx, Fraction(y), z + dz

    def outline(self) -> list[Json]:
        return [plan(self.anchor((u, v))) for u, v in ((-10_000, -10_000), (10_000, -10_000), (10_000, 10_000), (-10_000, 10_000))]


@dataclass(frozen=True, slots=True)
class Pose:
    point: Point
    turn: int

    def position(self) -> dict[str, Json]:
        return dict(zip(("x", "y", "z"), map(metres, self.point), strict=True))

    def rotation(self) -> dict[str, Json]:
        return {"x": 0, "y": self.turn * 90, "z": 0}


@dataclass(frozen=True, slots=True)
class Solid:
    id: str
    pose: Pose
    size: Point
    wall: bool

    @property
    def heights(self) -> tuple[Fraction, Fraction]:
        centre, half = self.pose.point[1], self.size[1] / 2
        return centre - half, centre + half

    def descriptor(self, floor: int) -> dict[str, Json]:
        x, _, z = self.pose.point
        w, _, d = self.size
        corners = [turn(u * w / 2, v * d / 2, self.pose.turn) for u, v in ((-1, -1), (1, -1), (1, 1), (-1, 1))]
        low, high = self.heights
        return {
            "id": self.id,
            "role": "wall" if self.wall else "object",
            "locked": True,
            "opaque": True,
            "measured": True,
            "outline": [[metres(x + u), metres(z + v)] for u, v in corners],
            "base": metres(low - floor),
            "top": metres(high - floor),
        }


def turn(x: Fraction, z: Fraction, count: int) -> tuple[Fraction, Fraction]:
    return ((x, z), (z, -x), (-x, -z), (-z, x))[count % 4]


def metres(mm: Fraction) -> float:
    return float(mm / 1000)


def plan(point: Point) -> list[Json]:
    return [metres(point[0]), metres(point[2])]


def _components(raw: Json, axes: SizeKeys) -> Point:
    need(isinstance(raw, Mapping) and all(k in raw for k in axes), "TEMPLATE_UNKNOWN", "object dimensions, position or rotation unavailable")
    values: list[Fraction] = []
    components = cast("Mapping[str, Json]", raw)
    for axis in axes:
        val = components[axis]
        need(type(val) in (float, int), "TEMPLATE_UNKNOWN", "object geometry is uncalibrated")
        try:
            values.append(Fraction(str(val)))
        except ValueError:
            raise Refusal("TEMPLATE_UNKNOWN", "object geometry is uncalibrated") from None
    return values[0], values[1], values[2]


def solid(object_id: str, obj: Mapping[str, Json]) -> Solid:
    need(obj.get("provenance") == "exact", "TEMPLATE_UNKNOWN", "unqualified obstacle geometry")
    x, y, z = _components(obj.get("position"), _AXES)
    w, h, d = _components(obj.get("size"), ("width", "height", "depth"))
    pitch, yaw, roll = _components(obj.get("rotation"), _AXES)
    need(pitch == roll == 0 and yaw % 90 == 0 and min(w, h, d) > 0, "TEMPLATE_UNKNOWN", "obstacle needs a qualified upright orthogonal envelope")
    return Solid(object_id, Pose((x * 1000, y * 1000, z * 1000), int(yaw / 90) % 4), (w * 1000, h * 1000, d * 1000), obj.get("kind") == "wall")


@dataclass(frozen=True, slots=True)
class FitProof:
    route: str
    question_digest: str
    answer_digest: str
    solver_digest: str


def certify(
    recipe: Recipe,
    room: Room,
    scene: Mapping[str, Json],
    bodies: Sequence[Solid],
    placed: set[str],
    *,
    solver: Solver,
    check: Callable[[], None],
) -> tuple[FitProof | None, tuple[str, ...]]:
    """Check one fixed placement along each authored entrance-to-exit option."""
    need(len(bodies) <= 128, "TEMPLATE_UNKNOWN", "too many bodies for this fixed preview")
    floor, ceiling = room.origin_mm[1], room.origin_mm[1] + room.size_mm[1]
    if room.size_mm[1] < recipe.headroom:
        return None, ("room headroom below template requirement",)
    relevant = [b for b in bodies if b.heights[0] < ceiling and b.heights[1] > floor]
    outline = room.outline()
    bounds: list[Json] = [{"kind": "zone", "id": f"bounds-{i}", "object": b.id, "zone": outline} for i, b in enumerate(relevant) if b.id in placed]
    separations: list[Json] = []
    for a, b in combinations(relevant, 2):
        if not (a.id in placed or b.id in placed):
            continue
        if min(a.heights[1], b.heights[1]) <= max(a.heights[0], b.heights[0]):
            continue
        separations.append({"kind": "separation", "id": f"separation-{len(separations)}", "objects": [a.id, b.id], "minM": 0.001})
    reserved = {b.id for b in relevant}
    room_id, route_id = "__template_room", "__template_route"
    while room_id in reserved:
        room_id += "_"
    while route_id in reserved:
        route_id += "_"
    failures: list[str] = []
    anchors = dict(recipe.anchors)
    for route in recipe.routes:
        points = [plan(room.anchor(anchors[p])) for p in route.points]
        raw: dict[str, Json] = {
            "scene": {
                "schema": "sceno.model.route-scene/v1",
                "id": scene["id"],
                "revision": scene["revision"],
                "units": "m",
                "scaleSource": "measured",
                "rooms": [{"id": room_id, "outline": outline}],
                "portals": [],
                "cues": [],
                "solids": [b.descriptor(floor) for b in relevant],
                "routes": [{"id": route_id, "points": points}],
            },
            "revision": scene["revision"],
            "freedoms": [],
            "limits": [
                *bounds,
                *separations,
                {
                    "kind": "route",
                    "id": "visitor-path",
                    "routeId": route_id,
                    "footprint": {"diameterM": recipe.passage / 1000, "marginM": 0, "heightM": recipe.headroom / 1000},
                },
            ],
            "goals": [{"id": "fixed-placement", "kind": "movement", "weight": 1, "scale": 1}],
            "outputs": {},
            "seed": 1,
            "budget": 32,
            "grid": 2,
            "keep": 1,
        }
        question = canonical(raw).encode()
        answer = solve(solver, question, check)
        if answer.status == "alternatives" and len(answer.alternatives) == 1 and answer.alternatives[0].id == UNCHANGED:
            return FitProof(route.id, sha256_hex(question), answer.answer_sha256, solver.sha256), ()
        reasons = ", ".join(sorted({str(c["why"]) for c in answer.conflicts})) or answer.status
        failures.append(f"{route.id}: {reasons}")
    return None, tuple(failures)
