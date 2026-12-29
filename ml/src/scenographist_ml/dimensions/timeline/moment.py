"""What one moment of a show looks and sounds like: objects, light, sound, media, and what a visitor can see from where they stand."""

import math
from collections.abc import Mapping, Sequence
from dataclasses import dataclass
from fractions import Fraction

from ...errors import Refusal, need
from ..projection.route import Branch
from .clock import TICKS, Grid
from .show import Fire, Show
from .walk import Walk

type P3 = tuple[float, float, float]


@dataclass(frozen=True, slots=True)
class Thing:
    """An object as the scene has it, before any cue. Only turns about the vertical, because a cue has no other."""

    id: str
    position: P3
    #: Degrees, left is positive.
    turn: float = 0.0
    visible: bool = True
    #: What it belongs to. It goes along when that moves.
    holder: str = ""


@dataclass(frozen=True, slots=True)
class Pose:
    position: P3
    turn: float
    visible: bool
    #: From 0 to 1, or nothing where no cue has a say.
    level: float | None


def _round(p: P3, about: P3, degrees: float) -> P3:
    x, z, s, c = p[0] - about[0], p[2] - about[2], math.sin(math.radians(degrees)), math.cos(math.radians(degrees))
    return about[0] + x * c + z * s, p[1], about[2] - x * s + z * c


def pose(show: Show, things: Mapping[str, Thing], id: str) -> Pose:
    """As `cueState` of the product: moved and turned with everything that holds it, seen only if all of them are."""
    need(id in things, "OBJECT_UNKNOWN", id)
    t = things[id]
    at, turn, seen, level, holder, way = t.position, t.turn, t.visible, None, id, list[str]()
    now = {(k.target, k.param): float(show.value(k.id)) for k in show.line.tracks.values() if k.kind in {"object", "light", "camera"}}
    while holder:
        need(holder in things and holder not in way, "OBJECT_UNKNOWN", f"what holds {id}")
        way.append(holder)
        by = now.get((holder, "turn"), 0.0)
        if by:
            at, turn = _round(at, things[holder].position, by), turn + by
        at = (at[0] + now.get((holder, "move-x"), 0.0), at[1] + now.get((holder, "move-y"), 0.0), at[2] + now.get((holder, "move-z"), 0.0))
        if (holder, "visible") in now:
            shown = now[holder, "visible"] >= 0.5
            seen = shown if holder == id else seen and shown
        if (holder, "intensity") in now:
            level = min(1.0, max(0.0, now[holder, "intensity"])) * (1.0 if level is None else level)
        holder = things[holder].holder
    return Pose(at, turn, seen, level)


@dataclass(frozen=True, slots=True)
class Clip:
    """A recording that a cue starts. The product's score has a level for it, but not where it is."""

    id: str
    cue: str
    seconds: Fraction
    #: Its own frames or samples, which need not be those of the show.
    grid: Grid
    again: bool = False


@dataclass(frozen=True, slots=True)
class Playing:
    #: waiting, playing or over.
    status: str
    index: int | None = None
    #: How often it has started over.
    turns: int = 0
    by: Fire | None = None


def clip(show: Show, c: Clip) -> Playing:
    """Where a recording is. It stands still while the show does, and goes back with it."""
    need(c.seconds > 0, "CLIP_REFUSED", "a length")
    fire = show.last(c.cue)
    if fire is None:
        return Playing("waiting")
    since = Fraction(show.tick - fire.tick, TICKS)
    if since >= c.seconds and not c.again:
        return Playing("over", by=fire)
    turns = since // c.seconds
    return Playing("playing", c.grid.locate(c.grid.origin + since - turns * c.seconds).index, turns, fire)


def envelope(show: Show, track: str, grid: Grid, first: int, count: int) -> list[Fraction]:
    """The values of a track at the start of each sample or frame, up to now. What comes later is not known yet."""
    need(0 < count <= 1_000_000, "TOO_MANY", "at most a million")
    ticks = [grid.start(i) * TICKS for i in range(first, first + count)]
    need(all(t.denominator == 1 for t in ticks), "NOT_WHOLE", "a rate that doesn't fall on ticks")
    return [show.value(track, int(t)) for t in ticks]


@dataclass(frozen=True, slots=True)
class Wall:
    """Upright, from one point of the floor to another, and as high as it says."""

    id: str
    a: tuple[float, float]
    b: tuple[float, float]
    height: float


def sees(eye: P3, to: P3, walls: Sequence[Wall], error: float) -> tuple[str, str]:
    """`clear`, `hidden` with the wall that is in the way, or `unresolved` with one that a straight line passes too closely."""
    close = ""
    for w in walls:
        dx, dz, wx, wz = to[0] - eye[0], to[2] - eye[2], w.b[0] - w.a[0], w.b[1] - w.a[1]
        long, cross = math.hypot(wx, wz), dx * wz - dz * wx
        need(long > error, "WALL_REFUSED", w.id)
        # How far each end of the sight line is from the plane of the wall. Both on one side: it is not in the way.
        start, end = (((p[0] - w.a[0]) * wz - (p[2] - w.a[1]) * wx) / long for p in (eye, to))
        if min(start, end) > error or max(start, end) < -error:
            continue
        if min(abs(start), abs(end)) <= error or abs(cross) < 1e-12:
            along = [((p[0] - w.a[0]) * wx + (p[2] - w.a[1]) * wz) / long for p in (eye, to)]
            if max(along) >= -error and min(along) <= long + error:
                close = close or w.id
            continue
        f = start / (start - end)
        across, up = ((eye[0] + f * dx - w.a[0]) * wx + (eye[2] + f * dz - w.a[1]) * wz) / long, eye[1] + f * (to[1] - eye[1])
        # The nearer the line runs along the wall, the farther a small error moves the crossing.
        off = error * math.dist(eye, to) / abs(start - end)
        if off < across < long - off and off < up < w.height - off:
            return "hidden", w.id
        if -off <= across <= long + off and -off <= up <= w.height + off:
            close = close or w.id
    return ("unresolved", close) if close else ("clear", "")


@dataclass(frozen=True, slots=True)
class Sight:
    #: off, clear, hidden or unresolved.
    status: str
    why: str
    eye: P3
    metres: float


@dataclass(frozen=True, slots=True)
class Visitor:
    walk: Walk
    branch: Branch
    #: Metres from the floor to the eyes. Nobody takes a height for granted.
    eyes: float

    def eye(self, time: Fraction) -> P3:
        need(self.walk.branch == self.branch.id, "WRONG_FRAME", "a walk on another branch")
        x, y, z = self.branch.at(float(self.walk.station(time)))[0]
        return x, y + self.eyes, z


def sight(show: Show, things: Mapping[str, Thing], id: str, visitor: Visitor, walls: Sequence[Wall], *, error: float) -> Sight:
    """Whether a visitor could see the middle of an object now. It says nothing about light, angle or whether they look."""
    now, eye = pose(show, things, id), visitor.eye(Fraction(show.wall, TICKS))
    status, why = sees(eye, now.position, walls, error) if now.visible else ("off", "")
    return Sight(status, why, eye, math.dist(eye, now.position))


def when(show: Show, cue: str) -> Fire:
    """When a cue fired. For one that still waits for a visitor or for Go there is no time, and none is made up."""
    fire = show.last(cue)
    if fire is None:
        raise Refusal("NOT_FIRED", f"{cue} hasn't fired, and when it does is up to {_waits(show, cue)}")
    return fire


def _waits(show: Show, cue: str) -> str:
    c = show.line.cues[cue]
    return {"time": "the show", "manual": "whoever says Go", "zone-entry": "a visitor"}.get(c.trigger) or _waits(show, c.of)
