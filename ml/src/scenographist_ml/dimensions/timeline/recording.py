"""What people did during a visit, and the show at any time of it. An event that turns up late is put where it belongs."""

from bisect import bisect_left, bisect_right, insort
from collections.abc import Iterable, Mapping
from dataclasses import dataclass
from typing import Any, get_args

from ...errors import Refusal, need
from .clock import TICKS
from .score import Timeline
from .show import Event, Fire, Kind, Show

#: What each kind of event needs beside its id and its time.
NEEDS = {"seek": "to", "presence": "zones", "visitor": "zones", "cancel": "cue"}


def event(raw: Mapping[str, Any]) -> Event:
    kind: Any = raw.get("kind")
    need(kind in get_args(Kind.__value__), "EVENT_UNKNOWN", str(kind))
    wanted = {"id", "at", "kind", *([NEEDS[kind]] if kind in NEEDS else [])}
    need(wanted <= raw.keys() <= wanted | {"seq"}, "EVENT_REFUSED", f"{kind} has {sorted(wanted)}")
    at, seq, to, zones = raw["at"], raw.get("seq", 0), raw.get("to", 0), raw.get("zones", [])
    need(all(type(v) is int and v >= 0 for v in (at, seq, to)), "EVENT_REFUSED", "times are whole ticks")
    need(isinstance(raw["id"], str) and raw["id"] and isinstance(zones, list) and all(isinstance(z, str) for z in zones), "EVENT_REFUSED", "names")
    return Event(raw["id"], at, kind, seq, to, tuple(sorted(set(zones))), raw.get("cue", ""))


@dataclass(frozen=True, slots=True)
class Late:
    """What an event changes that arrived after its time: firings that should have been, and firings that should not."""

    missing: tuple[Fire, ...]
    undue: tuple[Fire, ...]


class Recording:
    def __init__(self, line: Timeline, events: Iterable[Event] = (), every: int = 30 * TICKS) -> None:
        need(every > 0, "OUT_OF_RANGE", "a distance between checkpoints")
        self.line, self.every = line, every
        self.events: list[Event] = []
        self._ids: dict[str, Event] = {}
        #: Copies of the show, each with every event up to and at its time.
        self._kept: list[Show] = []
        for e in events:
            self.add(e)

    def add(self, e: Event) -> bool:
        """False for an event that is there already. The same id with another content is refused."""
        if e.id in self._ids:
            need(self._ids[e.id] == e, "EVENT_DIFFERS", f"{e.id} is recorded with another content")
            return False
        need(e.kind != "seek" or e.to <= self.line.duration, "OUT_OF_RANGE", "a seek outside of the score")
        need(e.kind != "cancel" or e.cue in self.line.cues, "CUE_UNKNOWN", e.cue)
        self._ids[e.id] = e
        insort(self.events, e, key=lambda e: e.rank)
        del self._kept[bisect_left(self._kept, e.at, key=lambda s: s.wall) :]
        return True

    def late(self, e: Event, now: int) -> Late:
        """Adds an event at its own time and compares what was sent up to now with what should have been."""
        before = self.at(now).sent
        self.add(e)
        after = self.at(now).sent
        old, new = {f.occurrence for f in before}, {f.occurrence for f in after}
        return Late(tuple(f for f in after if f.occurrence not in old), tuple(f for f in before if f.occurrence not in new))

    def at(self, wall: int, *, fresh: bool = False) -> Show:
        """The show at that time, with the events of that very time. `fresh` starts from the beginning and uses no checkpoint."""
        need(wall >= 0, "OUT_OF_RANGE", "before the visit")
        i = 0 if fresh else bisect_right(self._kept, wall, key=lambda s: s.wall)
        show = self._kept[i - 1].copy() if i else Show(self.line)
        n = bisect_right(self.events, show.wall, key=lambda e: e.at) if i else 0
        while n < len(self.events) and self.events[n].at <= wall:
            if not fresh:
                self._keep(show, self.events[n].at)
            show.advance(self.events[n].at)
            show.apply(self.events[n])
            n += 1
        if not fresh:
            self._keep(show, wall + 1)
        show.advance(wall)
        return show

    def _keep(self, show: Show, before: int) -> None:
        """Checkpoints on the way, each before the next event, so that none holds half of the events of one time."""
        while (mark := (show.wall // self.every + 1) * self.every) < before:
            show.advance(mark)
            if not self._kept or self._kept[-1].wall < mark:
                self._kept.append(show.copy())


def recording(line: Timeline, raw: Iterable[Mapping[str, Any]]) -> Recording:
    return Recording(line, (event(r) for r in raw))


def product_events(events: Iterable[Event]) -> list[Event]:
    """The product knows play, pause, seek, Go and presence. A recording with anything else can't be replayed there."""
    out = list(events)
    other = sorted({e.kind for e in out} - {"play", "pause", "seek", "go", "presence"})
    if other:
        raise Refusal("PRODUCT_CANNOT", f"the product has no {', '.join(other)}")
    return out
