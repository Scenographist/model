"""Named steps from one frame to another, and the points that they carry.

A point knows its frame, how far off it may be, and which steps it came through. A step takes only points of its own source frame,
so a parent's transform can't be applied twice, and a position of the product, which is a world position already, can't be taken for
one inside a glTF node. Computed in `float64`; `docs/ml/projection.md` says how exact that is.
"""

import math
from collections.abc import Mapping, Sequence
from dataclasses import dataclass, field
from typing import Literal, Protocol

from ...canonical import Json, digest_of
from ...errors import Refusal, need

type Place = tuple[float, ...]
type Outline = tuple[tuple[float, float], ...]
#: Metres. The farthest that the native crates take, where `float64` still resolves 2 picometres.
FARTHEST = 10_000.0
#: How far a point may be from an edge and still be on it.
EDGE = 1e-9


@dataclass(frozen=True, slots=True)
class Passed:
    step: str
    digest: str
    #: How far off the point may be after this step, in the unit of the frame it arrived in.
    error: float


@dataclass(frozen=True, slots=True)
class Point:
    frame: str
    at: Place
    #: The largest distance to the true place, as far as each source states its own.
    error: float = 0.0
    passed: tuple[Passed, ...] = ()
    #: What a flat drawing could not hold: metres along its normal, by the frame it was lost in.
    lost: Mapping[str, float] = field(default_factory=dict)


@dataclass(frozen=True, slots=True)
class Region:
    """A part of a drawing. Only inside a measured one is anything known, and never inside one of the others."""

    id: str
    confidence: Literal["measured", "inferred", "unobserved"]
    outline: Outline


class Step(Protocol):
    @property
    def id(self) -> str: ...
    @property
    def source(self) -> str: ...
    @property
    def target(self) -> str: ...
    #: The only purposes it may be used for. Empty for any.
    @property
    def purposes(self) -> tuple[str, ...]: ...
    @property
    def digest(self) -> str: ...
    def forward(self, p: Point) -> Point: ...
    def back(self, p: Point) -> Point: ...


def arrive(p: Point, step: Step, frame: str, at: Sequence[float], *, error: float, lost: Mapping[str, float] | None = None) -> Point:
    need(all(math.isfinite(v) for v in (*at, error)), "NUMBER_REFUSED", "a point without end")
    # `+ 0.0` so that no answer reads -0.
    place = tuple(float(v) + 0.0 for v in at)
    return Point(frame, place, error, (*p.passed, Passed(step.id, step.digest, error)), dict(p.lost) if lost is None else lost)


def _edge_distance(p: Sequence[float], a: tuple[float, float], b: tuple[float, float]) -> float:
    x, y = p[0], p[1]
    (ax, ay), (bx, by) = a, b
    dx, dy = bx - ax, by - ay
    square = dx * dx + dy * dy
    t = min(1.0, max(0.0, ((x - ax) * dx + (y - ay) * dy) / square)) if square else 0.0
    return math.hypot(x - ax - t * dx, y - ay - t * dy)


def _boundary_distance(outline: Outline, p: Sequence[float]) -> float:
    return min(_edge_distance(p, a, outline[i - 1]) for i, a in enumerate(outline))


def on_edge_or_in(outline: Outline, p: Sequence[float]) -> bool:
    x, y = p[0], p[1]
    inside = False
    for i, (ax, ay) in enumerate(outline):
        bx, by = outline[i - 1]
        if _edge_distance(p, (ax, ay), (bx, by)) <= EDGE:
            return True
        if (ay > y) != (by > y) and x < (bx - ax) * (y - ay) / (by - ay) + ax:
            inside = not inside
    return inside


@dataclass(frozen=True, slots=True)
class Rigid:
    """Turn or mirror, one scale, and a shift. From a drawing to a plane, from a page to a drawing, from a node to its parent.

    `axes` holds, for each axis of the source, its direction in the target. A step from two axes to three is a plane in space.
    """

    id: str
    source: str
    target: str
    axes: tuple[Place, ...]
    #: Units of the target in one unit of the source.
    scale: float
    #: Where the source's zero is.
    origin: Place
    #: Digest of the record that this was read from.
    input: str
    #: Units of the target. The largest error of the step itself, on or between the two controls if there are any.
    error: float = 0.0
    #: Two controls in the source. Away from them the error grows, see `off`.
    controls: tuple[Place, Place] | None = None
    regions: tuple[Region, ...] = ()
    #: How far from its plane a flat drawing still shows things, along its normal and against it, in metres.
    reach: tuple[float, float] = (0.0, 0.0)
    purposes: tuple[str, ...] = ()
    #: Of `record()`. Computed once, because every point that comes through carries it.
    digest: str = field(init=False, repr=False, compare=False)

    def __post_init__(self) -> None:
        n, m = len(self.axes), len(self.origin)
        need(1 <= n <= m <= 3 and all(len(a) == m for a in self.axes), "STEP_REFUSED", "a step goes to as many axes or more")
        numbers = (*self.origin, *(v for a in self.axes for v in a), self.scale, self.error, *self.reach)
        need(all(math.isfinite(v) for v in numbers), "NUMBER_REFUSED", "not a number")
        need(self.scale > 0, "SCALE_REFUSED", "a scale is more than nothing; a mirror is an axis turned round")
        need(self.error >= 0 and self.reach[0] >= 0 and self.reach[1] <= 0, "STEP_REFUSED", "an error, or how far a drawing reaches")
        for i, a in enumerate(self.axes):
            for j, b in enumerate(self.axes[: i + 1]):
                need(abs(math.sumprod(a, b) - (i == j)) <= 1e-9, "STEP_REFUSED", "axes that are bent or stretched")
        need(all(len(r.outline) >= 3 for r in self.regions) and (not self.regions or n == 2), "REGION_REFUSED", "an outline on a flat drawing")
        need(self.source != self.target, "STEP_REFUSED", "a step that goes nowhere")
        object.__setattr__(self, "digest", digest_of(self.record()))

    def record(self) -> dict[str, Json]:
        return {
            "id": self.id, "source": self.source, "target": self.target, "axes": self.axes, "scale": self.scale, "origin": self.origin,
            "input": self.input, "error": self.error, "controls": self.controls, "reach": self.reach, "purposes": sorted(self.purposes),
            "regions": [{"id": r.id, "confidence": r.confidence, "outline": r.outline} for r in self.regions],
        }  # fmt: skip

    @property
    def flat(self) -> bool:
        return len(self.axes) == 2 and len(self.origin) == 3

    @property
    def normal(self) -> Place:
        """The direction to which a flat drawing faces: its first axis turned towards its second."""
        a, b = self.axes
        return (a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0])

    def off(self, at: Sequence[float]) -> float:
        """The largest error at a place of the source.

        With `p = u + t (v - u) + c turned(v - u)` the answer is `(1 - t - c turned) U + (t + c turned) V`. If each of the measured
        controls U and V may be off by e, the answer may be off by e times the lengths of those two factors.
        """
        if self.controls is None:
            return self.error
        u, v = self.controls
        dx, dy = v[0] - u[0], v[1] - u[1]
        square = dx * dx + dy * dy
        t = ((at[0] - u[0]) * dx + (at[1] - u[1]) * dy) / square
        c = ((at[1] - u[1]) * dx - (at[0] - u[0]) * dy) / square
        return self.error * (math.hypot(1 - t, c) + math.hypot(t, c))

    def _known(self, at: Sequence[float], error: float) -> None:
        need(math.isfinite(error) and error >= 0, "NUMBER_REFUSED", "invalid position uncertainty")
        if not self.regions:
            return
        hit = tuple(r for r in self.regions if on_edge_or_in(r.outline, at))
        need(hit, "OUTSIDE_THE_SURVEY", f"{self.id} was not measured there")
        need(all(r.confidence == "measured" for r in hit), "REGION_UNOBSERVED", f"{self.id} only guesses there")
        if error:
            # One measured outline must cover the uncertainty disc. A guessed or
            # withheld outline touching that disc blocks even an overlapping survey.
            covered = any(_boundary_distance(r.outline, at) >= error for r in hit)
            uncertain = any(r.confidence != "measured" and _boundary_distance(r.outline, at) <= error for r in self.regions)
            need(covered and not uncertain, "REGION_UNCERTAIN", f"{self.id} cannot resolve the full uncertainty footprint")

    def forward(self, p: Point) -> Point:
        need(p.frame == self.source and len(p.at) == len(self.axes), "WRONG_FRAME", f"{self.id} takes points of {self.source}")
        self._known(p.at, p.error)
        lost = dict(p.lost)
        # A drawing that is folded back into the room gets back what it had to drop.
        above = lost.pop(self.source, 0.0) if self.flat else 0.0
        at = [o + self.scale * sum(a[k] * v for a, v in zip(self.axes, p.at, strict=True)) for k, o in enumerate(self.origin)]
        if above:
            at = [v + above * n for v, n in zip(at, self.normal, strict=True)]
        return arrive(p, self, self.target, at, error=p.error * self.scale + self.off(p.at), lost=lost)

    def _source_coordinates(self, offset: Sequence[float]) -> Place:
        return tuple(math.sumprod(axis, offset) / self.scale for axis in self.axes)

    def forward_with_residual(self, p: Point) -> tuple[Point, float]:
        """Project a point and measure numeric round-trip error in target units.

        Only the forward projection is returned. Its uncertainty remains intact.
        The inverse calculation measures arithmetic error on the same transform.
        """
        result = self.forward(p)
        offset = tuple(v - o for v, o in zip(result.at, self.origin, strict=True))
        residual = math.dist(p.at, self._source_coordinates(offset)) * self.scale
        return result, residual

    def back(self, p: Point) -> Point:
        need(p.frame == self.target and len(p.at) == len(self.origin), "WRONG_FRAME", f"{self.id} turns back points of {self.target}")
        need(math.isfinite(p.error) and p.error >= 0, "NUMBER_REFUSED", "invalid position uncertainty")
        d = [v - o for v, o in zip(p.at, self.origin, strict=True)]
        at = self._source_coordinates(d)
        lost = dict(p.lost)
        if self.flat:
            above = math.sumprod(self.normal, d)
            need(
                self.reach[1] - EDGE <= above <= self.reach[0] + EDGE,
                "OFF_THE_DRAWING",
                f"{self.id} doesn't show what is {above:.4g} m from its plane",
            )
            if abs(above) > EDGE:
                lost[self.source] = above
        elif len(self.axes) < len(self.origin):
            left = math.dist(d, [self.scale * sum(a[k] * v for a, v in zip(self.axes, at, strict=True)) for k in range(len(d))])
            need(left <= EDGE, "OFF_THE_DRAWING", f"not on the line of {self.id}")
        error = (p.error + self.off(at)) / self.scale
        self._known(at, error)
        return arrive(p, self, self.source, at, error=error, lost=lost)


@dataclass(frozen=True, slots=True)
class Refused:
    step: str
    code: str


class Chain:
    """Steps that form a tree, so there is one way between two frames. Two ways would be two answers."""

    def __init__(self, steps: Sequence[Step]) -> None:
        self.steps = {s.id: s for s in steps}
        need(len(self.steps) == len(steps), "ID_TWICE", "two steps with one id")
        group = {f: f for s in steps for f in (s.source, s.target)}

        def top(f: str) -> str:
            while group[f] != f:
                f = group[f]
            return f

        for s in steps:
            a, b = top(s.source), top(s.target)
            need(a != b, "TWO_WAYS", f"{s.id} is a second way between {s.source} and {s.target}")
            group[a] = b

    def way(self, frame: str, to: str) -> list[tuple[Step, bool]]:
        """Each step, and whether it is taken forward."""
        came: dict[str, tuple[Step, bool, str] | None] = {frame: None}
        line = [frame]
        for at in line:
            for s in self.steps.values():
                for a, b, ahead in ((s.source, s.target, True), (s.target, s.source, False)):
                    if a == at and b not in came:
                        came[b] = (s, ahead, at)
                        line.append(b)
        need(to in came, "FRAMES_APART", f"nothing connects {frame} with {to}")
        out: list[tuple[Step, bool]] = []
        while (last := came[to]) is not None:
            out.append((last[0], last[1]))
            to = last[2]
        return out[::-1]

    def carry(self, p: Point, to: str, purpose: str = "") -> Point:
        got = self.trace(p, to, purpose)
        if isinstance(got[1], Refused):
            raise Refusal(got[1].code, f"at {got[1].step}")
        return got[0]

    def trace(self, p: Point, to: str, purpose: str = "") -> tuple[Point, Refused | None]:
        """How far a point gets. Its `passed` holds the error after each step, and the refusal names the step that ended it."""
        for step, ahead in self.way(p.frame, to):
            try:
                need(not step.purposes or purpose in step.purposes, "PURPOSE_REFUSED", "not released for this")
                p = step.forward(p) if ahead else step.back(p)
            except Refusal as e:
                return p, Refused(step.id, e.code)
        return p, None

    def stale(self, p: Point) -> list[str]:
        """The steps this point came through that are different now or gone. If there is one, the point has to be computed again."""
        return [x.step for x in p.passed if x.step not in self.steps or self.steps[x.step].digest != x.digest]

    def with_step(self, step: Step) -> "Chain":
        return Chain([*(s for s in self.steps.values() if s.id != step.id), step])
