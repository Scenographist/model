"""A place along a route. One station is one place, and one place can be several stations: a route may cross itself or go back."""

import math
from bisect import bisect_right
from dataclasses import dataclass, field
from itertools import accumulate, pairwise

from ...canonical import Json, digest_of
from ...errors import Refusal, need
from .chain import FARTHEST, Chain, Place, Point, arrive


@dataclass(frozen=True, slots=True)
class Station:
    branch: str
    #: Metres along the branch.
    s: float
    segment: int
    #: From 0 at the start of the segment to 1 at its end.
    fraction: float
    #: The first time the branch comes past this place is 1.
    occurrence: int
    #: Metres from the place that was asked about to the route.
    off: float


@dataclass(frozen=True, slots=True)
class Branch:
    """A step from a frame with one axis, the station, to the frame that the corners are in."""

    id: str
    source: str
    target: str
    corners: tuple[Place, ...]
    input: str
    #: Metres. The largest error of a corner.
    error: float = 0.0
    purposes: tuple[str, ...] = ()
    #: Of `record()`. Computed once, because every point that comes through carries it.
    digest: str = field(init=False, repr=False, compare=False)
    #: The station of each corner.
    starts: tuple[float, ...] = field(init=False, repr=False, compare=False)

    def __post_init__(self) -> None:
        size = len(self.corners[0]) if self.corners else 0
        need(len(self.corners) >= 2 and size in (2, 3) and all(len(c) == size for c in self.corners), "ROUTE_REFUSED", "a route needs two corners")
        need(all(math.isfinite(v) and abs(v) <= FARTHEST for c in self.corners for v in c) and self.error >= 0, "ROUTE_REFUSED", "a corner")
        need(all(math.dist(a, b) > 1e-9 for a, b in pairwise(self.corners)), "ROUTE_REFUSED", "two corners in one place")
        object.__setattr__(self, "starts", tuple(accumulate((math.dist(a, b) for a, b in pairwise(self.corners)), initial=0.0)))
        object.__setattr__(self, "digest", digest_of(self.record()))

    def record(self) -> dict[str, Json]:
        return {
            "id": self.id, "source": self.source, "target": self.target, "corners": self.corners, "input": self.input, "error": self.error,
            "purposes": sorted(self.purposes),
        }  # fmt: skip

    @property
    def length(self) -> float:
        return self.starts[-1]

    def at(self, s: float) -> tuple[Place, int, float]:
        """Place, segment and fraction. A corner belongs to the segment that begins there, and the end to the last one."""
        starts = self.starts
        need(math.isfinite(s) and 0 <= s <= starts[-1], "OFF_THE_ROUTE", f"{self.id} is {starts[-1]:.6g} m long")
        i = min(bisect_right(starts, s), len(starts) - 1) - 1
        f = (s - starts[i]) / (starts[i + 1] - starts[i])
        a, b = self.corners[i], self.corners[i + 1]
        return tuple(x + f * (y - x) for x, y in zip(a, b, strict=True)), i, f

    def stations(self, at: Place, within: float) -> list[Station]:
        """Every time the branch comes as close as that. Two of them are two answers, and nobody picks one here."""
        need(len(at) == len(self.corners[0]) and math.isfinite(within) and within >= 0, "WRONG_FRAME", "a place in the frame of the corners")
        starts = self.starts
        near: list[tuple[float, int, float, float]] = []
        for i, (a, b) in enumerate(pairwise(self.corners)):
            along = [y - x for x, y in zip(a, b, strict=True)]
            f = min(1.0, max(0.0, math.sumprod(along, [p - x for p, x in zip(at, a, strict=True)]) / math.sumprod(along, along)))
            off = math.dist(at, [x + f * d for x, d in zip(a, along, strict=True)])
            if off <= within + 1e-9:
                near.append((starts[i] + f * (starts[i + 1] - starts[i]), i, f, off))
        out: list[Station] = []
        for at_index, (s, i, f, off) in enumerate(near):
            # Two portions of the route join only if their shared corner is also within reach.
            if at_index and near[at_index - 1][1] == i - 1 and math.dist(at, self.corners[i]) <= within + 1e-9:
                previous = out[-1]
                if off < previous.off - 1e-12 or (abs(off - previous.off) <= 1e-12 and f == 0.0):
                    out[-1] = Station(self.id, s, i, f, previous.occurrence, off)
                continue
            out.append(Station(self.id, s, i, f, len(out) + 1, off))
        return out

    def _off(self, segment: int) -> float:
        """A corner that is off moves all later stations: each segment may be longer or shorter by twice the error."""
        return self.error * (2 * segment + 3)

    def forward(self, p: Point) -> Point:
        need(p.frame == self.source and len(p.at) == 1, "WRONG_FRAME", f"{self.id} takes stations of {self.source}")
        place, segment, _ = self.at(p.at[0])
        return arrive(p, self, self.target, place, error=p.error + self._off(segment))

    def back(self, p: Point) -> Point:
        need(p.frame == self.target, "WRONG_FRAME", f"{self.id} turns back places of {self.target}")
        within = p.error + self.error
        found = self.stations(p.at, within)
        need(found, "OFF_THE_ROUTE", f"not on {self.id}")
        need(len(found) == 1, "SEVERAL_STATIONS", f"{self.id} comes past {len(found)} times; `stations` lists them")
        # Where the route turns sharply, a small way across is a longer way along. The bend itself decides how much.
        spread = [abs(s.s - found[0].s) for s in self._ends(p.at, within)]
        return arrive(p, self, self.source, (found[0].s,), error=max((within, *spread)) + self._off(found[0].segment))

    def _ends(self, at: Place, within: float) -> list[Station]:
        """The first and the last station in each segment that is within reach."""
        out = []
        starts = self.starts
        for i, (a, b) in enumerate(pairwise(self.corners)):
            long = starts[i + 1] - starts[i]
            u = [(y - x) / long for x, y in zip(a, b, strict=True)]
            d = [p - x for p, x in zip(at, a, strict=True)]
            along = math.sumprod(u, d)
            half = within**2 - (math.sumprod(d, d) - along**2)
            if half >= 0:
                ends = [min(long, max(0.0, along + k * math.sqrt(half))) for k in (-1, 1)]
                if ends[1] >= 0 and along - math.sqrt(half) <= long and along + math.sqrt(half) >= 0:
                    out += [Station(self.id, starts[i] + e, i, e / long, 0, 0.0) for e in ends]
        return out


def every_station(branches: list[Branch], at: Place, within: float) -> list[Station]:
    """Where branches meet, each of them has its own station for the place."""
    return [s for b in sorted(branches, key=lambda b: b.id) for s in b.stations(at, within)]


@dataclass(frozen=True, slots=True)
class Drawn:
    corners: tuple[Point, ...]
    #: Along the bends, in the unit of the drawing.
    printed: float
    #: Metres of the route that the drawing does not show, because they lie along its normal.
    shorter: float


def draw(branch: Branch, chain: Chain, to: str, scale: float) -> Drawn:
    """The route as a drawing shows it. `scale` is metres of room in one unit of the drawing, to say what gets lost."""
    corners = []
    for i, c in enumerate(branch.corners):
        try:
            corners.append(chain.carry(Point(branch.target, c, branch.error), to))
        except Refusal as e:
            raise Refusal(e.code, f"corner {i} of {branch.id}: {e.message}") from None
    printed = sum(math.dist(a.at, b.at) for a, b in pairwise(corners))
    return Drawn(tuple(corners), printed, branch.length - printed * scale + 0.0)
