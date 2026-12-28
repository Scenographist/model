"""Turns a frozen scene and what may change in it into a question for the layout solver.

The solver knows boxes on a floor and cues. A rule that it can't express is not
sent. It is listed, and the hard checks of `data.schema.judge` decide it later.
"""

import itertools
import math
from collections.abc import Mapping, Sequence
from dataclasses import dataclass

from ..canonical import Json, canonical, sha256_hex
from ..data.candidates import Candidate, make
from ..data.scene import KINDS, TICKS_PER_SECOND, Constraint, Op, Scene, SceneObject, eye, half_extents
from ..data.schema import MAX_CANDIDATES, Objective, Task
from ..errors import need
from .solver import Alternative

MAX_FREEDOMS = 4
#: The solver works in whole micrometres. A stop is at least this much further right than the one before it.
STEP = 1e-5


@dataclass(frozen=True, slots=True)
class Slide:
    """An object may slide on the floor, inside of a rectangle of x and z. None is the whole scene."""

    metres: float
    area: tuple[float, float, float, float] | None = None
    #: Lowest and highest place of its centre in metres. None keeps its height. The solver never changes a height.
    lift: tuple[float, float] | None = None


@dataclass(frozen=True, slots=True)
class Search:
    seed: int = 1
    #: Tries of each of the solver's two methods.
    budget: int = 2_000
    grid: int = 15
    keep: int = 24

    def __post_init__(self) -> None:
        ok = 0 <= self.seed < 2**32 and 1 <= self.budget <= 20_000 and 2 <= self.grid <= 101 and 1 <= self.keep <= MAX_CANDIDATES
        need(ok, "BUDGET_REFUSED", "a search is outside its limits")


@dataclass(frozen=True, slots=True)
class Question:
    raw: bytes
    sha256: str
    #: Id of a limit in the question to the rule that it stands for.
    asked: Mapping[str, Constraint]
    #: Rules that the solver was not asked about.
    left: tuple[Constraint, ...]
    #: Wishes that it was not told about.
    unsaid: tuple[Objective, ...] = ()


def _rectangle(x0: float, z0: float, x1: float, z1: float) -> list[Json]:
    return [[x0, z0], [x1, z0], [x1, z1], [x0, z1]]


def _outline(o: SceneObject) -> list[Json]:
    """The footprint. One that is tilted gets the rectangle around it, which is never too small."""
    x, z = o.position[0], o.position[2]
    if o.rotation[0] or o.rotation[2]:
        ex, _, ez = half_extents(o)
        return _rectangle(x - ex, z - ez, x + ex, z + ez)
    w, d, turn = abs(o.size[0]) / 2, abs(o.size[1]) / 2, math.radians(o.rotation[1])
    c, s = (math.cos(turn), math.sin(turn)) if o.rotation[1] else (1.0, 0.0)
    return [[x + c * a + s * b, z - s * a + c * b] for a, b in ((-w, -d), (w, -d), (w, d), (-w, d))]


def _solid(o: SceneObject) -> dict[str, Json]:
    up = half_extents(o)[1]
    # Whole solids block the view here, as in the hard checks.
    return {
        "id": o.id, "role": "object", "outline": _outline(o), "base": o.position[1] - up, "top": o.position[1] + up,
        "opaque": True, "locked": o.locked,
    }  # fmt: skip


def _mark(o: SceneObject, above: float) -> dict[str, Json]:
    """An opening or a person is no solid, and a distance to it still counts. Its outline is hung above the scene, where
    it meets nobody and hides nothing: the solver measures distances on the plan."""
    return {**_solid(o), "base": above, "top": above + 1, "locked": True}


def _seen(o: SceneObject) -> dict[str, Json]:
    """The point of an object that has to be in sight, as a box of 2 cm. The solver wants the point on a solid. The hard
    checks look at the same point, and a person is no solid there either."""
    x, y, z = eye(o)
    return {
        "id": _eye_of(o.id), "role": "object", "outline": _rectangle(x - 0.01, z - 0.01, x + 0.01, z + 0.01), "base": y - 0.01, "top": y + 0.01,
        "opaque": False, "locked": True,
    }  # fmt: skip


def _eye_of(i: str) -> str:
    return f"{i}:seen"


def _order(c: Constraint, scene: Scene, free: Mapping[str, Slide]) -> list[dict[str, Json]] | None:
    """Stops from left to right. Between a stop that may move and one that may not, that is a zone for the first."""
    by, (w, d, _) = scene.by_id(), scene.bounds
    zones: list[dict[str, Json]] = []
    for a, b in itertools.pairwise(c.objects):
        if (a in free) == (b in free):
            # Two that move bind each other, which the solver can't say. Two that stand still are for the hard checks.
            return None
        moving, still = (by[b], by[a]) if b in free else (by[a], by[b])
        half, x = half_extents(moving)[0], still.position[0]
        low, high = (x + STEP - half, w / 2) if b in free else (-w / 2, x - STEP + half)
        if high - low <= 0:
            return None
        zones.append({"kind": "zone", "object": moving.id, "zone": _rectangle(low, -d / 2, high, d / 2)})
    return zones


def _limits(c: Constraint, scene: Scene, free: Mapping[str, Slide], solids: set[str], cues: Mapping[str, int]) -> list[dict[str, Json]] | None:
    """The same rule in the solver's words, or None if it has none for it."""
    by, one = scene.by_id(), c.objects
    if c.kind == "cue-gap":
        # A cue has no length in these tasks, so its end is its start.
        ok = c.ticks is not None and set(one) <= set(cues)
        return [{"kind": "after", "first": one[0], "then": one[1], "gapTicks": c.ticks}] if ok else None
    if not all(i in by for i in one):
        return None
    if c.kind == "min-clearance" and c.metres is not None:
        return [{"kind": "separation", "objects": [*one], "minM": c.metres}]
    if c.kind == "route-order":
        return _order(c, scene, free)
    if c.kind == "inside-zone" and one[1] in solids and one[0] not in free:
        return [{"kind": "zone", "object": one[1], "zone": _outline(by[one[0]])}]
    # The solver's eye and what it looks at stand still.
    if c.kind == "sightline" and one[0] not in free and one[0] not in solids and one[1] not in free:
        return [
            {
                "kind": "visible",
                "eye": [*eye(by[one[0]])],
                "target": {"id": one[1] if one[1] in solids else _eye_of(one[1]), "points": [[*eye(by[one[1]])]]},
            }
        ]
    return None


def ask_again(task: Task, search: Search) -> Question:
    """The same rules about a finished room, in which nothing may change. The solver then has one layout to judge."""
    return _question(task, {}, {}, search)


def ask_about(task: Task, slides: Mapping[str, Slide], shifts: Mapping[str, tuple[int, int]], search: Search) -> Question:
    """`slides` and `shifts` are all that may change. Nothing else is a freedom, whatever a brief says."""
    by = task.scene.by_id()
    need(1 <= len(slides) + len(shifts) <= MAX_FREEDOMS, "FREEDOM_REFUSED", f"1 to {MAX_FREEDOMS} things may change at once")
    for i, slide in slides.items():
        need(i in by, "FOREIGN_ID", "an object is not in this scene")
        need(not by[i].locked, "OBJECT_LOCKED", "a locked object may not move")
        need(math.isfinite(slide.metres) and slide.metres > 0, "FREEDOM_REFUSED", "a slide needs a length")
        ok = slide.lift is None or (all(map(math.isfinite, slide.lift)) and 0 <= slide.lift[0] <= slide.lift[1] <= task.scene.bounds[2])
        need(ok, "FREEDOM_REFUSED", "a lift stays between the floor and the ceiling")
    for i, (first, last) in shifts.items():
        need(i in task.timing.cues, "FOREIGN_ID", "a cue is not in this piece")
        need(i not in task.timing.muted, "CUE_MUTED", "a muted cue may not move")
        need(0 <= first <= last < task.timing.duration, "FREEDOM_REFUSED", "a cue stays inside the piece")
    return _question(task, slides, shifts, search)


def _question(task: Task, slides: Mapping[str, Slide], shifts: Mapping[str, tuple[int, int]], search: Search) -> Question:
    scene, by = task.scene, task.scene.by_id()
    w, d = scene.bounds[0] / 2, scene.bounds[1] / 2
    solids = [o for o in scene.objects if KINDS[o.kind][0] or o.id in slides]
    names = {o.id for o in solids}
    room = "room"
    while room in by:
        room += "'"
    limits: list[Json] = []
    asked, left = {}, []
    for n, c in enumerate(task.constraints):
        found = _limits(c, scene, slides, names, task.timing.cues)
        if found is None:
            left.append(c)
        else:
            asked[f"rule-{n}"] = c
            limits.extend({"id": f"rule-{n}" if k == 0 else f"rule-{n}/{k}", **limit} for k, limit in enumerate(found))
    near = {i for c in asked.values() if c.kind == "min-clearance" for i in c.objects} - names
    seen = {c.objects[1] for c in asked.values() if c.kind == "sightline"} - names
    marks = [_mark(by[i], scene.bounds[2] + 1) for i in sorted(near)] + [_seen(by[i]) for i in sorted(seen)]
    goals: list[Json] = []
    told = set()
    for n, wish in enumerate(task.objectives):
        if wish.kind != "distance" or wish.value <= 0:
            continue
        movable, fixed = [r for r in wish.refs if r in slides], [r for r in wish.refs if r not in slides]
        if len(movable) == len(fixed) == 1:
            p = by[fixed[0]].position
            told.add(n)
            goals.append({
                "id": f"wish-{n}", "kind": "viewing-distance", "object": movable[0], "eye": [p[0], p[2]], "preferredM": wish.value,
                "weight": 1, "scale": 1,
            })  # fmt: skip
    # Among equals, the layout that changes less.
    if slides or not shifts:
        goals.append({"id": "still", "kind": "movement", "weight": 0.1, "scale": 1})
    if shifts:
        goals.append({"id": "steady", "kind": "retiming", "weight": 0.1, "scale": TICKS_PER_SECOND})
    freedoms: list[Json] = [
        {"object": i, "zone": _rectangle(*(s.area or (-w, -d, w, d))), "maxMoveM": s.metres} for i, s in sorted(slides.items())
    ]  # fmt: skip
    freedoms += [{"cue": i, "earliestTick": a, "latestTick": b} for i, (a, b) in sorted(shifts.items())]
    question: dict[str, Json] = {
        "scene": {
            "schema": "sceno.model.route-scene/v1", "id": scene.id, "revision": scene.revision, "units": "m", "scaleSource": "authored",
            "rooms": [{"id": room, "outline": _rectangle(-w, -d, w, d)}], "portals": [], "routes": [],
            "solids": [*(_solid(o) for o in solids), *marks],
            "cues": [{"id": i, "startTick": t, "ticks": 0, "tracks": []} for i, t in sorted(task.timing.cues.items())],
        },
        "revision": scene.revision, "freedoms": freedoms, "limits": limits, "goals": goals, "outputs": {},
        "seed": search.seed, "budget": search.budget, "grid": search.grid, "keep": search.keep,
    }  # fmt: skip
    # In the one canonical form, so that 4 and 4.0 give one question and one digest.
    raw = canonical(question).encode()
    return Question(raw, sha256_hex(raw), asked, tuple(left), tuple(w for n, w in enumerate(task.objectives) if n not in told and w.kind != "cue"))


def as_candidate(task: Task, found: Alternative) -> Candidate:
    """The solver's slide as the product's `move`, whose height stays as it is."""
    by = task.scene.by_id()
    need(set(found.slides) <= set(by) and set(found.shifts) <= set(task.timing.cues), "FOREIGN_ID", "the solver names something else")
    ops = [
        Op("move", i, (by[i].position[0] + x, by[i].position[1], by[i].position[2] + z))
        for i, (x, z) in sorted(found.slides.items())
    ]  # fmt: skip
    return changes(task, ops, {i: task.timing.cues[i] + n for i, n in found.shifts.items()})


def wished(task: Task, shifts: Mapping[str, tuple[int, int]]) -> dict[str, int]:
    """The cue times that somebody asked for, where they may be, and none if all cues are there already. The solver only
    knows how to move cues little."""
    times = {
        w.refs[0]: int(w.value) for w in task.objectives
        if w.kind == "cue" and w.refs[0] in shifts and w.value == int(w.value) and shifts[w.refs[0]][0] <= w.value <= shifts[w.refs[0]][1]
    }  # fmt: skip
    return times if any(task.timing.cues[i] != t for i, t in times.items()) else {}


def changes(task: Task, ops: Sequence[Op], cues: Mapping[str, int]) -> Candidate:
    """An edit that names only cues whose time it changes. Who reads it takes each line for a change."""
    return make(ops, {i: t for i, t in cues.items() if task.timing.cues[i] != t})
