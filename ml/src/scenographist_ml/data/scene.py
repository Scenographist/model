"""The part of a product scene that candidate edits need, with its hard checks.

Written from the rules in the product's `shared/scene.ts` and
`shared/corpus/example.ts`, not translated by a tool, so that comparing the two
finds errors in either. The product stays the authority: what passes here is
checked there again before anybody sees it.

Metres, degrees, Y up, right handed. A position is the centre of the box, and the
origin is the middle of the floor.
"""

import math
from collections.abc import Iterable, Mapping, Sequence
from dataclasses import dataclass, replace
from typing import Any, Literal

from ..canonical import Json, digest_of
from ..errors import Refusal, need

VOCABULARY = "scene-ops/2026-12-11"
SUPPORTED_OPS = ("move", "resize", "rotate", "set material", "set notes", "reparent")
#: Operations that the product has and that stay a decision of the designer.
MANUAL_OPS = (
    "add", "remove", "rename", "set params", "set status", "set role", "set asset", "set visible", "set locked",
    "set scene setting",
)  # fmt: skip
LOCKED_OPS = frozenset({"move", "resize", "rotate", "reparent"})
#: Kind to whether it takes part in the overlap check and in the bounds check.
KINDS: Mapping[str, tuple[bool, bool]] = {
    "box": (True, True), "wall": (True, True), "platform": (True, True), "ramp": (True, True), "column": (True, True),
    "opening": (False, True), "volume": (False, True), "figure": (False, True),
    "camera": (False, False), "lighting_position": (False, False), "fixture": (False, False),
}  # fmt: skip
DISCIPLINES = frozenset({"stage", "film", "game", "architecture", "interior"})
GROUPS = frozenset({"set", "props", "people", "lights", "cameras", "world"})
MAX_OBJECTS = 500
MAX_OPS = 200
MAX_LENGTH = 10_000.0
TICKS_PER_SECOND = 705_600_000

type Vec = tuple[float, float, float]
type Witness = dict[str, Json]


def _keys(value: object, keys: Iterable[str], what: str) -> Mapping[str, Any]:
    need(isinstance(value, Mapping) and set(value) == set(keys), "SCENE_REFUSED", f"{what} has other fields")
    assert isinstance(value, Mapping)  # noqa: S101 - for the type checker, checked above
    return value


def _text(value: object, least: int, most: int, what: str) -> str:
    if not isinstance(value, str) or not least <= len(value) <= most:
        raise Refusal("SCENE_REFUSED", f"{what} is not text of {least} to {most} characters")
    return value


def _number(value: object, what: str) -> float:
    if isinstance(value, bool) or not isinstance(value, int | float) or not math.isfinite(value):
        raise Refusal("SCENE_REFUSED", f"{what} is not a finite number")
    return float(value)


def read_vec(value: object, names: Sequence[str], what: str) -> Vec:
    v = _keys(value, names, what)
    a, b, c = (_number(v[n], f"{what}.{n}") for n in names)
    return a, b, c


XYZ = ("x", "y", "z")
SIZE = ("width", "depth", "height")


def vec_json(v: Vec, names: Sequence[str]) -> dict[str, Json]:
    return dict(zip(names, v, strict=True))


@dataclass(frozen=True, slots=True)
class SceneObject:
    id: str
    parent: str | None
    name: str
    group: str
    role: str
    kind: str
    params: Mapping[str, Json]
    position: Vec
    #: Width, depth, height.
    size: Vec
    rotation: Vec
    status: str = "blockout"
    asset: str | None = None
    material: str | None = None
    notes: str | None = None
    visible: bool = True
    locked: bool = False

    def to_json(self) -> dict[str, Json]:
        return {
            "id": self.id, "parentId": self.parent, "name": self.name, "group": self.group, "role": self.role,
            "kind": self.kind, "params": self.params, "position": vec_json(self.position, XYZ),
            "size": vec_json(self.size, SIZE), "rotation": vec_json(self.rotation, XYZ), "status": self.status,
            "asset": self.asset, "material": self.material, "notes": self.notes, "visible": self.visible,
            "locked": self.locked,
        }  # fmt: skip


_FIELDS = (
    "id", "parentId", "name", "group", "role", "kind", "params", "position", "size", "rotation", "status", "asset",
    "material", "notes", "visible", "locked",
)  # fmt: skip


def read_object(value: object) -> SceneObject:
    v = _keys(value, _FIELDS, "an object")
    need(isinstance(v["kind"], str) and v["kind"] in KINDS, "SCENE_REFUSED", "a kind is not known here")
    need(isinstance(v["group"], str) and v["group"] in GROUPS and v["status"] in ("blockout", "draft", "final"), "SCENE_REFUSED", "group or status")
    need(isinstance(v["params"], Mapping), "SCENE_REFUSED", "params is not an object")
    need(isinstance(v["visible"], bool) and isinstance(v["locked"], bool), "SCENE_REFUSED", "visible or locked")
    optional = {k: None if v[k] is None else _text(v[k], 0, 2000, k) for k in ("parentId", "asset", "material", "notes")}
    return SceneObject(
        id=_text(v["id"], 1, 100, "id"), parent=optional["parentId"], name=_text(v["name"], 1, 200, "name"),
        group=v["group"], role=_text(v["role"], 0, 2000, "role"), kind=v["kind"], params=v["params"],
        position=read_vec(v["position"], XYZ, "position"), size=read_vec(v["size"], SIZE, "size"),
        rotation=read_vec(v["rotation"], XYZ, "rotation"), status=v["status"], asset=optional["asset"],
        material=optional["material"], notes=optional["notes"], visible=v["visible"], locked=v["locked"],
    )  # fmt: skip


@dataclass(frozen=True, slots=True)
class Scene:
    """One frozen revision."""

    id: str
    revision: int
    discipline: str
    bounds: Vec
    objects: tuple[SceneObject, ...]

    def by_id(self) -> dict[str, SceneObject]:
        return {o.id: o for o in self.objects}

    def to_json(self) -> dict[str, Json]:
        return {
            "id": self.id, "revision": self.revision, "discipline": self.discipline,
            "bounds": vec_json(self.bounds, SIZE), "objects": [o.to_json() for o in self.objects],
        }  # fmt: skip

    def digest(self) -> str:
        return digest_of(self.to_json())


def read_scene(value: object) -> Scene:
    v = _keys(value, ("id", "revision", "discipline", "bounds", "objects"), "a scene")
    revision = v["revision"]
    need(type(revision) is int and 0 <= revision < 2**53, "SCENE_REFUSED", "revision")
    need(isinstance(v["discipline"], str) and v["discipline"] in DISCIPLINES, "SCENE_REFUSED", "a discipline is not known")
    bounds = read_vec(v["bounds"], SIZE, "bounds")
    need(all(0 < b <= MAX_LENGTH for b in bounds), "SCENE_REFUSED", "bounds are positive metres, at most 10000")
    need(isinstance(v["objects"], list) and len(v["objects"]) <= MAX_OBJECTS, "SCENE_REFUSED", "objects")
    return Scene(
        id=_text(v["id"], 1, 100, "scene id"), revision=revision, discipline=v["discipline"],
        bounds=bounds, objects=tuple(read_object(o) for o in v["objects"]),
    )  # fmt: skip


@dataclass(frozen=True, slots=True)
class Op:
    """One native operation that a ranker may order. `value` is what it sets."""

    type: str
    target: str
    value: Vec | str | None
    part: str | None = None

    def to_json(self) -> dict[str, Json]:
        out: dict[str, Json] = {"type": self.type, "id": self.target}
        if self.part is not None:
            out["partId"] = self.part
        field, names = _OP_FIELD[self.type]
        out[field] = vec_json(self.value, names) if names and isinstance(self.value, tuple) else self.value
        return out


_OP_FIELD: Mapping[str, tuple[str, tuple[str, ...] | None]] = {
    "move": ("position", XYZ), "resize": ("size", SIZE), "rotate": ("rotation", XYZ),
    "set material": ("material", None), "set notes": ("notes", None), "reparent": ("parentId", None),
}  # fmt: skip


def read_op(value: object) -> Op:
    """A supported operation. A manual one and an unknown one are refused with different codes."""
    need(isinstance(value, Mapping), "OP_REFUSED", "an operation is an object")
    assert isinstance(value, Mapping)  # noqa: S101 - for the type checker, checked above
    kind = value.get("type")
    need(kind not in MANUAL_OPS, "OP_MANUAL", f"{kind} is a manual decision")
    if not isinstance(kind, str) or kind not in _OP_FIELD:
        raise Refusal("OP_REFUSED", "an operation is not supported")
    field, names = _OP_FIELD[kind]
    keys = {"type", "id", field} | ({"partId"} if kind == "set material" and "partId" in value else set())
    v = _keys(value, keys, f"{kind}")
    part = _text(v["partId"], 1, 100, "partId") if "partId" in v else None
    raw = v[field]
    read: Vec | str | None
    if names:
        read = read_vec(raw, names, field)
    else:
        read = None if raw is None else _text(raw, 0, 2000, field)
    return Op(kind, _text(v["id"], 1, 100, "id"), read, part)


def apply_ops(scene: Scene, ops: Sequence[Op]) -> Scene:
    """A new scene. Raises where the product would: unknown target or locked object."""
    objects = scene.by_id()
    for op in ops:
        o = objects.get(op.target)
        if o is None:
            raise Refusal("INVALID_OPERATION", "an operation names an object that is not in the scene")
        need(not (o.locked and op.type in LOCKED_OPS), "OBJECT_LOCKED", f"{op.type} on a locked object")
        need(op.part is None, "FOREIGN_PART", "parts are not modelled here")
        if isinstance(op.value, tuple):
            objects[o.id] = (
                replace(o, position=op.value) if op.type == "move"
                else replace(o, size=op.value) if op.type == "resize"
                else replace(o, rotation=op.value)
            )  # fmt: skip
        elif op.type == "reparent":
            objects[o.id] = replace(o, parent=op.value)
        elif op.type == "set material":
            objects[o.id] = replace(o, material=op.value)
        else:
            objects[o.id] = replace(o, notes=op.value)
    return replace(scene, objects=tuple(objects[o.id] for o in scene.objects))


def half_extents(o: SceneObject) -> Vec:
    """Half sizes of the axis-aligned box around the turned object. Turns go about x, then y, then z."""
    # An impossible negative size still takes up room, so that the other checks see it too.
    w, d, h = (abs(v) for v in o.size)
    if o.rotation == (0.0, 0.0, 0.0):
        return w / 2, h / 2, d / 2
    ax, ay, az = (math.radians(a) for a in o.rotation)
    cx, sx, cy, sy, cz, sz = math.cos(ax), math.sin(ax), math.cos(ay), math.sin(ay), math.cos(az), math.sin(az)
    # Rows of Rz·Ry·Rx. The extent along an axis is the sum of |row| times the half sizes.
    rows = (
        (cz * cy, cz * sy * sx - sz * cx, cz * sy * cx + sz * sx),
        (sz * cy, sz * sy * sx + cz * cx, sz * sy * cx - cz * sx),
        (-sy, cy * sx, cy * cx),
    )
    x, y, z = (abs(r[0]) * w / 2 + abs(r[1]) * h / 2 + abs(r[2]) * d / 2 for r in rows)
    return x, y, z


def box(o: SceneObject) -> tuple[Vec, Vec]:
    p, e = o.position, half_extents(o)
    return (p[0] - e[0], p[1] - e[1], p[2] - e[2]), (p[0] + e[0], p[1] + e[1], p[2] + e[2])


def scene_violations(scene: Scene) -> list[Witness]:
    """Each broken rule once, with its code, the objects and by how many metres."""
    out: list[Witness] = []
    by_id = scene.by_id()
    if len(by_id) != len(scene.objects):
        out.append({"code": "duplicate-id", "objects": [], "metres": None})
    w, d, h = scene.bounds
    boxes: dict[str, tuple[Vec, Vec]] = {}
    for o in scene.objects:
        if any(v <= 0 for v in o.size):
            out.append({"code": "non-positive-size", "objects": [o.id], "metres": min(o.size)})
        if o.parent and o.parent not in by_id:
            out.append({"code": "missing-parent", "objects": [o.id], "metres": None})
        seen, parent = {o.id}, o.parent
        while parent and parent in by_id:
            if parent in seen:
                out.append({"code": "parent-cycle", "objects": [o.id], "metres": None})
                break
            seen.add(parent)
            parent = by_id[parent].parent
        low, high = boxes[o.id] = box(o)
        beyond = max(-w / 2 - low[0], high[0] - w / 2, -d / 2 - low[2], high[2] - d / 2, -low[1], high[1] - h)
        if KINDS[o.kind][1] and beyond > 1e-7:
            out.append({"code": "out-of-bounds", "objects": [o.id], "metres": beyond})
    # Only solid things of one group and one parent can be in each other's way.
    alike: dict[tuple[str, str | None], list[tuple[str, Vec, Vec]]] = {}
    for o in scene.objects:
        if KINDS[o.kind][0]:
            alike.setdefault((o.group, o.parent), []).append((o.id, *boxes[o.id]))
    place = dict.fromkeys(alike, 0)
    for o in scene.objects:
        if not KINDS[o.kind][0]:
            continue
        key = (o.group, o.parent)
        place[key] += 1
        (alx, aly, alz), (ahx, ahy, ahz) = boxes[o.id]
        for i, (blx, bly, blz), (bhx, bhy, bhz) in alike[key][place[key] :]:
            # Most pairs are apart along the first direction already.
            x = (ahx if ahx < bhx else bhx) - (alx if alx > blx else blx)
            if x <= 1e-7:
                continue
            depth = min(x, min(ahy, bhy) - max(aly, bly), min(ahz, bhz) - max(alz, blz))
            if depth > 1e-7:
                out.append({"code": "overlap", "objects": [o.id, i], "metres": depth})
    return out


type RuleKind = Literal["min-clearance", "route-order", "camera-inside", "sightline", "hidden", "inside-zone", "outside-zone", "cue-gap"]
PRODUCT_RULES = ("min-clearance", "route-order", "camera-inside")
_PAIRS: Mapping[str, tuple[str, str]] = {
    "sightline": ("from", "to"), "hidden": ("from", "to"), "inside-zone": ("zoneId", "objectId"), "outside-zone": ("zoneId", "objectId"),
}  # fmt: skip


@dataclass(frozen=True, slots=True)
class Constraint:
    """A hard requirement. The kinds in `PRODUCT_RULES` are the product's. The others exist only here: whether one thing
    is in sight of another or hidden from it, which side of a zone it is on, and the time between two cues."""

    kind: RuleKind
    #: Objects, or cues for `cue-gap`. For a zone, the zone comes first.
    objects: tuple[str, ...]
    #: Metres for a clearance. None means that nobody has said how much is needed.
    metres: float | None = None
    #: The least time from the first cue to the second. None as above.
    ticks: int | None = None

    def to_json(self) -> dict[str, Json]:
        if self.kind in ("sightline", "hidden"):
            return {"kind": self.kind, "from": self.objects[0], "to": self.objects[1]}
        if self.kind in ("inside-zone", "outside-zone"):
            return {"kind": self.kind, "zoneId": self.objects[0], "objectId": self.objects[1]}
        if self.kind == "cue-gap":
            return {"kind": self.kind, "first": self.objects[0], "second": self.objects[1], "ticks": self.ticks}
        if self.kind == "min-clearance":
            return {"kind": self.kind, "between": list(self.objects), "metres": self.metres}
        if self.kind == "route-order":
            return {"kind": self.kind, "stops": list(self.objects)}
        return {"kind": self.kind, "cameraId": self.objects[0]}


def read_constraint(value: object) -> Constraint:
    kind = value.get("kind") if isinstance(value, Mapping) else None
    if kind == "min-clearance":
        v = _keys(value, ("kind", "between", "metres"), "a clearance")
        need(isinstance(v["between"], list) and len(v["between"]) == 2, "SCENE_REFUSED", "a clearance has two objects")
        metres = None if v["metres"] is None else _number(v["metres"], "metres")
        need(metres is None or metres > 0, "SCENE_REFUSED", "a clearance is positive")
        return Constraint("min-clearance", tuple(_text(i, 1, 100, "id") for i in v["between"]), metres)
    if kind == "route-order":
        v = _keys(value, ("kind", "stops"), "a route")
        need(isinstance(v["stops"], list) and 2 <= len(v["stops"]) <= MAX_OBJECTS, "SCENE_REFUSED", "stops")
        return Constraint("route-order", tuple(_text(i, 1, 100, "id") for i in v["stops"]))
    if kind == "camera-inside":
        return Constraint("camera-inside", (_text(_keys(value, ("kind", "cameraId"), "a camera rule")["cameraId"], 1, 100, "id"),))
    if isinstance(kind, str) and kind in _PAIRS:
        v = _keys(value, ("kind", *_PAIRS[kind]), f"{kind}")
        one, two = (_text(v[k], 1, 100, "id") for k in _PAIRS[kind])
        need(one != two, "SCENE_REFUSED", "a rule needs two different objects")
        return Constraint(kind, (one, two))  # type: ignore[arg-type]
    if kind == "cue-gap":
        v = _keys(value, ("kind", "first", "second", "ticks"), "a cue rule")
        need(v["ticks"] is None or (type(v["ticks"]) is int and 0 < v["ticks"] < 2**52), "SCENE_REFUSED", "ticks")
        return Constraint("cue-gap", (_text(v["first"], 1, 100, "id"), _text(v["second"], 1, 100, "id")), None, v["ticks"])
    raise Refusal("SCENE_REFUSED", "a constraint is not known")


def eye(o: SceneObject) -> Vec:
    """Where a person looks from, 10 cm below the top of the head. Of anything else it is the centre."""
    return (o.position[0], o.position[1] + o.size[2] / 2 - 0.1, o.position[2]) if o.kind == "figure" else o.position


def in_the_way(scene: Scene, a: SceneObject, b: SceneObject) -> list[str]:
    """Solid boxes that the straight line from `a` to `b` passes through. Touching one is not passing through it."""
    start, end = eye(a), eye(b)
    out = []
    for o in scene.objects:
        if o.id in (a.id, b.id) or not KINDS[o.kind][0]:
            continue
        low, high = box(o)
        enter, leave = 0.0, 1.0
        for k in range(3):
            step = end[k] - start[k]
            if abs(step) < 1e-12:
                if not low[k] < start[k] < high[k]:
                    enter, leave = 1.0, 0.0
                continue
            near, far = sorted(((low[k] - start[k]) / step, (high[k] - start[k]) / step))
            enter, leave = max(enter, near), min(leave, far)
        if leave - enter > 1e-9:
            out.append(o.id)
    return out


def _zone_failure(kind: str, zone: SceneObject, o: SceneObject) -> float | None:
    """By how many metres an object is on the wrong side of a zone, or None."""
    (zl, zh), (ol, oh) = box(zone), box(o)
    if kind == "inside-zone":
        beyond = max(max(zl[k] - ol[k], oh[k] - zh[k]) for k in range(3))
        return beyond if beyond > 1e-7 else None
    depth = min(min(zh[k], oh[k]) - max(zl[k], ol[k]) for k in range(3))
    return depth if depth > 1e-7 else None


def footprint_gap(a: SceneObject, b: SceneObject) -> float:
    """Clear floor gap between two unturned footprints, as the product measures it. Turning is not considered."""
    gx = max(0.0, abs(a.position[0] - b.position[0]) - (a.size[0] + b.size[0]) / 2)
    gz = max(0.0, abs(a.position[2] - b.position[2]) - (a.size[1] + b.size[1]) / 2)
    return math.hypot(gx, gz)


def constraint_failures(scene: Scene, constraints: Sequence[Constraint]) -> list[Witness]:
    """Hard requirements that do not hold, each with what was measured. Unknown requirements are not in it."""
    out: list[Witness] = []
    by_id = scene.by_id()
    for c in constraints:
        if c.kind == "cue-gap":
            continue
        found = [by_id.get(i) for i in c.objects]
        for i, o in zip(c.objects, found, strict=True):
            if o is None:
                out.append({"code": "missing-reference", "objects": [i], "metres": None})
        there = [o for o in found if o is not None]
        if len(there) != len(found):
            continue
        if c.kind == "min-clearance":
            gap = footprint_gap(there[0], there[1])
            if c.metres is not None and gap + 1e-9 < c.metres:
                out.append({"code": c.kind, "objects": list(c.objects), "metres": gap - c.metres})
        elif c.kind == "route-order":
            for a, b in zip(there, there[1:], strict=False):
                if not b.position[0] > a.position[0]:
                    out.append({"code": c.kind, "objects": [a.id, b.id], "metres": b.position[0] - a.position[0]})
        elif c.kind in ("sightline", "hidden"):
            blockers = in_the_way(scene, there[0], there[1])
            if bool(blockers) is (c.kind == "sightline"):
                out.append({"code": c.kind, "objects": [*c.objects, *blockers], "metres": None})
        elif c.kind in ("inside-zone", "outside-zone"):
            wrong = _zone_failure(c.kind, there[0], there[1])
            if wrong is not None:
                out.append({"code": c.kind, "objects": list(c.objects), "metres": wrong})
        else:
            o = there[0]
            beyond = max(abs(o.position[0]) - scene.bounds[0] / 2, abs(o.position[2]) - scene.bounds[1] / 2)
            if o.kind != "camera" or beyond > 0:
                out.append({"code": c.kind, "objects": [o.id], "metres": beyond})
    return out


def unknown_constraints(constraints: Sequence[Constraint]) -> list[Constraint]:
    return [c for c in constraints if (c.kind == "min-clearance" and c.metres is None) or (c.kind == "cue-gap" and c.ticks is None)]


def cue_rule_failures(cues: Mapping[str, int], constraints: Sequence[Constraint]) -> list[Witness]:
    """Pairs of cues that are too close or in the wrong order."""
    out: list[Witness] = []
    for c in constraints:
        if c.kind != "cue-gap":
            continue
        missing = [i for i in c.objects if i not in cues]
        if missing:
            out.append({"code": "cue-missing", "objects": [*missing], "metres": None})
        elif c.ticks is not None and cues[c.objects[1]] - cues[c.objects[0]] < c.ticks:
            out.append({"code": "cue-gap", "objects": list(c.objects), "metres": None})
    return out


def timing_problems(cues: Mapping[str, int], duration: int) -> list[Witness]:
    """Cues outside the piece. Times are whole ticks, so one instant has one number."""
    return [{"code": "cue-outside", "objects": [i], "metres": None} for i, t in sorted(cues.items()) if not 0 <= t < duration]
