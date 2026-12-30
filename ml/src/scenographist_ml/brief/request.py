"""Turns a brief that was read in full into a request for the planner. It adds no wish and no permission of its own."""

from collections.abc import Mapping
from dataclasses import replace
from fractions import Fraction
from typing import Literal

from ..data.candidates import make
from ..data.scene import TICKS_PER_SECOND, Constraint, Op
from ..data.schema import Objective, Task
from ..errors import need
from ..planner.layout import Search, Slide
from ..planner.pipeline import Request
from .reader import Reading
from .world import World, exact

_RULE: Mapping[str, Literal["sightline", "hidden"]] = {"sees": "sightline", "hides": "hidden"}


def unsaid(reading: Reading) -> tuple[str, ...]:
    """What was asked for and can't be told to the planner in full, for whoever shows its answer. In the order of the brief."""
    out: list[str] = []
    for w in reading.wants:
        if w.kind == "gap" and w.frame == "exact":
            out.append("exact-gap: the planner knows only the least clear space")
        elif w.kind == "turn" and (w.frame or "").startswith("faces:"):
            out.append("faces: the planner is told an angle, and not what has to be faced")
        elif w.kind == "cue":
            out.append("cue: the product's edit has no time, so all of it goes to a person")
    return tuple(dict.fromkeys(out))


def request(
    reading: Reading,
    world: World,
    project: str,
    document_sha256: str,
    epoch: int,
    *,
    slides: Mapping[str, Slide] | None = None,
    search: Search | None = None,
) -> Request:
    """The one edit that the brief spells out, its rules, and permission for exactly the fields that it changes.

    `slides` is how far somebody allows the solver to move things so that the rules can hold. The brief doesn't say it, so
    it has to come from the caller, and it can't cover what the brief protects.
    """
    need(reading.status == "proceed", "BRIEF_OPEN", "a brief with an open question can't be planned")
    need(reading.world == world.digest(), "STALE_REVISION", "the brief was read against another scene")
    objects, slides = world.scene.by_id(), dict(slides or {})
    protected = {i for w in reading.wants if w.kind == "protect" for i in w.ids}
    at = {o.id: [exact(v) for v in o.position] for o in world.scene.objects}
    yaw: dict[str, float] = {}
    cues: dict[str, int] = {}
    rules: list[Constraint] = []
    may: dict[str, set[str]] = {}
    for w in reading.wants:
        if w.kind == "protect":
            continue
        i = w.ids[0]
        if w.kind == "move" and w.by is not None:
            at[i] = [a + b for a, b in zip(at[i], w.by, strict=True)]
            may.setdefault(i, set()).add("position")
        elif w.kind == "turn" and w.value is not None:
            yaw[i] = float(w.value)
            may.setdefault(i, set()).add("rotation")
        elif w.kind == "cue" and w.value is not None:
            ticks: Fraction = w.value * TICKS_PER_SECOND
            need(ticks.denominator == 1, "BRIEF_OPEN", "a time between two ticks")
            cues[i] = int(ticks)
        elif w.kind == "gap" and w.value is not None:
            rules.append(Constraint("min-clearance", (w.ids[0], w.ids[1]), float(w.value)))
        elif w.kind in _RULE:
            rules.append(Constraint(_RULE[w.kind], (w.ids[0], w.ids[1])))
    for i in slides:
        need("position" in world.may_change.get(i, frozenset()), "NOT_PERMITTED", "nobody may slide this")
        may.setdefault(i, set()).add("position")
    need(not protected & {*may, *cues}, "PROTECTED", "the brief protects what would change")
    ops: list[Op] = []
    for i, parts in may.items():
        x, y, z = map(float, at[i])
        if (x, y, z) != objects[i].position:
            ops.append(Op("move", i, (x, y, z)))
        if "rotation" in parts:
            ops.append(Op("rotate", i, (objects[i].rotation[0], yaw[i], objects[i].rotation[2])))
    # A layout of the solver would compete with the edit that is spelled out, and could win without it.
    need(not (slides and (ops or cues)), "SLIDES_BESIDE_EDIT", "a brief that says where things go leaves nothing to the solver")
    # A no-op is offered too, if that is where the steps end. The planner says that nothing gets better, not this function.
    offered = (make(ops, {i: t for i, t in cues.items() if t != world.timing.cues[i]}),) if ops or cues else ()
    wishes = tuple(Objective("cue", (i,), t) for i, t in cues.items())
    task = Task(replace(world.scene), reading.text, tuple(rules), wishes, world.timing, offered)
    allowed = {i: frozenset(f) for i, f in may.items()}
    return Request(project, task, document_sha256, epoch, allowed, slides, {i: (t, t) for i, t in cues.items()}, search or Search())
