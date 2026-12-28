"""Six rooms, one for each field of work. Everything in them is invented. No room of a client, venue or game is copied.

Each has a thing to place, something that needs a distance to it, two things it may belong to, a line of sight that it
stands in, two cues that depend on each other, and a rule of its own field.
"""

import math
from collections.abc import Callable, Mapping
from dataclasses import dataclass, replace

from ..data.generate import CAMERA, Dice, Draft
from ..data.scene import TICKS_PER_SECOND, Constraint, SceneObject
from ..data.schema import Objective, Timing

#: The strip in front of the back wall, in metres, where stored things stand. No edit goes there.
STORE = 1.6


@dataclass(slots=True)
class Room:
    draft: Draft
    #: What the edit moves, and what it has to keep away from.
    target: str
    neighbour: str
    #: The wish names the first. A twin names the second.
    near: str
    other: str
    viewer: str
    subject: str
    #: The first cue starts by itself, the second waits for it.
    first: str
    second: str


def _by(s: Draft, i: str) -> SceneObject:
    return next(o for o in s.objects if o.id == i)


def _finish(d: Dice, s: Draft, ids: tuple[str, str, str, str, str, str], cues: tuple[str, str], words: tuple[str, str]) -> Room:
    """The rules and wishes that all six share. A room adds its own before."""
    target, neighbour, near, other, viewer, subject = ids
    names = {o.id: o.name for o in s.objects}
    gap = d.between(1.1, 1.8)
    # Both wishes are met at one place, right in the line of sight. So the best allowed place is beside it, as long as
    # somebody looks from there and the thing hides what is behind it.
    a, b, (x, _, z) = _by(s, target), _by(s, neighbour), s.at(target)
    beside = max(0.0, abs(x - b.position[0]) - (a.size[0] + b.size[0]) / 2)
    while math.hypot(beside, max(0.0, abs(z - b.position[2]) - (a.size[1] + b.size[1]) / 2)) < gap + 0.05:
        z = round(z + 0.05, 2)
    wish, depth = (round(math.hypot(x - s.at(i)[0], z - s.at(i)[2]), 2) for i in (near, subject))
    # Without it the same two distances fit a second place, on the other side of the line between the two things.
    floor = s.add("volume", "Marked floor", "world", (s.at(target)[0], 1.0), (5.6, 5.4, 3.0))
    start, wait, late = d.whole(6, 14), d.whole(3, 7), d.whole(0, 2)
    s.timing = Timing(d.whole(50, 80) * TICKS_PER_SECOND, {cues[0]: start * TICKS_PER_SECOND, cues[1]: (start + 1) * TICKS_PER_SECOND})
    s.constraints = [
        Constraint("min-clearance", (neighbour, target), gap), Constraint("sightline", (viewer, subject)),
        Constraint("cue-gap", cues, None, wait * TICKS_PER_SECOND), Constraint("inside-zone", (floor, target)), *s.constraints,
    ]  # fmt: skip
    due = start + wait + late
    s.objectives = [
        Objective("distance", (target, near), wish), Objective("distance", (target, subject), depth),
        Objective("cue", (cues[1],), due * TICKS_PER_SECOND),
    ]  # fmt: skip
    s.brief = (
        f"{names[target]} belongs {wish} m from {names[near]} and {depth} m from {names[subject]}, never within {gap} m of "
        f"{names[neighbour]}. {names[viewer]} has to see {names[subject]}. "
        f"All of it stays on the marked floor. {words[0]} {due} s, at least {wait} s after {words[1]}."
    )
    keep = {target}
    s.objects = [o if o.id in keep else replace(o, locked=True) for o in s.objects]
    return Room(s, target, neighbour, near, other, viewer, subject, *cues)


def stage(d: Dice) -> Room:
    s = Draft("stage", (d.between(13, 18), d.between(11, 14), d.between(6, 9)))
    x, z = d.between(-0.6, 0.6), d.between(-0.6, 0.2)
    singer = s.add("figure", "The singer", "people", (x, d.between(-2.6, -2.1)), (0.5, 0.3, 1.75), 0.4)
    seat = s.add("figure", "Row 1, seat 12", "people", (x, d.between(4.2, 5.0)), (0.5, 0.3, 1.3))
    pillar = s.add("column", "the proscenium column", "set", (round(x - d.between(1.3, 1.6), 2), z), (0.5, 0.5, 5.0))
    stack = s.add("box", "The loudspeaker stack", "props", (x, z), (d.between(0.7, 1.0), 0.7, 2.2), role="sound-emitter")
    riser = s.add("platform", "the drum riser", "set", (round(x + d.between(2.2, 2.9), 2), d.between(-1.6, -0.8)), (2.0, 2.0, 0.4))
    desk = s.add("box", "the monitor desk", "set", (round(x - d.between(3.2, 3.9), 2), d.between(1.6, 2.4)), (1.4, 0.8, 1.0))
    lane = s.add("volume", "Fire lane", "world", (round(s.bounds[0] / 2 - 0.71, 2), 0), (1.4, s.bounds[1], 2.2))
    s.constraints = [Constraint("outside-zone", (lane, stack))]
    return _finish(d, s, (stack, pillar, riser, desk, seat, singer), ("music", "followspot"), ("The followspot opens at", "the music"))


def architecture(d: Dice) -> Room:
    s = Draft("architecture", (d.between(12, 17), d.between(11, 14), d.between(3, 4.5)))
    x, z = d.between(-0.8, 0.8), d.between(-0.4, 0.4)
    sign = s.add("box", "the lift sign", "props", (x, d.between(-3.0, -2.5)), (0.8, 0.1, 0.5), 1.2)
    guest = s.add("figure", "Whoever comes in", "people", (x, d.between(4.0, 4.7)), (0.5, 0.3, 1.7))
    door = s.add("opening", "the fire door", "set", (round(x + d.between(1.5, 1.9), 2), z), (0.2, 1.2, 2.1))
    counter = s.add("box", "The reception counter", "props", (x, z), (d.between(1.2, 1.7), 0.7, 1.9))
    core = s.add("box", "the stair core", "set", (round(x - d.between(2.8, 3.4), 2), d.between(-1.4, -0.6)), (1.8, 2.4, 3.0))
    bench = s.add("box", "the waiting bench", "set", (round(x + d.between(3.0, 3.6), 2), d.between(1.8, 2.6)), (1.8, 0.5, 0.45))
    s.constraints = [Constraint("route-order", (core, counter, bench))]
    return _finish(d, s, (counter, door, core, bench, guest, sign), ("doors-open", "lobby-light"), ("The lobby light comes on at", "the doors open"))


def film(d: Dice) -> Room:
    s = Draft("film", (d.between(12, 16), d.between(11, 14), d.between(5, 7)))
    x, z = d.between(-0.4, 0.4), d.between(-0.5, 0.2)
    actor = s.add("figure", "the actor", "people", (x, d.between(-2.4, -2.0)), (0.5, 0.3, 1.75))
    camera = s.add("camera", "Camera A", "cameras", (round(x + d.between(-0.2, 0.2), 2), d.between(3.6, 4.3)), (0.3, 0.4, 0.3), 1.3, params=CAMERA)
    wing = s.add("wall", "the LED side wall", "set", (round(x - d.between(1.2, 1.5), 2), z), (0.2, 2.6, 3.0))
    cart = s.add("box", "The video cart", "props", (x, z), (d.between(0.7, 0.9), 0.7, 1.8))
    dolly = s.add("platform", "the dolly track", "set", (round(x + d.between(2.4, 3.0), 2), d.between(0.4, 1.4)), (0.7, 3.0, 0.15))
    desk = s.add("box", "the DIT desk", "set", (round(x - d.between(3.4, 4.0), 2), d.between(2.4, 3.0)), (1.5, 0.8, 0.9))
    s.constraints = [Constraint("camera-inside", (camera,))]
    return _finish(d, s, (cart, wing, dolly, desk, camera, actor), ("plate-start", "key-light"), ("The key light fades up at", "the plate starts"))


def museum(d: Dice) -> Room:
    s = Draft("architecture", (d.between(11, 15), d.between(11, 13), d.between(3.5, 5)))
    x, z = d.between(-0.5, 0.5), d.between(-0.6, 0.2)
    painting = s.add("box", "the painting", "props", (x, d.between(-2.9, -2.5)), (1.4, 0.1, 1.0), 1.0)
    visitor = s.add("figure", "A visitor in a wheelchair", "people", (x, d.between(3.4, 4.2)), (0.7, 1.1, 1.3))
    first = s.add("box", "the loan vitrine", "set", (round(x + d.between(1.4, 1.7), 2), z), (0.9, 0.9, 1.9))
    case = s.add("box", "The new vitrine", "props", (x, z), (d.between(0.8, 1.2), 0.8, 1.9))
    bench = s.add("box", "the bench", "set", (round(x - d.between(2.4, 3.0), 2), d.between(-0.8, 0.4)), (1.6, 0.45, 0.45))
    panel = s.add("wall", "the text panel", "set", (round(x + d.between(3.4, 4.0), 2), d.between(2.0, 2.8)), (0.1, 1.6, 2.1))
    s.constraints = [Constraint("min-clearance", (bench, case), 0.9)]
    return _finish(
        d, s, (case, first, bench, panel, visitor, painting), ("audio-guide", "case-light"), ("The case light comes up at", "the audio guide")
    )


def immersive(d: Dice) -> Room:
    s = Draft("interior", (d.between(12, 15), d.between(11, 13), d.between(4, 6)))
    x, z = d.between(-0.5, 0.5), d.between(-0.4, 0.4)
    screen = s.add("box", "the hanging screen", "props", (x, d.between(-2.9, -2.4)), (3.0, 0.1, 1.6), 0.9)
    visitor = s.add("figure", "The visitor", "people", (x, d.between(3.6, 4.4)), (0.5, 0.3, 1.7))
    rail = s.add("box", "the floor projector", "set", (round(x - d.between(1.2, 1.5), 2), z), (0.6, 0.6, 0.5))
    plinth = s.add("box", "The scent plinth", "props", (x, z), (d.between(0.5, 0.9), 0.6, 1.9))
    speaker = s.add("box", "the subwoofer", "set", (round(x + d.between(2.2, 2.8), 2), d.between(-0.6, 0.6)), (0.7, 0.7, 0.7), role="sound-emitter")
    absorber = s.add("wall", "the absorber", "set", (round(x - d.between(3.0, 3.6), 2), d.between(1.8, 2.6)), (0.2, 1.8, 1.8))
    quiet = s.add("volume", "Quiet zone", "world", (round(s.bounds[0] / 2 - 1.2, 2), d.between(1.0, 2.0)), (2.0, 3.0, 2.6))
    s.constraints = [Constraint("outside-zone", (quiet, plinth))]
    return _finish(d, s, (plinth, rail, speaker, absorber, visitor, screen), ("sound-1", "haze"), ("The haze starts at", "the first sound"))


def game(d: Dice) -> Room:
    s = Draft("game", (d.between(14, 20), d.between(12, 15), d.between(5, 8)))
    x, z = d.between(-0.6, 0.6), d.between(-0.6, 0.3)
    beacon = s.add("box", "the beacon", "props", (x, d.between(-3.0, -2.6)), (0.6, 0.6, 2.4))
    player = s.add("figure", "The player at the start", "people", (x, d.between(4.4, 5.2)), (0.5, 0.3, 1.75))
    gate = s.add("wall", "the gate", "set", (round(x + d.between(1.3, 1.6), 2), z), (0.3, 1.6, 2.8))
    crate = s.add("box", "The cover crate", "props", (x, z), (d.between(1.0, 1.4), 1.0, 2.0))
    flag = s.add("box", "the flag stand", "set", (round(x - d.between(2.6, 3.2), 2), d.between(-0.8, 0.4)), (0.6, 0.6, 1.5))
    ramp = s.add("ramp", "the ramp", "set", (round(x + d.between(3.6, 4.4), 2), d.between(2.2, 3.0)), (1.5, 1.2, 0.6))
    # A second player who must not see the first. A wall that nobody moves does that.
    enemy = s.add("figure", "Start red", "people", (round(-s.bounds[0] / 2 + 0.8, 2), 4.0), (0.5, 0.3, 1.75))
    s.add("wall", "Screen wall", "set", (round(-s.bounds[0] / 2 + 1.9, 2), 4.2), (0.2, 2.0, 2.6))
    s.constraints = [Constraint("hidden", (enemy, player))]
    return _finish(d, s, (crate, gate, flag, ramp, player, beacon), ("gate-opens", "alarm"), ("The alarm starts at", "the gate opens"))


DOMAINS: Mapping[str, Callable[[Dice], Room]] = {
    "stage-concert": stage, "architecture": architecture, "film-virtual-production": film, "exhibition-museum": museum,
    "immersive": immersive, "games": game,
}  # fmt: skip
#: How many stored things a room gets. They change no answer and make the scene larger.
SCALES: Mapping[str, int] = {"small": 0, "medium": 24, "large": 64}


def store(room: Room, count: int) -> None:
    """Boxes in rows along the back wall, stacked where the wall is full."""
    s = room.draft
    w, d, h = s.bounds
    across = int((w - 1.0) / 0.5)
    for n in range(count):
        column, up = n % across, n // across
        lift = round(0.45 * up, 2)
        if lift + 0.4 > h:
            break
        s.add("box", f"Case {n + 1}", "world", (round(-w / 2 + 0.75 + 0.5 * column, 2), round(-d / 2 + 0.3, 2)), (0.4, 0.4, 0.4), lift, locked=True)
