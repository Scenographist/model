"""Whether an edit keeps the hard rules, worked out a second time.

`data/scene.py` uses floating-point numbers and small tolerances. Here everything is an exact fraction of the decimals that
were written down, distances are compared as squares, and other formulas are used: corners against a rectangle for a
clearance, and separating axes for a line of sight. It reads the JSON of a sample and imports nothing from `data`, so an
error would have to be made twice. What it can't work out exactly it doesn't answer.
"""

import itertools
from collections.abc import Mapping, Sequence
from fractions import Fraction
from typing import Any

from ..canonical import Json
from ..errors import Refusal, need

FACTS = "exact-facts/1"
_SOLID = {"box", "wall", "platform", "ramp", "column"}
_KEPT_INSIDE = _SOLID | {"opening", "volume", "figure"}
_AXES = (("x", "width"), ("y", "height"), ("z", "depth"))
type _Box = tuple[tuple[Fraction, Fraction], ...]
type _Point = tuple[Fraction, Fraction, Fraction]


def _exact(value: float) -> Fraction:
    return Fraction(repr(value))


def _box(o: Mapping[str, Any]) -> _Box:
    """Low and high end on x, y and z."""
    turn = [_exact(o["rotation"][a]) for a in "xyz"]
    if turn[0] or turn[2] or turn[1] % 90:
        raise Refusal("NOT_EXACT", "only quarter turns about the vertical axis have an exact box")
    size = {k: _exact(v) for k, v in o["size"].items()}
    if turn[1] % 180:
        size["width"], size["depth"] = size["depth"], size["width"]
    return tuple((_exact(o["position"][a]) - size[s] / 2, _exact(o["position"][a]) + size[s] / 2) for a, s in _AXES)


def _gap_squared(a: Mapping[str, Any], b: Mapping[str, Any]) -> Fraction:
    """Between two footprints. A clearance leaves turns out, as the product does."""
    p, q = ([_box({**o, "rotation": {"x": 0, "y": 0, "z": 0}})[k] for k in (0, 2)] for o in (a, b))
    if all(max(u[0], v[0]) <= min(u[1], v[1]) for u, v in zip(p, q, strict=True)):
        return Fraction(0)
    # The nearest point of one rectangle to the other is a corner of one of them.
    least = []
    for one, other in ((p, q), (q, p)):
        for corner in itertools.product(*one):
            near = [min(max(c, low), high) for c, (low, high) in zip(corner, other, strict=True)]
            least.append(sum(((c - n) ** 2 for c, n in zip(corner, near, strict=True)), Fraction(0)))
    return min(least)


def _eye(o: Mapping[str, Any]) -> _Point:
    x, y, z = (_exact(o["position"][a]) for a in "xyz")
    return x, y + _exact(o["size"]["height"]) / 2 - Fraction(1, 10) if o["kind"] == "figure" else y, z


def _crosses(start: _Point, end: _Point, box: _Box) -> bool:
    """Whether a line passes through the inside of a box: no axis separates the two."""
    middle = [(a + b) / 2 - (low + high) / 2 for a, b, (low, high) in zip(start, end, box, strict=True)]
    half, size = [(b - a) / 2 for a, b in zip(start, end, strict=True)], [(high - low) / 2 for low, high in box]
    if any(abs(middle[k]) >= size[k] + abs(half[k]) for k in range(3)):
        return False
    for k in range(3):
        i, j = (k + 1) % 3, (k + 2) % 3
        # The axis that stands on the line and on one edge of the box. Along that edge it says nothing.
        if (half[i] or half[j]) and abs(middle[i] * half[j] - middle[j] * half[i]) >= size[i] * abs(half[j]) + size[j] * abs(half[i]):
            return False
    return True


def _edited(objects: Sequence[Mapping[str, Any]], ops: Sequence[Mapping[str, Any]]) -> tuple[dict[str, dict[str, Any]], set[str]]:
    found, broken = {o["id"]: dict(o) for o in objects}, set()
    for op in ops:
        o, field = found.get(op["id"]), {"move": "position", "rotate": "rotation", "resize": "size", "set notes": "notes"}.get(op["type"])
        if field is None:
            raise Refusal("NOT_EXACT", f"{op['type']} is not worked out here")
        if o is None:
            broken.add("invalid-operation")
        elif o["locked"] and field != "notes":
            broken.add("object-locked")
        else:
            o[field] = op[field]
    return found, broken


def _room(objects: Mapping[str, Mapping[str, Any]], bounds: Mapping[str, float]) -> set[str]:
    out, boxes = set(), {i: _box(o) for i, o in objects.items()}
    limits = [(-_exact(bounds[s]) / 2, _exact(bounds[s]) / 2) if a != "y" else (Fraction(0), _exact(bounds[s])) for a, s in _AXES]
    for i, o in objects.items():
        if o["kind"] in _KEPT_INSIDE and any(low < least or high > most for (low, high), (least, most) in zip(boxes[i], limits, strict=True)):
            out.add("out-of-bounds")
    for a, b in itertools.combinations([o for o in objects.values() if o["kind"] in _SOLID], 2):
        together = a["group"] == b["group"] and a["parentId"] == b["parentId"]
        if together and all(max(u[0], v[0]) < min(u[1], v[1]) for u, v in zip(boxes[a["id"]], boxes[b["id"]], strict=True)):
            out.add("overlap")
    return out


def _rule(rule: Mapping[str, Any], objects: Mapping[str, Mapping[str, Any]], bounds: Mapping[str, float]) -> bool:
    """Whether a rule about places holds. A rule without a number always does."""
    kind = rule["kind"]
    if kind == "min-clearance":
        a, b = (objects[i] for i in rule["between"])
        return rule["metres"] is None or _gap_squared(a, b) >= _exact(rule["metres"]) ** 2
    if kind == "route-order":
        xs = [_exact(objects[i]["position"]["x"]) for i in rule["stops"]]
        return all(a < b for a, b in itertools.pairwise(xs))
    if kind == "camera-inside":
        o = objects[rule["cameraId"]]
        return o["kind"] == "camera" and all(abs(_exact(o["position"][a])) <= _exact(bounds[s]) / 2 for a, s in (("x", "width"), ("z", "depth")))
    if kind in ("sightline", "hidden"):
        a, b = objects[rule["from"]], objects[rule["to"]]
        others = [o for i, o in objects.items() if o["kind"] in _SOLID and i not in (rule["from"], rule["to"])]
        return any(_crosses(_eye(a), _eye(b), _box(o)) for o in others) is (kind == "hidden")
    if kind in ("inside-zone", "outside-zone"):
        zone, own = _box(objects[rule["zoneId"]]), _box(objects[rule["objectId"]])
        if kind == "inside-zone":
            return all(z[0] <= o[0] and o[1] <= z[1] for z, o in zip(zone, own, strict=True))
        return any(max(z[0], o[0]) >= min(z[1], o[1]) for z, o in zip(zone, own, strict=True))
    raise Refusal("NOT_EXACT", f"{kind} is not worked out here")


def facts(sample: Mapping[str, Any], candidate: Mapping[str, Any]) -> tuple[str, ...]:
    """The codes of all rules that an edit breaks, in the words that the labels use. Empty when it breaks none."""
    timing, rules = sample["timing"], sample["constraints"]
    times = {**timing["cues"], **candidate["cues"]}
    out = {"cue-outside" for t in times.values() if not 0 <= t < timing["durationTicks"]}
    out |= {"cue-muted" for i, t in candidate["cues"].items() if i in timing["muted"] and t != timing["cues"][i]}
    out |= {"unknown-cue" for i in candidate["cues"] if i not in timing["cues"]}
    for r in rules:
        if r["kind"] == "cue-gap" and r["ticks"] is not None and times[r["second"]] - times[r["first"]] < r["ticks"]:
            out.add("cue-gap")
    objects, broken = _edited(sample["scene"]["objects"], candidate["ops"])
    if broken:
        return tuple(sorted(out | broken))
    out |= _room(objects, sample["scene"]["bounds"])
    out |= {r["kind"] for r in rules if r["kind"] != "cue-gap" and not _rule(r, objects, sample["scene"]["bounds"])}
    return tuple(sorted(out))


def slack(sample: Mapping[str, Any]) -> float | None:
    """How close the nearest edit comes to the first rule that has a number, in metres or in seconds. None without one."""
    rule = next((r for r in sample["constraints"] if r.get("metres") is not None or r.get("ticks") is not None), None)
    if rule is None:
        return None
    out: list[float] = []
    for c in sample["candidates"]:
        if rule["kind"] == "cue-gap":
            times = {**sample["timing"]["cues"], **c["cues"]}
            out.append(abs(times[rule["second"]] - times[rule["first"]] - rule["ticks"]) / 705_600_000)
        else:
            objects, _ = _edited(sample["scene"]["objects"], c["ops"])
            out.append(abs(float(_gap_squared(*(objects[i] for i in rule["between"]))) ** 0.5 - rule["metres"]))
    need(out, "NOT_EXACT", "a sample without edits has no nearest one")
    return min(out)


def as_json(sample: Mapping[str, Any]) -> dict[str, Json]:
    return {c["id"]: list(facts(sample, c)) for c in sample["candidates"]}
