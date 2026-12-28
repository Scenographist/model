"""A second opinion on whether an edit is allowed. It shares no geometry with `data/scene.py`.

The hard rules there compare intervals. This walks along lines, projects points and looks at corners. Where both say
the same, two ways of measuring agree. It also knows one thing that the rules don't: light goes through clear glass.
"""

import math
from collections.abc import Mapping

from ..data.candidates import Candidate
from ..data.scene import KINDS, Constraint, Scene, SceneObject
from ..data.schema import Task, judge

#: What can be seen through. Anything else, and anything that has no material, is taken to hide what is behind it.
CLEAR = frozenset({"clear glass", "clear acrylic"})
#: Points along a line of sight, and the length in metres that this walk can miss.
STEPS = 400
#: Closer to a limit than this the two ways may differ, and it is no finding.
NEAR = 0.05
type Point = tuple[float, float, float]


def corners(o: SceneObject) -> list[Point]:
    """Turned about x, then y, then z, one after the other."""
    w, d, h = o.size
    ax, ay, az = (math.radians(a) for a in o.rotation)
    out = []
    for sx in (-0.5, 0.5):
        for sy in (-0.5, 0.5):
            for sz in (-0.5, 0.5):
                x, y, z = sx * w, sy * h, sz * d
                y, z = y * math.cos(ax) - z * math.sin(ax), y * math.sin(ax) + z * math.cos(ax)
                x, z = x * math.cos(ay) + z * math.sin(ay), z * math.cos(ay) - x * math.sin(ay)
                x, y = x * math.cos(az) - y * math.sin(az), x * math.sin(az) + y * math.cos(az)
                out.append((o.position[0] + x, o.position[1] + y, o.position[2] + z))
    return out


def _hull(o: SceneObject) -> tuple[Point, Point]:
    at = corners(o)
    low, high = (tuple(f(p[k] for p in at) for k in range(3)) for f in (min, max))
    return (low[0], low[1], low[2]), (high[0], high[1], high[2])


def floor_gap(a: SceneObject, b: SceneObject) -> float:
    """Between two unturned footprints, by going back and forth to the nearest point of the other one."""

    def nearest(o: SceneObject, x: float, z: float) -> tuple[float, float]:
        w, d, _ = o.size
        return (min(max(x, o.position[0] - w / 2), o.position[0] + w / 2), min(max(z, o.position[2] - d / 2), o.position[2] + d / 2))

    p = (a.position[0], a.position[2])
    q = nearest(b, *p)
    for _ in range(8):
        p = nearest(a, *q)
        q = nearest(b, *p)
    return math.dist(p, q)


def seen(scene: Scene, a: SceneObject, b: SceneObject) -> bool:
    """Walks from one to the other and looks whether a point is inside of something that hides."""

    def look(o: SceneObject) -> Point:
        x, y, z = o.position
        return (x, y + o.size[2] / 2 - 0.1, z) if o.kind == "figure" else (x, y, z)

    start, end = look(a), look(b)
    solid = [_hull(o) for o in scene.objects if o.id not in (a.id, b.id) and KINDS[o.kind][0] and o.material not in CLEAR]
    for i in range(1, STEPS):
        at = [s + (e - s) * i / STEPS for s, e in zip(start, end, strict=True)]
        if any(all(low[k] < at[k] < high[k] for k in range(3)) for low, high in solid):
            return False
    return True


def _holds(scene: Scene, cues: Mapping[str, int], c: Constraint) -> bool:
    if c.kind == "cue-gap":
        return c.ticks is None or cues[c.objects[1]] >= cues[c.objects[0]] + c.ticks
    by_id = scene.by_id()
    a = by_id[c.objects[0]]
    b = by_id[c.objects[1]] if len(c.objects) > 1 else a
    if c.kind == "min-clearance":
        return c.metres is None or floor_gap(a, b) >= c.metres - 1e-9
    if c.kind in ("sightline", "hidden"):
        return seen(scene, a, b) is (c.kind == "sightline")
    if c.kind == "camera-inside":
        return a.kind == "camera" and 2 * abs(a.position[0]) <= scene.bounds[0] and 2 * abs(a.position[2]) <= scene.bounds[1]
    if c.kind == "route-order":
        xs = [by_id[i].position[0] for i in c.objects]
        return xs == sorted(set(xs))
    (al, ah), (bl, bh) = _hull(a), _hull(b)
    if c.kind == "inside-zone":
        return all(al[k] - 1e-7 <= bl[k] and bh[k] <= ah[k] + 1e-7 for k in range(3))
    return any(bh[k] <= al[k] + 1e-7 or bl[k] >= ah[k] - 1e-7 for k in range(3))


def _room_holds(scene: Scene, touched: set[str]) -> bool:
    """Only what the edit touched can have come into conflict: the scene before was checked."""
    w, d, h = scene.bounds
    hulls = {o.id: _hull(o) for o in scene.objects}
    for o in scene.objects:
        if o.id not in touched:
            continue
        low, high = hulls[o.id]
        if KINDS[o.kind][1] and not (
            low[0] >= -w / 2 - 1e-7 and high[0] <= w / 2 + 1e-7 and low[2] >= -d / 2 - 1e-7 and high[2] <= d / 2 + 1e-7
            and low[1] >= -1e-7 and high[1] <= h + 1e-7
        ):  # fmt: skip
            return False
        for other in scene.objects:
            if other.id == o.id or other.group != o.group or other.parent != o.parent or not (KINDS[o.kind][0] and KINDS[other.kind][0]):
                continue
            ol, oh = hulls[other.id]
            if all(min(high[k], oh[k]) - max(low[k], ol[k]) > 1e-7 for k in range(3)):
                return False
    return True


def allowed(task: Task, c: Candidate) -> bool:
    """What the second way says. Applying the edit, its locks and the muted cues stay with `judge`: they are no geometry."""
    verdict = judge(task, c)
    if verdict.after is None or any(w["code"] in ("cue-muted", "unknown-cue", "cue-outside") for w in verdict.witnesses):
        return False
    after = verdict.after
    return _room_holds(after, {o.target for o in c.ops}) and all(_holds(after, verdict.cues, r) for r in task.constraints)
