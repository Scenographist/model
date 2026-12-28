"""What a proposed change of cue times would do, in whole ticks. It reads and reports, and changes nothing (#342).

The product has no operation that moves a cue, so the best end is work for a person: which cue, from which tick to which,
and what that breaks. A time whose unit, clock or zero nobody gave is asked about. A time that falls between two ticks is
asked about too, with both neighbours, and is never rounded in silence.

`scripts/check-cue-proposals.py` works all of it out a second time in fractions of a second, without this module.
"""

import re
from collections.abc import Mapping, Sequence
from dataclasses import dataclass, replace
from typing import Literal

from ..canonical import Json, digest_of

SCHEMA = "sceno.model.cue-report/v1"
#: The product's two clocks: `shared/playback/ticks.ts` and `shared/playback/score48.ts`.
CLOCKS = (705_600_000, 48_000)
#: The last tick of the first clock. The product allows half of the whole numbers that JavaScript can hold.
MAX_TICK = ((1 << 53) - 1) // 2
ACTION = "Set these times by hand in the playback score, then look at the whole again. Nothing was changed."
type Unit = Literal["s", "ms", "min", "frame", "tick"]
_NUMBER = re.compile(r"(-?)(\d{1,17})(?:\.(\d{1,12})|/(\d{1,12}))?")


@dataclass(frozen=True, slots=True)
class Cue:
    id: str
    at: int
    #: Decides between cues of the same tick. The id decides what is left.
    order: int = 0


@dataclass(frozen=True, slots=True)
class Link:
    """`then` comes `least` to `most` ticks after `first`, which is a cue or an event."""

    id: str
    first: str
    then: str
    least: int
    most: int
    #: How far outside that it may still be, as somebody allowed it.
    jitter: int = 0


@dataclass(frozen=True, slots=True)
class Timeline:
    revision: int
    #: None where nobody said what a tick is.
    ticks_per_second: int | None
    #: What tick 0 is. None where nobody said it.
    origin: str | None
    duration: int
    cues: tuple[Cue, ...]
    links: tuple[Link, ...] = ()
    #: Moments that are no cues, such as an arrival. None for one that nobody has measured.
    events: Mapping[str, int | None] | None = None
    #: Frames as a numerator and a denominator per second.
    frame_rate: tuple[int, int] | None = None
    muted: frozenset[str] = frozenset()


@dataclass(frozen=True, slots=True)
class Change:
    cue: str
    kind: Literal["to", "by"]
    #: As it was written: `1.5`, `3/2` or `-2`.
    amount: str
    #: None where nobody said it. `1.5` alone may be seconds or minutes.
    unit: Unit | None


def _amount(text: str) -> tuple[int, int] | None:
    found = _NUMBER.fullmatch(text)
    if not found:
        return None
    sign, whole, part, below = found.groups()
    n, d = (int(whole + part), 10 ** len(part)) if part else (int(whole), int(below or 1))
    return (-n if sign else n, d) if d else None


def in_order(cues: Sequence[Cue]) -> list[Cue]:
    return sorted(cues, key=lambda c: (c.at, c.order, c.id))


def _ticks(line: Timeline, change: Change) -> tuple[int, int] | str:
    """A change as a fraction of ticks, or what is not known."""
    if change.unit is None:
        return "unit"
    amount = _amount(change.amount)
    if amount is None:
        return "amount"
    n, d = amount
    if change.unit == "tick":
        return n, d
    if line.ticks_per_second is None:
        return "timebase"
    if change.unit == "frame":
        if line.frame_rate is None:
            return "frame-rate"
        return n * line.ticks_per_second * line.frame_rate[1], d * line.frame_rate[0]
    up, down = {"s": (1, 1), "ms": (1, 1000), "min": (60, 1)}[change.unit]
    return n * line.ticks_per_second * up, d * down


def _links(line: Timeline) -> list[dict[str, Json]]:
    at: dict[str, int | None] = {**(line.events or {}), **{c.id: c.at for c in line.cues}}
    out: list[dict[str, Json]] = []
    for link in line.links:
        first, then = at.get(link.first), at.get(link.then)
        if first is None or then is None:
            out.append({"link": link.id, "state": "not-measurable", "gapTicks": None, "missedByTicks": None})
            continue
        gap = then - first
        missed = min(0, gap - link.least) + max(0, gap - link.most)
        state = "kept" if missed == 0 else "within-jitter" if abs(missed) <= link.jitter else "broken"
        out.append({"link": link.id, "state": state, "gapTicks": gap, "missedByTicks": missed})
    return out


def _state(line: Timeline) -> dict[str, Json]:
    cues = in_order(line.cues)
    return {
        "revision": line.revision, "order": [c.id for c in cues], "links": list[Json](_links(line)),
        # The product's playback stops at the end, so a cue there or later never fires.
        "neverFires": [c.id for c in cues if c.at >= line.duration],
    }  # fmt: skip


def analyse(line: Timeline, revision: int, changes: Sequence[Change], *, with_move: bool = False) -> dict[str, Json]:
    """The report. `with_move` says that the same request also moves something in the room."""
    before = {c.id: c for c in line.cues}
    moves: list[tuple[Cue, int]] = []
    asks: list[Json] = []
    refused: list[Json] = []
    if revision != line.revision:
        refused.append({"code": "STALE_REVISION", "cue": None})
    if line.ticks_per_second is not None and line.ticks_per_second not in CLOCKS:
        refused.append({"code": "UNKNOWN_CLOCK", "cue": None})
    after = dict(before)
    for change in changes if not refused else ():
        if (cue := before.get(change.cue)) is None or change.cue in line.muted:
            refused.append({"code": "CUE_MUTED" if cue else "FOREIGN_ID", "cue": change.cue})
            continue
        if sum(c.cue == change.cue for c in changes) > 1:
            asks.append({"cue": change.cue, "about": "two-times"})
            continue
        got = _ticks(line, change)
        if not isinstance(got, str) and change.kind == "to" and line.origin is None:
            got = "origin"
        if isinstance(got, str):
            asks.append({"cue": change.cue, "about": got})
            continue
        n, d = got
        n += cue.at * d if change.kind == "by" else 0
        low, rest = divmod(n, d)
        if rest:
            # The rest is a part of a tick, written as a fraction so that nothing is lost.
            asks.append({"cue": change.cue, "about": "between-ticks", "lowTick": low, "highTick": low + 1, "restOfTick": [rest, d]})
            continue
        if not 0 <= low <= MAX_TICK // (CLOCKS[0] // (line.ticks_per_second or CLOCKS[0])):
            refused.append({"code": "OUTSIDE_THE_CLOCK", "cue": change.cue})
            continue
        if low != cue.at:
            after[change.cue] = replace(cue, at=low)
            moves.append((cue, low))
    status = "refused" if refused else "ask" if asks else "by-hand" if moves else "nothing-to-do"
    then = replace(line, revision=line.revision + 1, cues=tuple(after[c.id] for c in line.cues))
    show = status == "by-hand"
    old, new = _state(line), _state(then)
    worse: list[Json] = []
    if show:
        rows = zip(_links(line), _links(then), strict=True)
        worse += [
            {"link": b["link"], "missedByTicks": b["missedByTicks"], "wasKept": a["state"] != "broken"} for a, b in rows if b["state"] == "broken"
        ]
    moved = {c.id for c, _ in moves}
    changed: list[Json] = [{"cueId": c.id, "fromTick": c.at, "toTick": n, "byTicks": n - c.at} for c, n in moves] if show else []
    report: dict[str, Json] = {
        "schema": SCHEMA, "status": status, "refused": refused, "questions": asks,
        "clock": {"ticksPerSecond": line.ticks_per_second, "origin": line.origin},
        "changes": changed, "before": old, "after": new if show else None, "conflicts": worse,
        "affected": sorted(moved | {i for k in line.links for i in (k.first, k.then) if {k.first, k.then} & moved}) if show else [],
        # Never true. The product has no operation for it, and half of a request is not the request.
        "automatic": False, "action": ACTION if show else None,
        "heldWith": "the move in the room" if with_move and status != "nothing-to-do" else None,
    }  # fmt: skip
    return {**report, "sha256": digest_of(report)}


def projected(line: Timeline, report: Mapping[str, Json]) -> Timeline:
    """The timeline as it would be if a person did what the report says. For looking only."""
    rows = report["changes"]
    if not isinstance(rows, list):
        return line
    to = {str(r["cueId"]): int(r["toTick"]) for r in rows if isinstance(r, dict) and isinstance(r["toTick"], int)}
    return replace(line, revision=line.revision + 1, cues=tuple(replace(c, at=to.get(c.id, c.at)) for c in line.cues)) if to else line


type Command = tuple[int, Literal["play", "pause", "seek"], int]


def fired(line: Timeline, commands: Sequence[Command], until: int) -> list[tuple[int, str]]:
    """Which cue fires at which tick of the clock on the wall, up to but not including `until`.

    The show starts at 0 and paused. A cue on the tick of a pause waits, one on the tick a seek goes to fires, and one that
    is jumped over does not. Playing ends with the show."""
    cues, out, show, wall, playing = in_order(line.cues), [], 0, 0, False
    for at, what, to in (*commands, (until, "pause", 0)):
        if playing:
            end = min(show + at - wall, line.duration)
            out += [(wall + c.at - show, c.id) for c in cues if show <= c.at < end]
            show, playing = max(show, end), end < line.duration
        wall = at
        if what == "seek":
            show = to
        else:
            playing = what == "play"
    return out
