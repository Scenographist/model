"""One show, moved through its time by what happens to it. The rules are those of the product's `shared/playback/engine.ts`.

New here: playing backwards, cancelling, a cue after another cue, and a limit on entries. Going back to a tick, in whichever
way, gives the state of that tick from what had fired before it. Nothing that was jumped over is fired late.
"""

import heapq
from bisect import bisect_left, bisect_right, insort
from collections import Counter
from dataclasses import dataclass
from fractions import Fraction
from typing import Literal, NamedTuple, Self

from ...errors import Refusal, need
from .score import Change, Cue, Timeline

type Kind = Literal["play", "pause", "reverse", "seek", "go", "presence", "visitor", "cancel"]
MOST_FIRED = 200_000


class Fire(NamedTuple):
    tick: int
    cue: str
    #: Names this one firing. It stays the same when an event that was late is put in its place.
    occurrence: str
    passed: int
    #: The time on the wall. For one that a seek went past, the time of the seek.
    wall: int
    #: A seek went past it, so it shapes the state, but nothing was sent.
    chased: bool


class Due(NamedTuple):
    """A cue that waits for its time after another one has fired."""

    at: int
    order: int
    cue: str
    after: str


class Piece(NamedTuple):
    tick: int
    before: Fraction
    change: Change


@dataclass(frozen=True, slots=True)
class Event:
    id: str
    #: Ticks on the wall since the visit began. That clock never stops and never goes back.
    at: int
    kind: Kind
    #: Orders events of one tick, and the id orders what is left.
    seq: int = 0
    to: int = 0
    zones: tuple[str, ...] = ()
    cue: str = ""

    @property
    def rank(self) -> tuple[int, int, str]:
        return self.at, self.seq, self.id


def _at(before: Fraction, change: Change, off: int) -> Fraction:
    points = change.points if change.points[0][0] == 0 else ((0, before), *change.points)
    i = bisect_right(points, off, key=lambda p: p[0]) - 1
    if i + 1 == len(points) or change.step:
        return points[i][1]
    (t0, a), (t1, b) = points[i], points[i + 1]
    return a + (b - a) * Fraction(off - t0, t1 - t0)


class Show:
    __slots__ = (
        "anchor", "cancelled", "counts", "direction", "due", "fires", "held", "inside", "line", "passed", "pieces", "sent", "tick", "waiting", "wall",
    )  # fmt: skip

    def __init__(self, line: Timeline) -> None:
        self.line = line
        self.wall = self.tick = self.passed = self.direction = 0
        #: The cue that waits for Go.
        self.held = ""
        #: What shapes the state at the present tick, in the order of time.
        self.fires: list[Fire] = []
        #: Everything that was sent, also what a jump back has since undone.
        self.sent: list[Fire] = []
        self.counts: Counter[str] = Counter()
        self.pieces: dict[str, list[Piece]] = {}
        self.due: list[Due] = []
        self.cancelled: list[tuple[int, str]] = []
        self.inside: frozenset[str] = frozenset()
        #: Where the visitor got to while nothing played.
        self.waiting: frozenset[str] | None = None
        #: The last jump. It tells the second firing of a cue in one pass from the first.
        self.anchor = "start"

    def copy(self) -> Self:
        new = type(self)(self.line)
        for k in ("wall", "tick", "passed", "direction", "held", "inside", "waiting", "anchor"):
            setattr(new, k, getattr(self, k))
        new.fires, new.sent, new.due, new.cancelled = self.fires[:], self.sent[:], self.due[:], self.cancelled[:]
        new.counts, new.pieces = self.counts.copy(), {k: v[:] for k, v in self.pieces.items()}
        return new

    # What it shows

    def value(self, track: str, tick: int | None = None) -> Fraction:
        """The value of a track now, or at an earlier tick on the way here."""
        t = self.tick if tick is None else tick
        need(track in self.line.tracks, "TRACK_UNKNOWN", track)
        need(0 <= t <= self.tick, "NOT_YET", "what comes later depends on what people do until then")
        pieces = self.pieces.get(track, [])
        i = bisect_right(pieces, t, key=lambda p: p.tick) - 1
        return self.line.tracks[track].base if i < 0 else _at(pieces[i].before, pieces[i].change, t - pieces[i].tick)

    def values(self) -> dict[str, Fraction]:
        return {k: self.value(k) for k in sorted(self.line.tracks)}

    def state(self) -> dict[str, object]:
        """Everything that has to agree with a second way of getting here."""
        return {
            "wall": self.wall, "tick": self.tick, "pass": self.passed, "direction": self.direction, "held": self.held, "values": self.values(),
            "shapes": [f.occurrence for f in self.fires], "sent": [f.occurrence for f in self.sent], "due": sorted(self.due), "inside": self.inside,
        }  # fmt: skip

    def last(self, cue: str) -> Fire | None:
        need(cue in self.line.cues, "CUE_UNKNOWN", cue)
        return next((f for f in reversed(self.fires) if f.cue == cue), None) if self.counts[cue] else None

    # Firing

    def _off(self, cue: str) -> bool:
        return any(c == cue for _, c in self.cancelled)

    def _fire(self, cue: Cue, tick: int, occurrence: str, wall: int, *, chased: bool = False) -> None:
        need(len(self.sent) < MOST_FIRED, "TOO_MANY", f"more than {MOST_FIRED} cues")
        fire = Fire(tick, cue.id, occurrence, self.passed, wall, chased)
        self.fires.append(fire)
        self.counts[cue.id] += 1
        if not chased:
            self.sent.append(fire)
        for c in cue.changes:
            pieces = self.pieces.setdefault(c.track, [])
            before = _at(pieces[-1].before, pieces[-1].change, tick - pieces[-1].tick) if pieces else self.line.tracks[c.track].base
            pieces.append(Piece(tick, before, c))
        for f in self.line.followers.get(cue.id, ()):
            insort(self.due, Due(tick + f.at, f.order, f.id, occurrence))

    def _timed(self, cue: Cue) -> str:
        return f"{cue.id}/{self.passed}/{self.anchor}"

    def _next(self, to: int) -> tuple[Cue, str] | None:
        """What comes next, from the present tick on and before `to`."""
        timed = self.line.timed
        found: Cue | None = None
        for i in range(bisect_left(timed, self.tick, key=lambda c: c.at), len(timed)):
            if timed[i].at >= to:
                break
            if not self.counts[timed[i].id] and not self._off(timed[i].id):
                found = timed[i]
                break
        while self.due and self._off(self.due[0].cue):
            self.due.pop(0)
        first = self.due[0] if self.due and self.due[0].at < to else None
        if first and (found is None or first[:3] < found.rank):
            return self.line.cues[first.cue], f"{first.after}>{first.cue}/{self.passed}/{self.anchor}"
        return (found, self._timed(found)) if found else None

    # Moving

    def advance(self, wall: int) -> None:
        """Lets the clock on the wall run up to but not including `wall`. In how many parts makes no difference."""
        need(wall >= self.wall, "OUT_OF_ORDER", "the clock on the wall doesn't go back")
        left = wall - self.wall
        while left and self.direction and not self.held:
            if self.direction < 0:
                step = min(left, self.tick)
                self._undo(self.tick - step)
                self.wall += step
                left -= step
                if not self.tick:
                    self.direction = 0
                continue
            loop = self.line.loop if self.line.loop and self.tick < self.line.loop[1] else None
            end = min(self.tick + left, loop[1] if loop else self.line.duration)
            found = self._next(end)
            at = end if found is None else self.due[0].at if found[0].trigger == "after-cue" else found[0].at
            self.wall += at - self.tick
            left -= at - self.tick
            self.tick = at
            if found:
                if found[0].trigger == "manual":
                    self.held = found[0].id
                    break
                if found[0].trigger == "after-cue":
                    self.due.pop(0)
                self._fire(found[0], at, found[1], self.wall)
            elif loop and at == loop[1]:
                self.passed += 1
                self._undo(loop[0])
            elif at >= self.line.duration:
                self.direction = 0
        self.wall = wall

    def _undo(self, to: int) -> None:
        """Forgets what happened at `to` or later. What was sent stays on record."""
        while self.fires and self.fires[-1].tick >= to:
            self.counts[self.fires.pop().cue] -= 1
        for pieces in self.pieces.values():
            while pieces and pieces[-1].tick >= to:
                pieces.pop()
        self.cancelled = [c for c in self.cancelled if c[0] < to]
        self.tick = min(self.tick, to)
        gone = {f.occurrence for f in self.fires if f.tick < to}
        self.due = [d for d in self.due if d.after in gone]
        waiting = set(self.due)
        for f in self.fires:
            for c in self.line.followers.get(f.cue, ()):
                d = Due(f.tick + c.at, c.order, c.id, f.occurrence)
                if d.at >= to and d not in waiting and not self._off(c.id):
                    insort(self.due, d)

    def _seek(self, event: Event) -> None:
        to = event.to
        need(0 <= to <= self.line.duration, "OUT_OF_RANGE", "a seek outside of the score")
        self._undo(to)
        self.anchor = event.id
        ahead = [(c.rank, "") for c in self.line.timed if c.trigger == "time" and c.at < to and not self.counts[c.id]]
        ahead += [(d[:3], d.after) for d in self.due if d.at < to]
        self.due = [d for d in self.due if d.at >= to]
        heapq.heapify(ahead)
        while ahead:
            (at, _, id), after = heapq.heappop(ahead)
            if self._off(id):
                continue
            cue = self.line.cues[id]
            self._fire(cue, at, f"{after}>{id}/{self.passed}/{self.anchor}" if after else self._timed(cue), self.wall, chased=True)
            for d in [d for d in self.due if d.at < to]:
                self.due.remove(d)
                heapq.heappush(ahead, (d[:3], d.after))
        self.tick = to
        self.held = ""

    def _enter(self, zones: frozenset[str], event: str) -> None:
        entered, self.inside = zones - self.inside, zones
        for cue in sorted((c for c in self.line.cues.values() if c.trigger == "zone-entry" and c.of in entered), key=lambda c: (c.order, c.id)):
            if self.tick >= cue.at and not self._off(cue.id) and (not cue.most or self.counts[cue.id] < cue.most):
                self._fire(cue, self.tick, f"{cue.id}/{event}", self.wall)

    def _go(self, event: str) -> None:
        timed = [c for c in self.line.timed if c.trigger == "manual" and c.at <= self.tick and not self.counts[c.id] and not self._off(c.id)]
        cue = self.line.cues[self.held] if self.held else timed[0] if timed else None
        self.held = ""
        if cue:
            self._fire(cue, self.tick, f"{cue.id}/{event}", self.wall)

    def apply(self, event: Event) -> None:
        need(event.at == self.wall, "OUT_OF_ORDER", "an event happens at its own time")
        match event.kind:
            case "play":
                self.direction = 1
                if self.waiting is not None:
                    waiting, self.waiting = self.waiting, None
                    self._enter(waiting, event.id)
            case "pause":
                self.direction = 0
            case "reverse":
                self.direction, self.held, self.anchor = -1, "", event.id
            case "seek":
                self._seek(event)
            case "go" if self.direction >= 0:
                self._go(event.id)
            case "go":
                pass  # Nothing can start while the show runs backwards.
            case "presence" if self.direction >= 0:
                self._enter(frozenset(event.zones), event.id)
            case "visitor" if self.direction > 0:
                self._enter(frozenset(event.zones), event.id)
            case "visitor" | "presence":
                self.waiting = frozenset(event.zones)
            case "cancel":
                need(event.cue in self.line.cues, "CUE_UNKNOWN", event.cue)
                self.cancelled.append((self.tick, event.cue))
                self.due = [d for d in self.due if d.cue != event.cue]
                self.held = "" if self.held == event.cue else self.held
            case _:
                raise Refusal("EVENT_UNKNOWN", str(event.kind))
