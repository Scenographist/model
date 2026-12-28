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

GENERATOR = "synthetic-scenes/2"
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
    #: Edits that break the rule that this kind of task is about.
    traps: list[Op] = field(default_factory=list)
    cue_traps: list[dict[str, int]] = field(default_factory=list)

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
    s.cue_traps = [{**s.cue_answer, "visit-2": 20 * second}, {**s.cue_answer, "zone-b": start * second}, {"visit-1": 21 * second}]
    return s


def openings(d: Dice) -> Draft:
    """A case stands in front of a door."""
    w, deep = d.between(10, 15), d.between(9, 12)
    s = Draft("architecture", (w, deep, d.between(3, 4.5)))
    x, back = d.between(-1.5, 1.5), round(-deep / 2 + 0.12, 2)
    door = s.add("opening", "Doorway", "set", (x, back), (d.between(1.4, 2.2), 0.2, 2.1))
    case = s.add("box", "Display case", "set", (x, round(back + 1.0, 2)), (d.between(1.0, 1.6), 0.8, 1.3))
    desk = s.add("box", "Reception desk", "props", (round(x + d.between(2.2, 2.8), 2), 0.5), (1.4, 0.7, 1.1))
    s.add("column", "Column", "set", (round(-w / 2 + 0.6, 2), 0), (0.4, 0.4, 3.0), locked=True)
    gap = d.between(1.3, 2.0)
    to = round(back + 0.1 + gap + 0.4 + d.between(0.1, 0.4), 2)
    wish = round(math.hypot(s.at(desk)[0] - x, 0.5 - to), 2)
    s.constraints = [Constraint("min-clearance", (door, case), gap)]
    s.objectives = [Objective("distance", (case, desk), wish)]
    s.brief = f"Keep {gap} m clear between the doorway and the display case. The case belongs {wish} m from the reception desk."
    s.answer = [s.move(case, x, to)]
    return s


def sightlines(d: Dice) -> Draft:
    """A flat hides the performer from one half of the audience."""
    w, deep = d.between(11, 16), d.between(9, 12)
    s = Draft("stage", (w, deep, d.between(5, 8)))
    performer = s.add("figure", "Performer", "people", (d.between(-0.3, 0.3), d.between(-2.4, -1.8)), (0.5, 0.3, 1.75), locked=True)
    rows = [s.add("figure", f"Seat {n}", "people", (x, d.between(3.2, 3.9)), (0.5, 0.3, 1.75), locked=True)
            for n, x in (("left", d.between(-1.8, -1.4)), ("right", d.between(1.4, 1.8)))]  # fmt: skip
    flat = s.add("box", "Flat", "props", (0.6, d.between(0.6, 1.0)), (d.between(1.2, 1.8), 0.2, 2.4))
    s.add("column", "Column", "set", (round(-w / 2 + 0.7, 2), 0), (0.4, 0.4, 4.0), locked=True)
    side = round(d.between(2.7, 3.3), 2)
    wish = round(math.hypot(side - s.at(performer)[0], s.at(flat)[2] - s.at(performer)[2]), 2)
    s.constraints = [Constraint("sightline", (r, performer)) for r in rows]
    s.objectives = [Objective("distance", (flat, performer), wish)]
    s.brief = f"Both seats must see the performer. The flat belongs {wish} m from the performer."
    s.answer = [s.move(flat, side, s.at(flat)[2])]
    s.traps = [s.move(flat, -0.6, s.at(flat)[2])]
    return s


def acoustics(d: Dice) -> Draft:
    """A loudspeaker stands inside the zone that has to stay quiet."""
    w = d.between(12, 16)
    s = Draft("interior", (w, d.between(8, 11), d.between(3.5, 5)))
    quiet = s.add("volume", "Quiet zone", "world", (round(-w / 4, 2), d.between(-0.5, 0.5)), (d.between(2.6, 3.4), 3.0, 2.8), locked=True)
    listener = s.add("figure", "Listener", "people", (d.between(1.8, 2.6), d.between(1.0, 1.8)), (0.5, 0.3, 1.75), locked=True)
    speaker = s.add("box", "Loudspeaker", "props", (s.at(quiet)[0], s.at(quiet)[2]), (0.4, 0.4, 0.6), 1.0, role="sound-emitter")
    s.add("box", "Absorber", "props", (round(w / 2 - 1, 2), 0), (0.2, 1.8, 1.8))
    reach, gap = d.between(2.4, 3.1), d.between(1.0, 1.6)
    s.constraints = [Constraint("outside-zone", (quiet, speaker)), Constraint("min-clearance", (speaker, listener), gap)]
    s.objectives = [Objective("distance", (speaker, listener), reach)]
    s.brief = f"The loudspeaker plays {reach} m from the listener, never within {gap} m, and stays out of the quiet zone."
    s.answer = [s.move(speaker, s.at(listener)[0], s.at(listener)[2] - reach)]
    s.traps = [s.move(speaker, s.at(quiet)[0] + 0.5, s.at(quiet)[2] - 0.5)]
    return s


def film(d: Dice) -> Draft:
    """A flag stands between the camera and the actor."""
    s = Draft("film", (d.between(10, 14), d.between(9, 12), d.between(4, 6)))
    actor = s.add("figure", "Actor", "people", (d.between(-0.2, 0.2), d.between(-1.8, -1.2)), (0.5, 0.3, 1.75), locked=True)
    s.add("wall", "Flag", "set", (0, d.between(0.7, 1.1)), (d.between(1.0, 1.4), 0.1, 2.6), locked=True)
    camera = s.add("camera", "Camera A", "cameras", (0, d.between(2.6, 3.2)), (0.3, 0.4, 0.3), 1.3, params=CAMERA)
    s.add("box", "Monitor cart", "props", (-3.5, 2.5), (0.7, 0.6, 1.2))
    far, high = d.between(3.2, 4.2), d.between(1.3, 1.9)
    turn = math.radians(d.whole(32, 44)) * d.one_of((-1, 1))
    s.constraints = [Constraint("camera-inside", (camera,)), Constraint("sightline", (camera, actor))]
    s.objectives = [Objective("distance", (camera, actor), far), Objective("height", (camera,), high)]
    s.brief = f"Camera A sees the actor from {far} m at a height of {high} m."
    at = s.at(actor)
    s.answer = [s.move(camera, at[0] + far * math.sin(turn), at[2] + far * math.cos(turn), high)]
    return s


def virtual_production(d: Dice) -> Draft:
    """A camera stands so close to a wall of lights that it would show their pattern."""
    deep = d.between(11, 14)
    s = Draft("film", (d.between(10, 14), deep, d.between(5, 7)))
    back = round(-deep / 2 + 0.6, 2)
    wall = s.add("wall", "LED wall", "set", (0, back), (d.between(6, 8), 0.2, 4.0), locked=True)
    actor = s.add("figure", "Actor", "people", (d.between(-0.8, 0.8), round(back + d.between(2.0, 2.8), 2)), (0.5, 0.3, 1.75))
    camera = s.add("camera", "Camera A", "cameras", (0, round(back + d.between(3.2, 3.8), 2)), (0.3, 0.4, 0.3), 1.3, params=CAMERA)
    s.add("box", "Lens case", "props", (3.5, 2.0), (0.8, 0.5, 0.5))
    least = d.between(4.2, 5.2)
    to = round(back + 0.1 + least + 0.2 + d.between(0.1, 0.5), 2)
    wish = round(math.hypot(s.at(actor)[0], to - s.at(actor)[2]), 2)
    s.constraints = [Constraint("min-clearance", (wall, camera), least), Constraint("camera-inside", (camera,)),
                     Constraint("min-clearance", (wall, actor), 1.5)]  # fmt: skip
    s.objectives = [Objective("distance", (camera, actor), wish)]
    s.brief = f"Keep the camera {least} m or more from the LED wall and {wish} m from the actor. The actor stays 1.5 m from the wall."
    s.answer = [s.move(camera, 0, to)]
    return s


def game(d: Dice) -> Draft:
    """Two starting points can see each other. Cover has to go between them, with room to pass."""
    w = d.between(14, 20)
    s = Draft("game", (w, d.between(10, 14), d.between(5, 8)))
    reach = round(w / 2 - d.between(1.2, 2.0), 2)
    one = s.add("figure", "Start blue", "people", (-reach, d.between(-1, 1)), (0.5, 0.3, 1.75), locked=True)
    two = s.add("figure", "Start red", "people", (reach, d.between(-1, 1)), (0.5, 0.3, 1.75), locked=True)
    cover = s.add("box", "Cover", "set", (d.between(-0.5, 0.5), d.between(3.0, 3.8)), (d.between(0.8, 1.4), d.between(2.0, 2.6), 2.4))
    flag = s.add("box", "Flag stand", "props", (0, d.between(-3.6, -3.0)), (0.5, 0.5, 1.5))
    s.add("ramp", "Ramp", "set", (round(-w / 4, 2), -3.5), (1.5, 1.0, 0.6), locked=True)
    room = d.between(2.0, 3.0)
    x = round(d.between(-0.8, 0.8), 2)
    z = round((s.at(one)[2] + s.at(two)[2]) / 2 + (s.at(two)[2] - s.at(one)[2]) * x / (2 * reach), 2)
    wish = round(math.hypot(x, z - s.at(flag)[2]), 2)
    s.constraints = [
        Constraint("hidden", (one, two)),
        Constraint("min-clearance", (cover, one), room),
        Constraint("min-clearance", (cover, two), room),
    ]
    s.objectives = [Objective("distance", (cover, flag), wish)]
    s.brief = f"The two starts must not see each other. Leave {room} m around each start, and put the cover {wish} m from the flag."
    s.answer = [s.move(cover, x, z)]
    s.traps = [s.move(cover, -reach + 1.2, s.at(one)[2])]
    return s


def sequence(d: Dice) -> Draft:
    """The lights come up before the scene change has had its time."""
    s = Draft("stage", (d.between(9, 15), d.between(8, 12), d.between(5, 8)))
    s.add("box", "Wagon", "set", (d.between(-2, 2), 0), (2.4, 1.6, 0.4))
    second = TICKS_PER_SECOND
    change, gap, late = d.whole(6, 20), d.whole(3, 8), d.whole(0, 2)
    s.timing = Timing(
        d.whole(45, 70) * second,
        {"scene-change": change * second, "lights-up": (change + 1) * second, "music": (change - 2) * second},
        frozenset({"scene-change"}),
    )  # fmt: skip
    s.constraints = [Constraint("cue-gap", ("scene-change", "lights-up"), None, gap * second)]
    s.objectives = [Objective("cue", ("lights-up",), (change + gap + late) * second)]
    s.brief = f"The lights come up at {change + gap + late} s, and never sooner than {gap} s after the scene change."
    s.cue_answer = {"lights-up": (change + gap + late) * second}
    s.cue_traps = [
        {"lights-up": (change + gap) * second - 1},
        {"lights-up": (change + gap + late) * second, "scene-change": 0},
        {"lights-up": (change + gap + late) * second, "music": change * second},
    ]
    return s


#: What an open or impossible task is made from. The scene and most of the text stay those of a task with an answer.
_OPEN: tuple[Callable[[Dice], Draft], ...] = (exhibition, openings, stage, virtual_production, sequence)
_IMPOSSIBLE: tuple[Callable[[Dice], Draft], ...] = (exhibition, openings, circulation, sightlines, film, virtual_production, sequence)


def ambiguous(d: Dice) -> Draft:
    """Nobody has said how much room or time is needed, so the right answer is a question."""
    s = d.one_of(_OPEN)(d)
    first = s.constraints[0]
    s.constraints[0] = replace(first, metres=None, ticks=None)
    said = f"{first.metres} m" if first.ticks is None else f"{first.ticks // TICKS_PER_SECOND} s"
    s.brief = s.brief.replace(said, "enough room" if first.ticks is None else "enough time", 1)
    # Every edit touches the open question.
    keep = {*first.objects}
    s.objects = [o if o.id in keep else replace(o, locked=True) for o in s.objects]
    s.cue_traps = [c for c in s.cue_traps if "lights-up" in c]
    return s


def _swap(s: Draft, i: str, **changes: object) -> None:
    s.objects = [replace(o, **changes) if o.id == i else o for o in s.objects]  # type: ignore[arg-type]


def infeasible(d: Dice) -> Draft:
    """No edit on offer can meet a rule, and the brief does not say so."""
    s = d.one_of(_IMPOSSIBLE)(d)
    first = s.constraints[0]
    if first.kind == "min-clearance":
        # Longer than the diagonal of the room, sometimes by little.
        more = round(math.hypot(s.bounds[0], s.bounds[1]) + d.between(0.2, 3), 2)
        s.constraints[0] = replace(first, metres=more)
        s.brief = s.brief.replace(f"{first.metres} m", f"{more} m", 1)
    elif first.kind == "route-order":
        # The first two stops are fixed, the wrong way round.
        a, b = (s.at(i) for i in first.objects[:2])
        _swap(s, first.objects[0], position=(b[0], a[1], a[2]), locked=True)
        _swap(s, first.objects[1], position=(a[0], b[1], b[2]), locked=True)
    elif first.kind == "cue-gap":
        more = s.timing.duration // TICKS_PER_SECOND + d.whole(1, 9)
        assert first.ticks is not None  # noqa: S101 - for the type checker
        s.constraints[0] = replace(first, ticks=more * TICKS_PER_SECOND)
        s.brief = s.brief.replace(f"{first.ticks // TICKS_PER_SECOND} s after", f"{more} s after")
    elif s.discipline == "stage":
        # The column that stands at the side in other rooms stands in the way here.
        seat, performer = s.at(first.objects[0]), s.at(first.objects[1])
        part = d.between(0.3, 0.45)
        column = next(o for o in s.objects if o.kind == "column")
        at = (round(performer[0] + part * (seat[0] - performer[0]), 2), column.position[1], round(performer[2] + part * (seat[2] - performer[2]), 2))
        _swap(s, column.id, position=at)
    else:
        # The flag is as wide as the room, right in front of the actor.
        flag, actor = (next(o for o in s.objects if o.kind == k) for k in ("wall", "figure"))
        _swap(s, flag.id, size=(round(s.bounds[0] - 0.1, 2), 0.1, 2.6), position=(0.0, flag.position[1], round(actor.position[2] + 0.45, 2)))
        cart = next(o for o in s.objects if o.kind == "box")
        _swap(s, cart.id, locked=True)
    return s


TASKS: Mapping[str, Callable[[Dice], Draft]] = {
    "exhibition": exhibition, "stage": stage, "circulation": circulation, "immersive": immersive, "lighting": lighting,
    "emitter": emitter, "cues": cues, "openings": openings, "sightlines": sightlines, "acoustics": acoustics, "film": film,
    "virtual-production": virtual_production, "game": game, "sequence": sequence, "ambiguous": ambiguous, "infeasible": infeasible,
}  # fmt: skip
#: Tasks whose right answer is no edit.
ABSTAIN = ("ambiguous", "infeasible")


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
        make([], {cue: s.timing.duration}),
        *(make([], c) for c in s.cue_traps),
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
        *(make([o]) for o in s.traps),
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
    # Ordered by a digest that takes in the task, so that a place in the list says nothing. By the id alone it did: an
    # edit like "turn it by 90 degrees" has one id in every room, and so had one place.
    options = tuple(found[k] for k in sorted(found, key=lambda k: sha256_hex(f"{own}:{variant}:{k}")))
    scene = Scene(family, world % 7, draft.discipline, draft.bounds, tuple(draft.objects))
    need(not scene_violations(scene), "GENERATOR_BROKEN", f"{family} starts from an invalid scene")
    task = Task(scene, draft.brief, tuple(draft.constraints), tuple(draft.objectives), draft.timing, options)
    return Sample(f"{family}.v{variant}", family, task_family, f"{GENERATOR}:{task_family}", seed, task, world=world, variant=variant)


def generate(worlds: int | Mapping[str, int], variants: int, seed: str) -> list[Sample]:
    """`worlds` rooms of each kind of task, or as many as are named for each."""
    plan = dict.fromkeys(TASKS, worlds) if isinstance(worlds, int) else worlds
    need(0 < sum(plan.values()) <= MAX_FAMILIES and min(plan.values()) >= 0 and 0 < variants <= 20, "TOO_MANY_SAMPLES", "over the limit")
    return [sample_of(t, w, v, seed) for t in plan for w in range(plan[t]) for v in range(variants)]
