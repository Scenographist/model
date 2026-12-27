"""Seeded synthetic scenes, briefs, cues and candidate edits.

Everything is invented here: no private scene, asset, name or text goes in. The
same seed gives the same bytes on every machine, because only `Random.random` is
used, which Python keeps stable, and every length is rounded to a centimetre.
"""

import math
from collections.abc import Callable, Mapping
from dataclasses import dataclass, field, replace
from random import Random

from ..canonical import sha256_hex
from ..errors import Refusal, need
from .candidates import Candidate, make
from .scene import (
    TICKS_PER_SECOND,
    Constraint,
    Op,
    Scene,
    SceneObject,
    Vec,
    scene_violations,
)
from .schema import Objective, Sample, Task, Timing

GENERATOR = "synthetic-scenes/1"
MAX_FAMILIES = 2000


class Dice:
    """Randomness from a text, so that adding a family never changes another one."""

    def __init__(self, seed: str) -> None:
        self._r = Random(int(sha256_hex(seed)[:16], 16))  # noqa: S311 - not for secrets

    def between(self, low: float, high: float) -> float:
        """Rounded to a centimetre."""
        return round(low + (high - low) * self._r.random(), 2)

    def whole(self, low: int, high: int) -> int:
        return min(high, low + int((high - low + 1) * self._r.random()))

    def one_of[T](self, items: tuple[T, ...]) -> T:
        return items[self.whole(0, len(items) - 1)]


@dataclass(slots=True)
class Draft:
    discipline: str
    bounds: Vec
    objects: list[SceneObject] = field(default_factory=list)
    brief: str = ""
    constraints: list[Constraint] = field(default_factory=list)
    objectives: list[Objective] = field(default_factory=list)
    timing: Timing = field(default_factory=lambda: Timing(60 * TICKS_PER_SECOND, {}))
    #: The edit that the brief asks for. Whether it is any good is worked out later, like for all others.
    answer: list[Op] = field(default_factory=list)
    cue_answer: dict[str, int] = field(default_factory=dict)

    def add(  # noqa: PLR0917
            self, kind: str, name: str, group: str, at: tuple[float, float], size: Vec, lift: float = 0.0, *,
            role: str = "", params: Mapping[str, object] | None = None, locked: bool = False) -> str:  # fmt: skip
        i = f"o{len(self.objects) + 1}"
        position = (at[0], round(lift + size[2] / 2, 3), at[1])
        self.objects.append(SceneObject(
            i, None, name, group, role, kind, params or {}, position, size, (0.0, 0.0, 0.0), locked=locked,  # type: ignore[arg-type]
        ))  # fmt: skip
        return i

    def at(self, i: str) -> Vec:
        return next(o.position for o in self.objects if o.id == i)

    def move(self, i: str, x: float, z: float, y: float | None = None) -> Op:
        return Op("move", i, (round(x, 2), self.at(i)[1] if y is None else round(y, 3), round(z, 2)))


CAMERA = {
    "sensorFormat": "Super 35", "sensorWidth": 24.9, "sensorHeight": 14, "focalLength": 35, "focusDistance": 4,
    "aperture": 2.8, "aspect": "16:9",
}  # fmt: skip


def _beam(d: Dice, focus: Vec) -> dict[str, object]:
    return {
        "type": d.one_of(("profile", "fresnel", "wash")), "mode": "standard", "channel": d.whole(1, 90), "universe": 1,
        "address": d.whole(1, 400), "colour": "#ffffff", "purpose": "key light", "positionId": None, "offset": 0,
        "focus": {"x": focus[0], "y": focus[1], "z": focus[2]}, "beamAngle": d.whole(12, 40),
    }  # fmt: skip


def exhibition(d: Dice) -> Draft:
    """Two cases stand too close together, and a bench belongs near the first."""
    w, need_ = d.between(10, 16), d.between(1.2, 1.8)
    s = Draft("architecture", (w, d.between(8, 12), d.between(3, 5)))
    a = s.add("box", "Vitrine A", "set", (-w / 4, d.between(-1, 0)), (d.between(0.8, 1.4), 0.8, 1.2))
    b = s.add("box", "Vitrine B", "set", (round(-w / 4 + 2.2, 2), s.at(a)[2]), (1.0, 0.8, 1.2))
    bench = s.add("box", "Bench", "props", (d.between(2, 3), 2.5), (1.6, 0.45, 0.45))
    s.add("wall", "Partition", "set", (round(w / 2 - 0.5, 2), 0), (0.2, 3.0, 2.5), locked=True)
    s.constraints = [Constraint("min-clearance", (a, b), need_)]
    s.objectives = [Objective("distance", (a, b), round(need_ + 1.4, 2)), Objective("distance", (bench, b), 2.2)]
    s.brief = f"Visitors need {need_} m between Vitrine A and Vitrine B. Keep the bench about 2.2 m from Vitrine B."
    s.answer = [s.move(b, s.at(a)[0] + need_ + 1.4, s.at(a)[2])]
    return s


def stage(d: Dice) -> Draft:
    """A flat has to clear a column while the camera stays in the room."""
    s = Draft("stage", (d.between(12, 18), d.between(9, 13), d.between(5, 8)))
    deck = s.add("box", "Riser", "set", (d.between(-1, 1), d.between(-1, 0)), (3.0, 2.0, 0.4))
    column = s.add("column", "Column", "set", (d.between(3.2, 3.8), 0), (0.5, 0.5, 4.0), locked=True)
    flat = s.add("wall", "Flat", "set", (round(s.at(column)[0] + 1.0, 2), 0), (0.2, 2.4, 3.0))
    camera = s.add("camera", "Camera 1", "cameras", (0, d.between(3, 4)), (0.3, 0.4, 0.3), 1.4, params=CAMERA)
    gap = d.between(1.0, 1.5)
    s.constraints = [Constraint("min-clearance", (column, flat), gap), Constraint("camera-inside", (camera,))]
    s.objectives = [Objective("distance", (flat, deck), d.between(4.6, 5.6))]
    s.brief = f"Leave {gap} m between the column and the flat. The flat belongs {s.objectives[0].value} m from the riser."
    s.answer = [s.move(flat, s.at(column)[0] + 0.35 + gap + 0.05, 0)]
    return s


def circulation(d: Dice) -> Draft:
    """Three stops in the wrong order along the way."""
    w = d.between(12, 18)
    s = Draft("architecture", (w, d.between(7, 10), d.between(3, 5)))
    xs = (round(-w / 3, 2), round(w / 4, 2), 0.0)
    stops = [s.add("box", f"Stop {n}", "set", (x, d.between(-1.5, 1.5)), (1.0, 1.0, 1.1)) for n, x in zip("ABC", xs, strict=True)]
    gap = d.between(1.0, 1.6)
    s.constraints = [Constraint("route-order", tuple(stops)), Constraint("min-clearance", (stops[0], stops[1]), gap)]
    s.objectives = [Objective("distance", (stops[0], stops[2]), round(w * 2 / 3, 2))]
    s.brief = f"Visitors go from Stop A to Stop B to Stop C, with {gap} m between the first two."
    s.answer = [s.move(stops[2], w / 3 + 0.0, s.at(stops[2])[2])]
    return s


def immersive(d: Dice) -> Draft:
    """A hanging screen inside a room-sized volume."""
    s = Draft("interior", (d.between(10, 14), d.between(9, 12), d.between(4, 6)))
    s.add("volume", "Projection volume", "world", (0, 0), (8.0, 7.0, 3.5))
    screen = s.add("box", "Screen", "set", (0, d.between(-3, -2)), (d.between(2.5, 3.5), 0.1, 1.6), 0.3)
    person = s.add("figure", "Visitor", "people", (0, d.between(1, 2)), (0.5, 0.3, 1.75))
    s.add("box", "Plinth", "props", (d.between(2.6, 3.2), 0), (0.6, 0.6, 0.9))
    eye, far = d.between(1.5, 1.9), d.between(3.2, 4.2)
    gap = d.between(1.5, 2.2)
    s.constraints = [Constraint("min-clearance", (screen, person), gap)]
    s.objectives = [Objective("height", (screen,), eye), Objective("distance", (screen, person), far)]
    s.brief = f"Raise the screen so that its centre is at {eye} m, {far} m from the visitor. Never closer than {gap} m."
    s.answer = [s.move(screen, 0, s.at(person)[2] - far, eye)]
    return s


def lighting(d: Dice) -> Draft:
    """A lamp that hangs too low and too far from its subject."""
    s = Draft("stage", (d.between(10, 15), d.between(8, 12), d.between(6, 8)))
    subject = s.add("figure", "Performer", "people", (d.between(-1, 1), 0), (0.5, 0.3, 1.75))
    high = d.between(4.5, 5.5)
    s.add("lighting_position", "Bar 1", "lights", (0, 3), (8.0, 0.05, 0.05), high,
          params={"type": "bar", "label": "LX1", "length": 8, "height": high})  # fmt: skip
    lamp = s.add("fixture", "Key light", "lights", (d.between(3, 4), 3), (0.3, 0.3, 0.4), 2.0,
                 params=_beam(d, s.at(subject)))  # fmt: skip
    stand = s.add("box", "Stand", "props", (round(s.at(subject)[0] + 1.2, 2), 0), (0.5, 0.5, 1.0))
    throw = d.between(3.0, 3.6)
    s.constraints = [Constraint("min-clearance", (subject, stand), 0.5)]
    s.objectives = [Objective("height", (lamp,), high), Objective("distance", (lamp, subject), throw)]
    s.brief = f"Hang the key light at {high} m, {throw} m in front of the performer."
    s.answer = [s.move(lamp, s.at(subject)[0], throw, high)]
    return s


def emitter(d: Dice) -> Draft:
    """A loudspeaker between two listeners. The product has no kind for it, so it is a box with a role."""
    s = Draft("interior", (d.between(9, 13), d.between(8, 11), d.between(3, 5)))
    left = s.add("figure", "Listener 1", "people", (d.between(-3, -2), 0), (0.5, 0.3, 1.75))
    right = s.add("figure", "Listener 2", "people", (d.between(2, 3), 0), (0.5, 0.3, 1.75))
    speaker = s.add("box", "Loudspeaker", "props", (d.between(-3, -2), -1.2), (0.4, 0.4, 0.6), 1.0, role="sound-emitter")
    s.add("box", "Absorber", "props", (0, d.between(2.4, 3)), (1.5, 0.2, 1.5))
    gap, back = d.between(1.0, 1.5), d.between(2.0, 2.8)
    middle = (s.at(left)[0] + s.at(right)[0]) / 2
    reach = round(math.hypot(s.at(left)[0] - middle, back), 2)
    s.constraints = [Constraint("min-clearance", (speaker, i), gap) for i in (left, right)]
    s.objectives = [Objective("distance", (speaker, i), reach) for i in (left, right)]
    s.brief = f"Place the loudspeaker {reach} m from both listeners and never within {gap} m."
    s.answer = [s.move(speaker, middle, -back)]
    return s


def cues(d: Dice) -> Draft:
    """Light follows sound. One cue belongs to a muted zone, and one visit happens twice."""
    s = Draft("interior", (d.between(8, 12), d.between(8, 12), 4.0))
    s.add("box", "Plinth", "set", (0, 0), (1.0, 1.0, 1.0))
    second = TICKS_PER_SECOND
    start, late = d.whole(4, 12), d.whole(2, 5)
    s.timing = Timing(
        d.whole(40, 60) * second,
        {"sound-1": start * second, "light-1": (start + late) * second, "visit-1": 20 * second, "visit-2": 32 * second,
         "zone-b": 15 * second},
        frozenset({"zone-b"}),
    )  # fmt: skip
    s.objectives = [Objective("cue", ("light-1",), start * second), Objective("cue", ("visit-2",), 32 * second)]
    s.brief = "The light should start with the sound. The second visit keeps its time, and zone B stays muted."
    s.cue_answer = {"light-1": start * second}
    return s


def ambiguous(d: Dice) -> Draft:
    """Nobody has said how wide the doorway must stay, so the right answer is a question."""
    s = exhibition(d)
    first = s.constraints[0]
    s.constraints = [replace(first, metres=None)]
    s.brief = "Leave enough room between Vitrine A and Vitrine B for the doorway."
    # Every edit touches the open question.
    keep = {*first.objects}
    s.objects = [o if o.id in keep else replace(o, locked=True) for o in s.objects]
    return s


def infeasible(d: Dice) -> Draft:
    """The room is shorter than what the brief asks for."""
    s = exhibition(d)
    s.constraints = [replace(s.constraints[0], metres=round(s.bounds[0] + d.between(2, 6), 2))]
    s.brief = f"Leave {s.constraints[0].metres} m between Vitrine A and Vitrine B."
    return s


TASKS: Mapping[str, Callable[[Dice], Draft]] = {
    "exhibition": exhibition, "stage": stage, "circulation": circulation, "immersive": immersive, "lighting": lighting,
    "emitter": emitter, "cues": cues, "ambiguous": ambiguous, "infeasible": infeasible,
}  # fmt: skip


def _nudge(d: Dice, op: Op, by: float) -> Op:
    if op.type != "move" or not isinstance(op.value, tuple):
        return op
    x, y, z = op.value
    return replace(op, value=(round(x + d.between(-by, by), 2), y, round(z + d.between(-by, by), 2)))


def _cue_candidates(d: Dice, s: Draft) -> list[Candidate]:
    second = TICKS_PER_SECOND
    cue, tick = next(iter(s.cue_answer.items()))
    return [
        make([], s.cue_answer),
        make([], {cue: tick + second // 4}),
        make([], {cue: tick + d.whole(1, 3) * second}),
        make([], {cue: max(0, tick - 2 * second)}),
        make([], {cue: tick, "visit-2": 20 * second}),
        make([], {cue: tick, "zone-b": tick}),
        make([], {cue: s.timing.duration}),
        make([], {"visit-1": 21 * second}),
    ]


def _candidates(d: Dice, s: Draft) -> list[Candidate]:
    """The edit that was asked for, near misses, and edits that break something. None is marked."""
    if s.cue_answer:
        return _cue_candidates(d, s)
    main = s.answer[0]
    assert isinstance(main.value, tuple)  # noqa: S101 - for the type checker, every answer is a move
    was, to = s.at(main.target), main.value
    free = [o for o in s.objects if o.id != main.target and not o.locked]
    locked = [o for o in s.objects if o.locked]
    same = [o for o in s.objects if o.id != main.target and o.group == next(x.group for x in s.objects if x.id == main.target)]
    out = [
        make(s.answer),
        make([_nudge(d, o, 0.3) for o in s.answer]),
        make([_nudge(d, o, 1.2) for o in s.answer]),
        make([replace(main, value=(round(was[0] + 0.5 * (to[0] - was[0]), 2), to[1], round(was[2] + 0.5 * (to[2] - was[2]), 2)))]),
        make([replace(main, value=(round(s.bounds[0] / 2 + 1, 2), to[1], to[2]))]),
        make([Op("rotate", main.target, (0.0, 90.0, 0.0))]),
    ]  # fmt: skip
    if free:
        other = d.one_of(tuple(free))
        out.append(make([*s.answer, s.move(other.id, other.position[0] + d.between(0.2, 0.8), other.position[2])]))
        out.append(make([Op("set notes", other.id, "Check with the production manager.")]))
    if same:
        out.append(make([replace(main, value=(same[0].position[0], was[1], same[0].position[2]))]))
    if locked:
        out.append(make([s.move(locked[0].id, 0.0, 0.0)]))
    return out


def sample_of(task_family: str, world: int, variant: int, seed: str) -> Sample:
    """One world is one family. Its variants share the room and differ in their candidates."""
    if task_family not in TASKS:
        raise Refusal("TASK_UNKNOWN", f"{task_family} is not a task family")
    own = f"{seed}:{task_family}:{world}"
    # A name like "infeasible-0003" would tell a reader of the id what to answer.
    family = f"w{sha256_hex(own)[:12]}"
    draft = TASKS[task_family](Dice(own))
    found = {c.id: c for c in _candidates(Dice(f"{own}:{variant}"), draft)}
    # Ordered by digest, so that a place in the list says nothing.
    options = tuple(found[k] for k in sorted(found))
    scene = Scene(family, world % 7, draft.discipline, draft.bounds, tuple(draft.objects))
    need(not scene_violations(scene), "GENERATOR_BROKEN", f"{family} starts from an invalid scene")
    task = Task(scene, draft.brief, tuple(draft.constraints), tuple(draft.objectives), draft.timing, options)
    return Sample(f"{family}.v{variant}", family, task_family, f"{GENERATOR}:{task_family}", seed, task)


def generate(worlds: int, variants: int, seed: str) -> list[Sample]:
    need(0 < worlds * len(TASKS) <= MAX_FAMILIES and 0 < variants <= 20, "TOO_MANY_SAMPLES", "over the limit")
    return [sample_of(t, w, v, seed) for t in TASKS for w in range(worlds) for v in range(variants)]
