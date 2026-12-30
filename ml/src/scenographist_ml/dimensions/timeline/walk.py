"""Where a visitor is, from a walk that somebody wrote down. The length of a route says nothing about how fast a person goes."""

from collections.abc import Mapping
from dataclasses import dataclass
from fractions import Fraction
from itertools import pairwise

from ...errors import need
from .clock import TICKS, whole
from .show import Event

type Part = tuple[Fraction, Fraction]


@dataclass(frozen=True, slots=True)
class Walk:
    """Stations at times, with an even pace in between. Standing still is two times with one station, and turning back is allowed."""

    id: str
    #: The branch that the stations are on (#444).
    branch: str
    #: Seconds since the visit began, and metres along the branch.
    marks: tuple[tuple[Fraction, Fraction], ...]

    def __post_init__(self) -> None:
        need(len(self.marks) >= 2 and self.marks[0][0] >= 0 and all(s >= 0 for _, s in self.marks), "WALK_REFUSED", "two times and their stations")
        need(all(a[0] < b[0] for a, b in pairwise(self.marks)), "WALK_REFUSED", "times have to rise")

    def station(self, time: Fraction) -> Fraction:
        need(self.marks[0][0] <= time <= self.marks[-1][0], "MOTION_NEEDED", "nobody wrote down where the visitor is then")
        for (t0, s0), (t1, s1) in pairwise(self.marks):
            if time <= t1:
                return s0 + (s1 - s0) * (time - t0) / (t1 - t0)
        raise AssertionError

    def _in(self, zone: Part) -> list[Part]:
        """From when to when the visitor is in a zone. Its edge is part of it, as in the product."""
        low, high = zone
        need(low < high, "WALK_REFUSED", "a zone from one station to a later one")
        out: list[Part] = []
        for (t0, s0), (t1, s1) in pairwise(self.marks):
            if s0 == s1:
                span = (t0, t1) if low <= s0 <= high else None
            else:
                a, b = sorted((t0 + (edge - s0) * (t1 - t0) / (s1 - s0)) for edge in zone)
                span = (max(a, t0), min(b, t1)) if max(a, t0) <= min(b, t1) else None
            if span and out and span[0] <= out[-1][1]:
                out[-1] = (out[-1][0], max(out[-1][1], span[1]))
            elif span:
                out.append(span)
        return out

    def events(self, zones: Mapping[str, Part]) -> list[Event]:
        """One event for each change of zones, on the first whole tick at which it is true. Even the shortest visit gets one.

        Where the notes end, the visitor stays in the zone they were in last. Nobody saw them leave.
        """
        last = whole(self.marks[-1][0])
        changes: dict[int, tuple[set[str], set[str]]] = {whole(self.marks[0][0]): (set(), set())}
        for id, zone in sorted(zones.items()):
            spans: list[list[int]] = []
            for a, b in self._in(zone):
                enter = whole(a)
                leave = max(b * TICKS // 1, enter) + 1
                if spans and enter <= spans[-1][1]:
                    spans[-1][1] = leave
                else:
                    spans.append([enter, leave])
            for enter, leave in spans:
                changes.setdefault(enter, (set(), set()))[0].add(id)
                changes.setdefault(leave, (set(), set()))[1].add(id)
        inside: set[str] = set()
        out = []
        for tick, (come, go) in sorted((k, v) for k, v in changes.items() if k <= last):
            inside = (inside - go) | come
            out.append(Event(f"{self.id}@{tick}", tick, "visitor", zones=tuple(sorted(inside))))
        return out
