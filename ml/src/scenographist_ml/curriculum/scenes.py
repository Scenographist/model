"""Rooms of five design domains, each in four versions that differ in one rule.

`plain` has a good answer. In `changed` one rule is another one, and the answer that was right breaks it. In `impossible`
one rule asks for more than the room has. In `open` nobody has said how much one rule asks for. Scene, wishes and edits are
the same in all four, so only the rule can explain a different answer.

The builder says which edit is right and which ones have to fail, from how it made the room. `room` stops when the hard
rules disagree. Every length is invented. None of them is a building rule or an accessibility standard.
"""

import math
from collections.abc import Callable, Mapping, Sequence
from dataclasses import dataclass, field, replace
from typing import Literal

from ..canonical import sha256_hex
from ..data.candidates import Candidate, make
from ..data.generate import CAMERA, Dice, Draft, _beam
from ..data.scene import TICKS_PER_SECOND, Constraint, Op, Scene, scene_violations
from ..data.schema import Objective, Sample, Task, Timing
from ..errors import need

GENERATOR = "domain-curriculum/1"
type Kind = Literal["plain", "changed", "impossible", "open"]
KINDS: tuple[Kind, ...] = ("plain", "changed", "impossible", "open")
type Edit = Sequence[Op] | Mapping[str, int]
#: Objects that only fill the room, by size class. They make a scene larger and change no answer.
SCALES: Mapping[str, int] = {"small": 0, "medium": 10, "large": 40}


@dataclass(frozen=True, slots=True)
class Domain:
    discipline: str
    width: tuple[float, float]
    depth: tuple[float, float]
    height: tuple[float, float]
    filler: str
    #: For each topic: what moves, and then what stands around it. For `cues`: the cue that is set, the one before it, and another one.
    names: Mapping[str, tuple[str, ...]]


DOMAINS: Mapping[str, Domain] = {
    "exhibition": Domain("interior", (12, 16), (8, 11), (3.5, 5), "Stool", {
        "layout": ("Display table", "Vitrine"), "objects": ("Plinth", "Tall case", "Low case"),
        "lighting": ("Spot", "Sculpture", "Banner", "Track zone"), "camera": ("Visitor camera", "Guide", "Guest", "Text panel", "Back wall"),
        "routes": ("Station 2", "Station 1", "Station 3", "Long wall"),
        "acoustics": ("Loudspeaker", "Visitor", "Reading corner", "Film corner"),
        "cues": ("projection-start", "room-dark", "sound-start"), "accessibility": ("Ticket desk", "Entrance", "Turning space"),
    }),
    "theatre": Domain("stage", (12, 18), (9, 13), (6, 9), "Seat", {
        "layout": ("Flat", "Proscenium leg"), "objects": ("Throne", "Stair unit", "Tree"),
        "lighting": ("Profile", "Actor", "Border", "Bar zone"), "camera": ("Relay camera", "Singer", "Dancer", "Scrim", "Pit rail"),
        "routes": ("Prop table", "Entrance left", "Entrance right", "Cyclorama"),
        "acoustics": ("Monitor", "Pianist", "Prompt corner", "Orchestra corner"),
        "cues": ("lights-up", "scene-change", "music"), "accessibility": ("Merchandise stand", "Auditorium door", "Wheelchair space"),
    }),
    "film": Domain("film", (11, 16), (10, 13), (5, 8), "Flight case", {
        "layout": ("Set wall", "LED wall"), "objects": ("Hero car part", "Green cube", "Tracking mast"),
        "lighting": ("Key light", "Lead actor", "Diffusion frame", "Grid zone"),
        "camera": ("Camera A", "Lead actor", "Second actor", "Flag", "Video village"),
        "routes": ("Mark 2", "Mark 1", "Mark 3", "Backdrop"), "acoustics": ("Generator", "Sound recordist", "Dialogue area", "Interview area"),
        "cues": ("camera-move", "wall-switch", "smoke"), "accessibility": ("Make-up desk", "Stage door", "Ramp landing"),
    }),
    "game": Domain("game", (13, 20), (10, 14), (5, 8), "Crate", {
        "layout": ("Cover block", "Tower"), "objects": ("Loot chest", "Pillar", "Statue"),
        "lighting": ("Torch light", "Boss", "Tapestry", "Ceiling zone"), "camera": ("Scene camera", "Hero", "Rival", "Boulder", "Cliff"),
        "routes": ("Checkpoint 2", "Checkpoint 1", "Checkpoint 3", "Canyon wall"),
        "acoustics": ("Waterfall emitter", "Player start", "Dialogue zone", "Stealth zone"),
        "cues": ("door-open", "alarm", "voice-line"), "accessibility": ("Shop counter", "Portal", "Assist area"),
    }),
    "architecture": Domain("architecture", (12, 18), (9, 12), (3, 4.5), "Chair", {
        "layout": ("Shelf", "Core wall"), "objects": ("Kitchen island", "Hearth", "Stair block"),
        "lighting": ("Pendant", "Reader", "Curtain", "Ceiling zone"), "camera": ("Render camera", "Resident", "Neighbour", "Fin", "Window front"),
        "routes": ("Reception", "Gate", "Lift lobby", "Glass front"), "acoustics": ("Air handler", "Desk worker", "Quiet room", "Meeting corner"),
        "cues": ("blinds-open", "sun-up", "heating-on"), "accessibility": ("Bench", "Lobby door", "Turning space"),
    }),
}  # fmt: skip


@dataclass(slots=True)
class World:
    """Rule 0 has a number: metres or ticks. The impossible and the open version change it."""

    draft: Draft
    #: The brief, with a place for the text of rule 0 (`{amount}`) and sometimes for another one (`{other}`).
    says: str
    #: Most that rule 0 could ask for here, in metres or in ticks.
    most: float
    changed: tuple[int, Constraint]
    right: Mapping[str, Edit]
    #: Edits that break a rule in that version, whatever else is on offer.
    breaks: Mapping[str, Sequence[Edit]]
    more: Sequence[Edit] = ()
    other: tuple[str, str] = ("", "")


def _farthest(s: Draft, fixed: str, moved: str, low: tuple[float, float], high: tuple[float, float]) -> float:
    """The widest gap that `moved` can have to `fixed` when its centre stays between two corners."""
    a, b = (next(o for o in s.objects if o.id == i) for i in (fixed, moved))
    gap = [max(0.0, max(a.position[k] - low[n], high[n] - a.position[k]) - (a.size[n] + b.size[n]) / 2) for n, k in enumerate((0, 2))]
    return math.hypot(*gap)


def _in_room(s: Draft, fixed: str, moved: str, *, edge: bool = True) -> float:
    size = next(o.size for o in s.objects if o.id == moved)
    x, z = ((s.bounds[n] - (size[n] if edge else 0)) / 2 for n in (0, 1))
    return _farthest(s, fixed, moved, (-x, -z), (x, z))


def _turn(i: str) -> Edit:
    return [Op("rotate", i, (0.0, 90.0, 0.0))]


def _steps(d: Dice) -> tuple[float, float, float]:
    """What a rule asks for, how much more it asks for when it is changed, and how much room the right edit leaves."""
    more = d.between(0.5, 0.9)
    return d.between(0.9, 1.6), more, d.between(0.04, 0.3)


def layout(d: Dice, s: Draft, n: tuple[str, ...]) -> World:
    """One thing stands too close to a fixed one."""
    g, more, spare = _steps(d)
    left = round(-s.bounds[0] / 2 + 1.2, 2)
    a = s.add("wall", n[1], "set", (left, 0), (0.4, d.between(2.0, 3.0), 2.6), locked=True)
    t = s.add("box", n[0], "set", (round(left + 1.4, 2), d.between(-0.4, 0.4)), (d.between(0.8, 1.6), 0.8, d.between(0.9, 2.2)))
    z, face = s.at(t)[2], left + 0.2 + next(o.size[0] for o in s.objects if o.id == t) / 2
    x = round(face + g + spare, 2)
    s.constraints = [Constraint("min-clearance", (a, t), g)]
    s.objectives = [Objective("distance", (a, t), round(math.hypot(x - left, z), 2))]
    yes, wide = s.move(t, x, z), s.move(t, x + more, z)
    return World(
        s, f"Leave {{amount}} between the {n[1]} and the {n[0]}. The {n[0]} belongs {s.objectives[0].value} m from the {n[1]}.",
        _in_room(s, a, t), (0, Constraint("min-clearance", (a, t), round(g + more, 2))), {"plain": [yes], "changed": [wide]},
        {"plain": [[s.move(t, x - spare - 0.05, z)]], "changed": [[yes]]}, [[s.move(t, x + more + 1.5, z)], [s.move(t, left, z)]],
    )  # fmt: skip


def objects(d: Dice, s: Draft, n: tuple[str, ...]) -> World:
    """One thing between two fixed ones, with room on both sides."""
    g, more, spare = _steps(d)
    h, wide = d.between(0.8, 1.2), d.between(0.7, 1.2)
    left = round(-s.bounds[0] / 2 + 1.0, 2)
    right = round(left + 1.0 + g + h + more + 2 * spare + wide, 2)
    a = s.add("box", n[1], "set", (left, 0), (1.0, 1.0, d.between(1.0, 2.4)), locked=True)
    b = s.add("box", n[2], "set", (right, 0), (1.0, 1.0, d.between(1.0, 2.4)), locked=True)
    t = s.add("box", n[0], "props", (round(right - 0.7 - wide / 2, 2), 0), (wide, 0.7, d.between(0.5, 1.4)))
    x = left + 0.5 + g + wide / 2
    yes, back = s.move(t, x + more + spare, 0), s.move(t, x + spare, 0)
    s.constraints = [Constraint("min-clearance", (a, t), g), Constraint("min-clearance", (t, b), h)]
    s.objectives = [
        Objective("distance", (a, t), round(x + more + spare - left, 2)),
        Objective("distance", (b, t), round(right - x - more - spare, 2)),
    ]
    return World(
        s, f"The {n[0]} stands between the {n[1]} and the {n[2]}, {s.objectives[0].value} m from the first. "
           f"Leave {{amount}} on the side of the {n[1]} and {{other}} on the side of the {n[2]}.",
        _in_room(s, a, t), (1, Constraint("min-clearance", (t, b), round(h + more, 2))), {"plain": [yes], "changed": [back]},
        {"plain": [[s.move(t, x - 0.1, 0)], [s.move(t, right, 0)]], "changed": [[yes]]}, [[s.move(t, x + round(spare / 2, 2), 0)]],
        (f"{h} m", f"{round(h + more, 2)} m"),
    )  # fmt: skip


def lighting(d: Dice, s: Draft, n: tuple[str, ...]) -> World:
    """A lamp inside a hanging zone, away from cloth that gets hot."""
    g, more, spare = _steps(d)
    high = round(s.bounds[2] - 0.8, 2)
    who = s.add("figure", n[1], "people", (d.between(-1.0, -0.4), d.between(-1.6, -1.0)), (0.5, 0.3, 1.75), locked=True)
    cloth = s.add("wall", n[2], "set", (round(s.bounds[0] / 2 - 1.4, 2), 0.6), (0.1, 3.0, round(s.bounds[2] - 0.4, 2)), locked=True)
    reach = round(s.bounds[0] / 2 - 1.5, 2)
    zone = s.add("volume", n[3], "world", (0, 0.6), (2 * reach, 3.0, 1.4), round(high - 0.7, 2), locked=True)
    t = s.add("fixture", n[0], "lights", (round(s.at(cloth)[0] - 0.6, 2), 0.6), (0.3, 0.3, 0.4), round(high - 0.4, 2), params=_beam(d, s.at(who)))
    x, z = s.at(cloth)[0] - 0.2 - g - spare, d.between(0.2, 1.0)
    at, to = s.at(who), (round(x, 2), z)
    s.constraints = [Constraint("min-clearance", (cloth, t), g), Constraint("inside-zone", (zone, t))]
    s.objectives = [Objective("distance", (t, who), round(math.hypot(to[0] - at[0], to[1] - at[2]), 2)), Objective("height", (t,), high)]
    yes, away = s.move(t, *to, high), s.move(t, x - more, z, high)
    return World(
        s, f"Hang the {n[0]} at {high} m, {s.objectives[0].value} m from the {n[1]} and inside the {n[3]}. Keep it {{amount}} away from the {n[2]}.",
        _farthest(s, cloth, t, (-reach + 0.15, -0.75), (reach - 0.15, 1.95)), (0, Constraint("min-clearance", (cloth, t), round(g + more, 2))),
        {"plain": [yes], "changed": [away]},
        {"plain": [[s.move(t, x + spare + 0.05, z, high)], [s.move(t, *to, high - 1.6)], [s.move(t, to[0], 3.4, high)]], "changed": [[yes]]},
        [[s.move(t, x - more - 1.4, z, high - 0.3)]],
    )  # fmt: skip


def camera(d: Dice, s: Draft, n: tuple[str, ...]) -> World:
    """Something stands so that a camera sees one of two people from either side, and never both."""
    far, side, half = d.between(1.2, 1.7), d.between(1.0, 1.6), d.between(0.3, 0.45)
    back, near = 4.2, d.between(2.4, 2.9)
    one, two = (s.add("figure", name, "people", (x, -2.0), (0.5, 0.3, 1.75), locked=True) for name, x in ((n[1], -far), (n[2], far)))
    # Where the two lines that cross meet the middle of the room.
    s.add("wall", n[3], "set", (0, round(near - side / (side + far) * (near + 2.0), 2)), (2 * half, 0.1, 2.6), locked=True)
    wall = s.add("wall", n[4], "world", (0, back), (round(s.bounds[0] - 1, 2), 0.2, 3.0), locked=True)
    high = d.between(1.3, 1.7)
    t = s.add("camera", n[0], "cameras", (0, round(near + 0.6, 2)), (0.3, 0.4, 0.3), round(high - 0.15, 2), params=CAMERA)
    g = round(back - 0.1 - near - 0.2 - d.between(0.1, 0.3), 2)
    s.constraints = [Constraint("min-clearance", (wall, t), g), Constraint("sightline", (t, one)), Constraint("camera-inside", (t,))]
    s.objectives = [Objective("height", (t,), high), Objective("distance", (t, one), round(math.hypot(side - far, near + 2.0), 2))]
    yes, mirror = s.move(t, -side, near, high), s.move(t, side, near, high)
    return World(
        s, f"The {n[0]} at {high} m stays {{amount}} in front of the {n[4]}, and must see the {{other}}. "
           f"It stands {s.objectives[1].value} m from the {n[1]}.",
        _in_room(s, wall, t, edge=False), (1, Constraint("sightline", (t, two))), {"plain": [yes], "changed": [mirror]},
        {"plain": [[mirror], [s.move(t, -side, back - 0.4, high)]], "changed": [[yes]]},
        [[s.move(t, -side, near, high + 1)], [s.move(t, side, near, high + 1)]], (n[1], n[2]),
    )  # fmt: skip


def routes(d: Dice, s: Draft, n: tuple[str, ...]) -> World:
    """Three stops in an order, and a way along a wall that stays free."""
    w, g = s.bounds[0], d.between(1.2, 1.9)
    top = -4.0
    wall = s.add("wall", n[3], "set", (0, top), (round(w - 1, 2), 0.2, 2.8), locked=True)
    z = round(top + 0.1 + g + 0.5 + d.between(0.05, 0.3), 2)
    first = s.add("box", n[1], "props", (round(-w / 2 + 1.2, 2), z), (1.0, 1.0, 1.1), locked=True)
    last = s.add("box", n[2], "props", (round(w / 8, 2), z), (1.0, 1.0, 1.1), locked=True)
    t = s.add("box", n[0], "props", (round(-w / 2 + 1.2, 2), 2.4), (1.0, 1.0, 1.1))
    x = round((s.at(first)[0] + s.at(last)[0]) / 2 + d.between(-0.4, 0.4), 2)
    beyond = round(w / 8 + d.between(1.4, 2.0), 2)
    s.constraints = [Constraint("min-clearance", (wall, t), g), Constraint("route-order", (first, t, last))]
    s.objectives = [Objective("distance", (t, last), round(s.at(last)[0] - x, 2))]
    yes, after = s.move(t, x, z), s.move(t, beyond, z)
    return World(
        s, f"People pass {{other}}, in this order. The way along the {n[3]} stays {{amount}} wide. "
           f"The {n[0]} is {s.objectives[0].value} m from the {n[2]}.",
        _in_room(s, wall, t), (1, Constraint("route-order", (first, last, t))), {"plain": [yes], "changed": [after]},
        {"plain": [[after], [s.move(t, x, z - 0.6)]], "changed": [[yes], [s.move(t, beyond, z - 0.6)]]}, [[s.move(t, x, z + 1.8)]],
        (f"{n[1]}, {n[0]} and {n[2]}", f"{n[1]}, {n[2]} and {n[0]}"),
    )  # fmt: skip


def acoustics(d: Dice, s: Draft, n: tuple[str, ...]) -> World:
    """A sound source, somebody who hears it, and two corners of which one has to stay quiet."""
    off, g = d.between(2.6, 3.2), d.between(1.0, 1.6)
    one, two = (s.add("volume", name, "world", (x, -1.5), (2.4, 2.6, 2.6), locked=True) for name, x in ((n[2], -off), (n[3], off)))
    who = s.add("figure", n[1], "people", (0, d.between(1.0, 1.6)), (0.5, 0.3, 1.75), locked=True)
    t = s.add("box", n[0], "props", (0, s.at(who)[2] - 0.8), (0.5, 0.5, 0.7), 0.8, role="sound-emitter")
    x, z = round(off + d.between(-0.3, 0.3), 2), d.between(-1.8, -1.2)
    s.constraints = [Constraint("min-clearance", (t, who), g), Constraint("outside-zone", (one, t))]
    s.objectives = [Objective("distance", (t, who), round(math.hypot(x, z - s.at(who)[2]), 2))]
    yes, mirror = s.move(t, x, z), s.move(t, -x, z)
    return World(
        s, f"The {n[0]} plays {s.objectives[0].value} m from the {n[1]} and never closer than {{amount}}. The {{other}} stays quiet.",
        _in_room(s, who, t), (1, Constraint("outside-zone", (two, t))), {"plain": [yes], "changed": [mirror]},
        {"plain": [[mirror], [s.move(t, 0, s.at(who)[2] - g - 0.2)]], "changed": [[yes]]}, [[s.move(t, 0, z - 0.6)]], (n[2], n[3]),
    )  # fmt: skip


def cues(d: Dice, s: Draft, n: tuple[str, ...]) -> World:
    """One cue has to wait for another one that can't move."""
    second = TICKS_PER_SECOND
    s.add("platform", "Platform", "set", (d.between(-2, 2), 0), (2.4, 1.6, 0.4))
    late, first, wait, more, spare = d.whole(50, 90), d.whole(6, 20), d.whole(3, 8), d.whole(2, 5), d.whole(0, 1)
    to = first + wait + spare
    s.timing = Timing(late * second, {n[1]: first * second, n[0]: (first + 1) * second, n[2]: (first - 3) * second}, frozenset({n[1]}))
    s.constraints = [Constraint("cue-gap", (n[1], n[0]), None, wait * second)]
    s.objectives = [Objective("cue", (n[0],), to * second)]
    yes, later = {n[0]: to * second}, {n[0]: (to + more) * second}
    return World(
        s, f"The cue {n[0]} comes at {to} s, and never sooner than {{amount}} after {n[1]}.", float((late - first) * second),
        (0, Constraint("cue-gap", (n[1], n[0]), None, (wait + more) * second)), {"plain": yes, "changed": later},
        {"plain": [{n[0]: (first + wait) * second - 1}, {n[0]: late * second}, {**yes, n[1]: 0}], "changed": [yes]},
        [{n[0]: (to + more + 6) * second}, {**yes, n[2]: first * second}, {**later, n[2]: first * second}],
    )  # fmt: skip


def accessibility(d: Dice, s: Draft, n: tuple[str, ...]) -> World:
    """A wide way in, and a place to turn a wheelchair that stays free."""
    g, more, spare = d.between(1.4, 1.9), d.between(0.4, 0.8), d.between(0.04, 0.3)
    back = -4.0
    door = s.add("opening", n[1], "set", (0, back), (1.6, 0.2, 2.1), locked=True)
    room = s.add("volume", n[2], "world", (d.between(2.4, 3.0), -1.0), (1.6, 1.6, 2.0), locked=True)
    t = s.add("box", n[0], "props", (d.between(-0.4, 0.4), -3.0), (d.between(1.2, 1.7), 0.7, 0.8))
    x, z = s.at(t)[0], back + 0.1 + g + spare + 0.35
    s.constraints = [Constraint("min-clearance", (door, t), g), Constraint("outside-zone", (room, t))]
    s.objectives = [Objective("distance", (door, t), round(math.hypot(x, z - back), 2))]
    yes, wide = s.move(t, x, z), s.move(t, x, z + more)
    return World(
        s, f"A person in a wheelchair needs {{amount}} between the {n[1]} and the {n[0]}, and the {n[2]} free. "
           f"The {n[0]} is {s.objectives[0].value} m from the {n[1]}.",
        _in_room(s, door, t), (0, Constraint("min-clearance", (door, t), round(g + more, 2))), {"plain": [yes], "changed": [wide]},
        {"plain": [[s.move(t, x, z - spare - 0.05)], [s.move(t, s.at(room)[0], -1.0)]], "changed": [[yes]]}, [[s.move(t, x, z + more + 1.5)]],
    )  # fmt: skip


TOPICS: Mapping[str, Callable[[Dice, Draft, tuple[str, ...]], World]] = {
    "layout": layout, "objects": objects, "lighting": lighting, "camera": camera, "routes": routes, "acoustics": acoustics, "cues": cues,
    "accessibility": accessibility,
}  # fmt: skip


@dataclass(frozen=True, slots=True)
class Lineage:
    """Everything that ties a room to others: how it was made, the scene that it is a revision of, and the assets in it."""

    world: str
    scene: str
    assets: tuple[str, ...]

    def keys(self) -> tuple[str, ...]:
        return (f"world:{self.world}", f"scene:{self.scene}", *(f"asset:{a}" for a in self.assets))


@dataclass(frozen=True, slots=True)
class Room:
    domain: str
    topic: str
    number: int
    scale: str
    lineage: Lineage
    scene: Scene
    #: Rules and brief of each version.
    rules: Mapping[Kind, tuple[tuple[Constraint, ...], str]]
    objectives: tuple[Objective, ...]
    timing: Timing
    options: tuple[Candidate, ...]
    right: Mapping[Kind, str]
    breaks: Mapping[Kind, frozenset[str]] = field(default_factory=dict)

    def sample(self, kind: Kind, family: str, seed: str) -> Sample:
        constraints, brief = self.rules[kind]
        name = f"{seed}:{self.domain}:{self.topic}:{self.number}:{kind}"
        # Names in an id would tell a reader what to answer.
        return Sample(
            f"s{sha256_hex(name)[:14]}", family, f"{self.domain}/{self.topic}/{kind}", f"{GENERATOR}:{self.domain}/{self.topic}", seed,
            Task(self.scene, brief, constraints, self.objectives, self.timing, self.options), world=self.number, variant=KINDS.index(kind),
        )  # fmt: skip


def _amount(c: Constraint) -> str:
    if c.kind == "cue-gap":
        return "enough time" if c.ticks is None else f"{c.ticks // TICKS_PER_SECOND} s"
    return "enough room" if c.metres is None else f"{c.metres} m"


def _fill(s: Draft, name: str, count: int, front: float, shift: float) -> None:
    """Rows of locked things behind the part of the room where something happens, and one thing that a later revision moved."""
    s.add("box", f"{name} 1", "world", (round(shift - 1, 2), round(front + 0.6, 2)), (0.5, 0.5, 0.5), locked=True)
    each = int((s.bounds[0] - 1) / 0.9)
    for i in range(count):
        at = (round(-s.bounds[0] / 2 + 0.9 + 0.9 * (i % each), 2), round(front + 1.6 + 0.9 * (i // each), 2))
        s.add("box", f"{name} {i + 2}", "world", at, (0.5, 0.5, 0.5), locked=True)


def room(domain: str, topic: str, number: int, seed: str) -> Room:
    """One room in four versions. Of every four numbers, the last one is a later revision of the third."""
    need(domain in DOMAINS and topic in TOPICS and number >= 0, "CURRICULUM_UNKNOWN", f"{domain}, {topic}, {number}")
    about, later = DOMAINS[domain], number % 4 == 3
    origin = number - later
    world = f"{seed}:{domain}:{topic}:{origin}"
    d, scale = Dice(world), tuple(SCALES)[origin % 3]
    w, deep = d.between(*about.width), d.between(max(9.0, about.depth[0]), about.depth[1])
    rows = math.ceil(SCALES[scale] / int((w - 1) / 0.9))
    # The builders measure from the middle, and what fills the room stands behind them.
    s = Draft(about.discipline, (w, round(deep + 2 * (1.6 + 0.9 * rows), 2), d.between(*about.height)))
    made = TOPICS[topic](d, s, about.names[topic])
    _fill(s, about.filler, SCALES[scale], deep / 2, 0.8 if later else 0.0)
    # Two topics of one domain share an asset, so their rooms are related.
    shared = f"a{sha256_hex(f'{seed}:{domain}:{list(TOPICS).index(topic) // 2}:{origin}')[:12]}"
    s.objects = [replace(o, asset=shared) if i == 0 else o for i, o in enumerate(s.objects)]
    return _finish(made, Room(
        domain, topic, number, scale, Lineage(world, f"r{sha256_hex(world)[:12]}", (shared,)),
        Scene(f"r{sha256_hex(world)[:12]}", origin % 7 + later, s.discipline, s.bounds, tuple(s.objects)),
        {}, tuple(s.objectives), s.timing, (), {},
    ), Dice(f"{world}:edits"))  # fmt: skip


def _finish(made: World, bare: Room, d: Dice) -> Room:
    s, first = made.draft, made.draft.constraints[0]
    unit = first.kind == "cue-gap"
    much = made.most + (d.whole(0, 4) * TICKS_PER_SECOND if unit else d.between(0.05, 0.5))
    beyond = replace(first, ticks=int(much)) if unit else replace(first, metres=round(math.ceil(much * 100) / 100, 2))
    versions: dict[Kind, tuple[int, Constraint]] = {
        "plain": (0, first), "changed": made.changed, "impossible": (0, beyond), "open": (0, replace(first, metres=None, ticks=None)),
    }  # fmt: skip
    rules: dict[Kind, tuple[tuple[Constraint, ...], str]] = {}
    for kind, (i, rule) in versions.items():
        own = [*s.constraints]
        own[i] = rule
        rules[kind] = tuple(own), made.says.format(amount=_amount(own[0]), other=made.other[kind == "changed" and i > 0])
    edits: list[Edit] = [*made.right.values(), *(e for es in made.breaks.values() for e in es), *made.more]
    if not unit:
        (op, *_) = made.right["plain"]
        assert isinstance(op, Op) and isinstance(op.value, tuple)  # noqa: S101 - for the type checker
        main = op.target
        edits += [_turn(main), [s.move(main, s.bounds[0] / 2 + 1, op.value[2], op.value[1])]]
    found = {c.id: c for c in map(_edit, edits)}
    options = tuple(found[k] for k in sorted(found, key=lambda k: sha256_hex(f"{bare.lineage.world}:{k}")))
    need(not scene_violations(bare.scene), "GENERATOR_BROKEN", f"{bare.domain}/{bare.topic} {bare.number} starts from an invalid scene")
    return replace(
        bare, rules=rules, options=options, right={k: _edit(made.right[k]).id for k in ("plain", "changed")},
        breaks={k: frozenset(_edit(e).id for e in made.breaks[k]) for k in ("plain", "changed")},
    )  # fmt: skip


def _edit(edit: Edit) -> Candidate:
    return make([], edit) if isinstance(edit, Mapping) else make(edit)
