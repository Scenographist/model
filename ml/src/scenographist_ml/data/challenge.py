"""Harder rooms with an answer that is known from how each one is built.

The labels of the main set come from a formula, so a high score there can mean
that a scorer found the formula. Here the builder of a room says which edits are
right, which ones have to fail a rule, and which ones are allowed and still wrong.
No formula takes part. `need` then checks that the hard rules agree with it.

These rooms are for measuring only. No split has them, and nothing may be fitted
or chosen with them.
"""

import functools
import math
from collections.abc import Callable, Mapping, Sequence
from dataclasses import dataclass, field, replace
from typing import Any, Literal

from ..canonical import Json, digest_of, sha256_hex
from ..errors import Refusal, need
from .candidates import Candidate, make
from .generate import CAMERA, Dice, Draft, _beam
from .scene import TICKS_PER_SECOND, Constraint, Op, Scene, scene_violations
from .schema import Objective, Sample, Task, Timing, judge, open_questions, sample_digest
from .splits import near_copy

GENERATOR = "challenge-scenes/1"
SCHEMA = "scenographist-model.scene-cue-challenge/v1"
SEED = "scene-cue-challenge-2026-12-27"
ROOMS = 12
type Answer = Literal["choose", "ask", "decline"]
#: A list of operations, or new cue times.
type Edit = Sequence[Op] | Mapping[str, int]


@dataclass(slots=True)
class Posed:
    draft: Draft
    answer: Answer = "choose"
    #: Any one of them is right.
    right: Sequence[Edit] = field(default_factory=list)
    #: Must fail a hard rule.
    breaks: Sequence[Edit] = field(default_factory=list)
    #: Not right, whatever the rules say about it.
    wrong: Sequence[Edit] = field(default_factory=list)


@dataclass(frozen=True, slots=True)
class Challenge:
    sample: Sample
    answer: Answer
    right: frozenset[str]

    def to_json(self) -> dict[str, Json]:
        s = self.sample
        return {"id": s.id, "kind": s.task_family, "room": s.world, "sampleSha256": sample_digest(s), "answer": self.answer,
                "right": sorted(self.right)}  # fmt: skip


def _solid(o: Draft, i: str, **changes: Any) -> None:
    o.objects = [replace(x, **changes) if x.id == i else x for x in o.objects]


def obstructed_entrance(d: Dice) -> Posed:
    """Two things stand before one door. Moving either one alone leaves it blocked."""
    w, deep, g = d.between(11, 15), d.between(9, 12), d.between(1.4, 2.0)
    s = Draft("architecture", (w, deep, 3.5))
    x, back = d.between(-0.6, 0.6), round(-deep / 2 + 0.12, 2)
    door = s.add("opening", "Entrance", "set", (x, back), (1.8, 0.2, 2.1), locked=True)
    one = s.add("box", "Planter", "props", (round(x - 0.6, 2), round(back + d.between(0.9, 1.2), 2)), (0.8, 0.8, 1.0))
    two = s.add("box", "Totem", "props", (round(x + 0.6, 2), round(back + d.between(0.9, 1.2), 2)), (0.8, 0.8, 1.9))
    bench = s.add("box", "Bench", "props", (round(w / 2 - 1.5, 2), 2.0), (1.6, 0.45, 0.45))
    s.constraints = [Constraint("min-clearance", (door, i), g) for i in (one, two)]
    s.objectives = [Objective("distance", (one, two), 3.0)]
    s.brief = f"Keep {g} m clear before the entrance. The planter and the totem stand 3 m apart."
    z = back + 0.1 + g + 0.4 + 0.2
    a, b = s.move(one, x - 1.5, z), s.move(two, x + 1.5, z)
    return Posed(s, "choose", [[a, b]], [[a], [b], [a, s.move(two, x - 1.3, z)]],
                 [[a, b, s.move(bench, w / 2 - 1.5, 3.0)], [a, s.move(two, x + 1.5, z + 1.6)]])  # fmt: skip


def restricted_route(d: Dice) -> Posed:
    """The middle stop has to go between two others and still leave the way along a wall free."""
    w, g = d.between(13, 17), d.between(1.5, 2.1)
    s = Draft("architecture", (w, 9.0, 3.5))
    wall = s.add("wall", "Long wall", "set", (0, -3.5), (round(w - 1, 2), 0.2, 3.0), locked=True)
    z = round(-3.4 + g + 0.5 + d.between(0.1, 0.5), 2)
    a = s.add("box", "Stop 1", "props", (round(-w / 3, 2), z), (1.0, 1.0, 1.1), locked=True)
    c = s.add("box", "Stop 3", "props", (round(w / 4, 2), z), (1.0, 1.0, 1.1), locked=True)
    b = s.add("box", "Stop 2", "props", (round(w / 4 + 1.8, 2), z), (1.0, 1.0, 1.1))
    far = d.between(3.0, 3.8)
    s.constraints = [Constraint("route-order", (a, b, c)), Constraint("min-clearance", (wall, b), g)]
    s.objectives = [Objective("distance", (a, b), far)]
    s.brief = f"Visitors pass Stop 1, Stop 2 and Stop 3 in that order. The way along the wall stays {g} m wide. Stop 2 is {far} m from Stop 1."
    x = s.at(a)[0]
    return Posed(s, "choose", [[s.move(b, x + far, z)]],
                 [[s.move(b, x + far, z - 0.8)], [s.move(b, x - 1.1, z)], [s.move(b, w / 4 + 1.1, z)]],
                 [[s.move(b, x + far - 1.2, z)], [s.move(b, x + far, z + 2.0)]])  # fmt: skip


def turned_parent(d: Dice) -> Posed:
    """A lamp hangs on a turned rig. Places are in the room, also for a child, so numbers in the rig's own frame are wrong."""
    s = Draft("stage", (16.0, 13.0, 7.0))
    turn, at = d.whole(30, 70) * d.one_of((-1, 1)), (d.between(-3, -2), d.between(1.5, 2.5))
    rig = s.add("lighting_position", "Rig", "lights", at, (4.0, 0.05, 0.05), 5.0, params={"type": "bar", "label": "LX1", "length": 4, "height": 5})
    _solid(s, rig, rotation=(0.0, float(turn), 0.0))
    left = s.add("figure", "Singer", "people", (d.between(0.5, 1.5), d.between(-3, -2)), (0.5, 0.3, 1.75), locked=True)
    right = s.add("figure", "Drummer", "people", (d.between(3.5, 4.5), d.between(-3, -2)), (0.5, 0.3, 1.75), locked=True)
    lamp = s.add("fixture", "Spot", "lights", at, (0.3, 0.3, 0.4), 4.7, params=_beam(d, s.at(left)))
    _solid(s, lamp, parent=rig)
    x, z = d.between(1.5, 3.0), d.between(0.0, 1.2)
    s.objectives = [Objective("distance", (lamp, i), round(math.hypot(x - s.at(i)[0], z - s.at(i)[2]), 2)) for i in (left, right)]
    s.brief = f"Hang the spot {s.objectives[0].value} m before the singer and {s.objectives[1].value} m before the drummer. The rig stays."
    c, n = math.cos(math.radians(turn)), math.sin(math.radians(turn))
    dx, dz = x - at[0], z - at[1]
    inside = (c * dx - n * dz, n * dx + c * dz)
    twice = (at[0] + c * dx + n * dz, at[1] - n * dx + c * dz)
    return Posed(s, "choose", [[s.move(lamp, x, z)]], [], [[s.move(lamp, *inside)], [s.move(lamp, *twice)], [s.move(lamp, dx, dz)]])


def a_centimetre(d: Dice) -> Posed:
    """The brief wants two things close, and a rule sets how close. One centimetre decides."""
    s = Draft("interior", (d.between(9, 13), 8.0, 3.5))
    g = d.between(0.9, 1.6)
    a = s.add("box", "Kiln", "set", (d.between(-3, -2), 0), (1.2, 1.0, 1.4), locked=True)
    b = s.add("box", "Workbench", "set", (d.between(2.4, 3.0), 0), (1.6, 0.8, 0.9))
    s.constraints = [Constraint("min-clearance", (a, b), g)]
    s.objectives = [Objective("distance", (a, b), 1.4)]
    s.brief = f"The workbench goes as near to the kiln as the rule of {g} m allows."
    x = s.at(a)[0] + 0.6 + g + 0.8
    # A bench beside the kiln, turned or not: the product measures without the turn.
    return Posed(s, "choose", [[s.move(b, x + 0.01, 0)]],
                 [[s.move(b, x - 0.01, 0)], [s.move(b, x - 0.01, 0), Op("rotate", b, (0.0, 90.0, 0.0))], [s.move(b, x - 0.3, 0)]],
                 [[s.move(b, x + 0.4, 0)], [s.move(b, x + 0.11, 0)]])  # fmt: skip


def lights_at_odds(d: Dice) -> Posed:
    """One lamp is wanted close to two things that stand far apart. Every place gives something up."""
    s = Draft("stage", (18.0, 12.0, 8.0))
    x, high, near = d.between(3.2, 4.2), d.between(4.0, 5.5), d.between(1.5, 2.2)
    a = s.add("figure", "Actor", "people", (-x, 0), (0.5, 0.3, 1.75), locked=True)
    b = s.add("box", "Throne", "set", (x, 0), (1.0, 1.0, 2.0), locked=True)
    lamp = s.add("fixture", "Key light", "lights", (0, 4.5), (0.3, 0.3, 0.4), 2.0, params=_beam(d, s.at(a)))
    s.objectives = [Objective("distance", (lamp, a), near), Objective("distance", (lamp, b), near), Objective("height", (lamp,), high)]
    s.brief = f"One key light at {high} m, {near} m from the actor and {near} m from the throne."
    return Posed(s, "choose", [[s.move(lamp, -x + near, 0, high)], [s.move(lamp, x - near, 0, high)], [s.move(lamp, 0, 0, high)]], [],
                 [[s.move(lamp, -x - near - 0.8, 0, high)], [s.move(lamp, 0, 3.0, high)], [s.move(lamp, 0, 0, high - 1.5)]])  # fmt: skip


def no_measure(d: Dice) -> Posed:
    """One of two rules has no number. Every edit that keeps the known one still touches the open one."""
    s = Draft("architecture", (d.between(11, 15), 10.0, 3.5))
    g = d.between(1.2, 1.8)
    door = s.add("opening", "Fire exit", "set", (0, -4.88), (1.6, 0.2, 2.1), locked=True)
    case = s.add("box", "Display case", "set", (d.between(-0.4, 0.4), -3.9), (1.2, 0.8, 1.3))
    desk = s.add("box", "Desk", "props", (0, d.between(1.0, 1.6)), (1.6, 0.8, 1.1), locked=True)
    s.constraints = [Constraint("min-clearance", (case, desk), g), Constraint("min-clearance", (door, case), None)]
    s.objectives = [Objective("distance", (case, desk), round(g + 1.4, 2))]
    s.brief = f"Leave enough room before the fire exit for a wheelchair, and {g} m between the case and the desk."
    z = s.at(desk)[2]
    return Posed(
        s, "ask", [], [[s.move(case, 0, z - g - 0.5)]], [[s.move(case, 0, z - g - 1.4)], [s.move(case, 0, z - g - 1.9)], [s.move(case, 3, z)]]
    )


def cues_in_a_chain(d: Dice) -> Posed:
    """The light can't come later without the music, which has to follow it."""
    second = TICKS_PER_SECOND
    s = Draft("stage", (d.between(10, 14), 9.0, 6.0))
    s.add("box", "Wagon", "set", (d.between(-2, 2), 0), (2.4, 1.6, 0.4))
    change, first, then = d.whole(5, 12), d.whole(3, 6), d.whole(4, 7)
    light, wish = change + first, change + first + d.whole(3, 6)
    s.timing = Timing(
        d.whole(50, 70) * second,
        {"scene-change": change * second, "light": light * second, "music": (light + then) * second, "house": 2 * second},
        frozenset({"scene-change"}),
    )  # fmt: skip
    s.constraints = [
        Constraint("cue-gap", ("scene-change", "light"), None, first * second),
        Constraint("cue-gap", ("light", "music"), None, then * second),
    ]
    s.objectives = [Objective("cue", ("light",), wish * second), Objective("cue", ("music",), (wish + then) * second)]
    s.brief = f"The light comes at {wish} s and the music {then} s after it. The light needs {first} s after the scene change."
    both = {"light": wish * second, "music": (wish + then) * second}
    return Posed(
        s, "choose", [both],
        [{"light": wish * second}, {**both, "music": both["music"] - 1}, {**both, "scene-change": 0}, {"light": (light - 1) * second}],
        [{**both, "music": both["music"] + 4 * second}, {**both, "house": 6 * second}, {"music": both["music"]}],
    )  # fmt: skip


def two_rules_no_room(d: Dice) -> Posed:
    """Each rule can be met alone. The room is too narrow for both."""
    m = d.between(3.2, 4.2)
    w = round(2 * m + 1.0 + 0.6 - d.between(0.3, 1.0), 2)
    s = Draft("interior", (w, 9.0, 3.5))
    left, right = (s.add("wall", n, "world", (round(x, 2), 0), (0.2, 8.8, 3.0), locked=True)
                   for n, x in (("West wall", -w / 2 + 0.15), ("East wall", w / 2 - 0.15)))  # fmt: skip
    speaker = s.add("box", "Subwoofer", "props", (round(-w / 4, 2), d.between(-1, 1)), (1.0, 0.8, 0.8), role="sound-emitter")
    s.constraints = [Constraint("min-clearance", (i, speaker), m) for i in (left, right)]
    s.objectives = [Objective("distance", (speaker, right), round(m + 0.6, 2))]
    s.brief = f"The subwoofer stands {m} m or more from the west wall and from the east wall."
    z = s.at(speaker)[2]
    return Posed(s, "decline", [], [[s.move(speaker, x, z)] for x in (0.0, -w / 2 + 0.25 + m + 0.5, w / 2 - 0.25 - m - 0.5, w / 2 + 2)]
                 + [[s.move(speaker, 0, 2.5)], [Op("rotate", speaker, (0.0, 90.0, 0.0))]])  # fmt: skip


def left_or_right(d: Dice) -> Posed:
    """Two places that mirror each other. Nothing in the brief prefers one."""
    s = Draft("film", (d.between(10, 14), 10.0, 5.0))
    z = d.between(-2.5, -1.5)
    actor = s.add("figure", "Actor", "people", (0, z), (0.5, 0.3, 1.75), locked=True)
    s.add("wall", "Flag", "set", (0, round(z + 1.6, 2)), (d.between(1.0, 1.3), 0.1, 2.6), locked=True)
    camera = s.add("camera", "Camera A", "cameras", (0, round(z + 5.0, 2)), (0.3, 0.4, 0.3), 1.3, params=CAMERA)
    x, forward = d.between(2.0, 2.6), d.between(2.0, 2.6)
    s.constraints = [Constraint("sightline", (camera, actor)), Constraint("camera-inside", (camera,))]
    s.objectives = [Objective("distance", (camera, actor), round(math.hypot(x, forward), 2))]
    s.brief = f"Camera A sees the actor from {s.objectives[0].value} m, past the flag, from either side."
    return Posed(s, "choose", [[s.move(camera, x, z + forward)], [s.move(camera, -x, z + forward)]],
                 [[s.move(camera, 0, z + s.objectives[0].value)], [s.move(camera, 0.1, z + 3.0)]],
                 [[s.move(camera, x + 1.0, z + forward + 0.8)], [s.move(camera, -x - 1.0, z + forward + 0.8)]])  # fmt: skip


def two_in_the_way(d: Dice) -> Posed:
    """Two things hide the actor. The one that can move is not enough, so the camera has to."""
    s = Draft("film", (d.between(11, 14), 11.0, 5.0))
    actor = s.add("figure", "Actor", "people", (0, -3.0), (0.5, 0.3, 1.75), locked=True)
    s.add("column", "Column", "set", (0, d.between(-1.6, -1.2)), (0.5, 0.5, 4.0), locked=True)
    cart = s.add("box", "Prop cart", "props", (d.between(-0.1, 0.1), 0.6), (1.2, 0.6, 1.9))
    camera = s.add("camera", "Camera B", "cameras", (0, 3.0), (0.3, 0.4, 0.3), 1.3, params=CAMERA)
    side, wish = d.one_of((-1, 1)), d.between(4.6, 5.4)
    turn = math.radians(d.whole(34, 42)) * side
    s.constraints = [Constraint("sightline", (camera, actor)), Constraint("camera-inside", (camera,))]
    s.objectives = [Objective("distance", (camera, actor), wish)]
    s.brief = f"Camera B sees the whole actor from {wish} m."
    to = s.move(camera, wish * math.sin(turn), -3.0 + wish * math.cos(turn))
    back = s.move(camera, (wish + 1.3) * math.sin(turn), -3.0 + (wish + 1.3) * math.cos(turn))
    return Posed(s, "choose", [[to]], [[s.move(cart, 3.5 * side, 0.6)], [s.move(camera, 0, -3.0 + wish)], [s.move(camera, 0.1 * side, 1.9)]],
                 [[to, s.move(cart, -3.5 * side, 0.6)], [back]])  # fmt: skip


KINDS: Mapping[str, Callable[[Dice], Posed]] = {
    "obstructed-entrance": obstructed_entrance, "restricted-route": restricted_route, "turned-parent": turned_parent, "a-centimetre": a_centimetre,
    "lights-at-odds": lights_at_odds, "no-measure": no_measure, "cues-in-a-chain": cues_in_a_chain, "two-rules-no-room": two_rules_no_room,
    "left-or-right": left_or_right, "two-in-the-way": two_in_the_way,
}  # fmt: skip


def _edit(edit: Edit) -> Candidate:
    return make([], edit) if isinstance(edit, Mapping) else make(edit)


def _room(kind: str, number: int) -> Challenge:
    own = f"{SEED}:{kind}:{number}"
    p = KINDS[kind](Dice(own))
    s, family = p.draft, f"c{sha256_hex(own)[:12]}"
    right, breaks, wrong = ([_edit(e) for e in edits] for edits in (p.right, p.breaks, p.wrong))
    found = {c.id: c for c in (*right, *breaks, *wrong)}
    need(len(found) == len(right) + len(breaks) + len(wrong), "CHALLENGE_BROKEN", f"{kind} {number} offers one edit twice")
    scene = Scene(family, number % 5, s.discipline, s.bounds, tuple(s.objects))
    options = tuple(found[k] for k in sorted(found, key=lambda k: sha256_hex(f"{own}:{k}")))
    task = Task(scene, s.brief, tuple(s.constraints), tuple(s.objectives), s.timing, options)
    # What the builder says and what the hard rules say are two sources. They have to agree.
    ok = not scene_violations(scene) and bool(right) is (p.answer == "choose")
    ok = ok and all(judge(task, c).feasible and not open_questions(task, c) for c in right) and not any(judge(task, c).feasible for c in breaks)
    if p.answer == "ask":
        ok = ok and all(open_questions(task, c) for c in options) and any(judge(task, c).feasible for c in wrong)
    if not ok:
        raise Refusal("CHALLENGE_BROKEN", f"{kind} {number} is not what its builder says")
    sample = Sample(f"{family}.v0", family, kind, f"{GENERATOR}:{kind}", SEED, task, world=number, variant=0)
    return Challenge(sample, p.answer, frozenset(c.id for c in right))


@functools.cache
def challenges() -> tuple[Challenge, ...]:
    return tuple(_room(kind, n) for kind in KINDS for n in range(ROOMS))


def manifest() -> dict[str, Json]:
    body: dict[str, Json] = {
        "schema": SCHEMA, "generator": GENERATOR, "seed": SEED, "use": "evaluation-only", "synthetic": True, "professional": False,
        "entries": [c.to_json() for c in challenges()],
    }  # fmt: skip
    return {**body, "sha256": digest_of(body)}


def copies(samples: Sequence[Sample]) -> list[tuple[str, str]]:
    """Rooms here that nearly copy one of the given samples. A ranker might have learned from those."""
    layouts = {s.family: s for s in samples}.values()
    return [(c.sample.id, s.id) for c in challenges() for s in layouts if near_copy(c.sample, s)]
