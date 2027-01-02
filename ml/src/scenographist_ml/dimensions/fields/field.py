"""Fixed-space, exact-clock, scoped synthetic field queries and explicit abstract projections."""

import math
from collections.abc import Callable, Sequence
from dataclasses import dataclass, replace
from fractions import Fraction
from itertools import combinations, pairwise, product
from typing import Literal, Protocol

from ...canonical import MAX_SAFE_INTEGER
from ...errors import Refusal, need
from ...planner.baseline import Revision
from ..projection.chain import Point
from ..projection.route import Branch
from ..schema.number import bounded, kept_in

MAX_SAMPLES = 4096
CHUNK = 64
type XYZ = tuple[Fraction, Fraction, Fraction]
type Dimension = Literal["x", "y", "z", "tick", "q"]
type Parameter = Fraction | str


class ReadScope(Protocol):
    @property
    def project(self) -> str: ...
    @property
    def take(self) -> str: ...
    @property
    def revision(self) -> Revision: ...
    @property
    def readable(self) -> frozenset[str]: ...


class ReadGate(Protocol):
    """The existing caller-owned authorization must cover this field and its frozen take."""

    @property
    def expected(self) -> ReadScope: ...

    def check(self) -> None: ...


@dataclass(frozen=True, slots=True)
class Interval:
    lo: Fraction
    hi: Fraction

    def __post_init__(self) -> None:
        need(isinstance(self.lo, Fraction) and isinstance(self.hi, Fraction), "DOMAIN_REFUSED", "use exact interval bounds")
        need(bounded(self.lo) < bounded(self.hi), "DOMAIN_REFUSED", "an interval needs two ordered bounds")

    def contains(self, at: Fraction) -> bool:
        return self.lo <= at <= self.hi

    def normalize(self, at: Fraction) -> Fraction:
        need(isinstance(at, Fraction) and self.contains(bounded(at)), "OFF_DOMAIN", "the coordinate is outside the authored interval")
        return bounded((at - self.lo) / (self.hi - self.lo))


@dataclass(frozen=True, slots=True)
class Axis:
    id: str
    unit: str
    domain: Interval

    def __post_init__(self) -> None:
        need(bool(self.id) and kept_in(self.unit) == self.unit, "UNIT_MISMATCH", "author the parameter in its canonical unit")

    def normalize(self, value: Parameter) -> Fraction:
        if not isinstance(value, Fraction):
            raise Refusal("CATEGORY_REFUSED", "this parameter is numeric")
        return self.domain.normalize(value)


@dataclass(frozen=True, slots=True)
class Categories:
    id: str
    names: tuple[str, ...]

    def __post_init__(self) -> None:
        need(
            bool(self.id) and 1 <= len(self.names) <= 64 and len(set(self.names)) == len(self.names) and all(self.names),
            "CATEGORY_REFUSED",
            "supply unique named categories",
        )

    def normalize(self, value: Parameter) -> str:
        if not isinstance(value, str) or value not in self.names:
            raise Refusal("CATEGORY_REFUSED", "choose a named category")
        return value


@dataclass(frozen=True, slots=True)
class SampleBox:
    axes: tuple[Interval, Interval, Interval]

    def contains(self, xyz: XYZ) -> bool:
        return all(axis.contains(v) for axis, v in zip(self.axes, xyz, strict=True))

    def overlaps(self, xyz: XYZ, radius: float) -> bool:
        if not radius:
            return self.contains(xyz)
        # The nearest point in the box is the coordinate-wise clamp. Compare
        # exact squared distances against the supplied binary-float radius.
        offsets = (max(axis.lo - v, v - axis.hi, Fraction(0)) for axis, v in zip(self.axes, xyz, strict=True))
        return sum(d * d for d in offsets) <= Fraction.from_float(radius) ** 2


@dataclass(frozen=True, slots=True)
class TickGap:
    """An unavailable interval of exact score ticks, including both endpoints."""

    first: int
    last: int

    def __post_init__(self) -> None:
        need(
            type(self.first) is int and type(self.last) is int and 0 <= self.first <= self.last <= MAX_SAFE_INTEGER,
            "TICK_REFUSED",
            "give ordered whole ticks for the missing interval",
        )


@dataclass(frozen=True, slots=True)
class Position:
    frame: str
    xyz: XYZ
    tick: int
    q: Parameter
    position_error_m: float = 0.0
    route: str | None = None


@dataclass(frozen=True, slots=True)
class Normalized:
    xyz: XYZ
    time: Fraction
    q: Parameter


@dataclass(frozen=True, slots=True)
class Field:
    id: str
    project: str
    take: str
    revision: Revision
    frame: str
    source: str
    quantity: str
    axes: tuple[Interval, Interval, Interval]
    ticks: tuple[int, int]
    parameter: Axis | Categories
    holes: tuple[SampleBox, ...]
    # A trusted local implementation. Authored input cannot submit executable expressions.
    evaluate: Callable[[Normalized], Fraction]
    time_gaps: tuple[TickGap, ...] = ()

    def __post_init__(self) -> None:
        start, end = self.ticks
        need(
            type(start) is int and type(end) is int and 0 <= start < end <= MAX_SAFE_INTEGER,
            "TICK_REFUSED",
            "author an ordered exact score interval",
        )
        need(len(self.holes) <= 32 and len(self.time_gaps) <= 32, "DOMAIN_REFUSED", "too many missing regions")
        need(
            all(start <= gap.first and gap.last <= end for gap in self.time_gaps) and all(a.last < b.first for a, b in pairwise(self.time_gaps)),
            "DOMAIN_REFUSED",
            "missing tick intervals must be ordered, disjoint and inside the authored time domain",
        )
        need(
            all((self.id, self.project, self.take, self.frame, self.quantity))
            and len(self.source) == 64
            and all(v in "0123456789abcdef" for v in self.source),
            "FIELD_REFUSED",
            "the field needs a name, frame and source digest",
        )


@dataclass(frozen=True, slots=True)
class Cell:
    point: Position
    field: str
    source: str
    quantity: str
    status: Literal["synthetic", "unavailable"]
    value: Fraction | None
    reason: str | None = None


@dataclass(frozen=True, slots=True)
class ParameterComparison:
    before: Cell
    after: Cell
    difference: Fraction | None


def _scope(field: Field, gate: ReadGate) -> None:
    gate.check()
    scope = gate.expected
    need((scope.project, scope.take, scope.revision) == (field.project, field.take, field.revision), "WRONG_REVISION", "not the scoped take")
    need(field.id in scope.readable, "FIELD_WITHHELD", "this field is outside scope")


def _cell(field: Field, p: Position) -> Cell:
    need(field.frame == p.frame, "WRONG_FRAME", "use the authored frame of the field")
    need(math.isfinite(p.position_error_m) and p.position_error_m >= 0, "SPACE_REFUSED", "invalid positional uncertainty")
    x, y, z = (axis.normalize(v) for axis, v in zip(field.axes, p.xyz, strict=True))
    start, end = field.ticks
    need(type(p.tick) is int and start <= p.tick <= end, "OFF_DOMAIN", "the sample time is outside the authored interval")
    at = Normalized((x, y, z), Fraction(p.tick - start, end - start), field.parameter.normalize(p.q))
    if any(gap.first <= p.tick <= gap.last for gap in field.time_gaps):
        return Cell(p, field.id, field.source, field.quantity, "unavailable", None, "TIME_GAP")
    if any(h.overlaps(p.xyz, p.position_error_m) for h in field.holes):
        return Cell(p, field.id, field.source, field.quantity, "unavailable", None, "DOMAIN_HOLE")
    value = field.evaluate(at)
    if not isinstance(value, Fraction):
        raise Refusal("FIELD_REFUSED", "the synthetic expression must return an exact scalar")
    return Cell(p, field.id, field.source, field.quantity, "synthetic", bounded(value))


def sample(field: Field, point: Position, gate: ReadGate) -> Cell:
    _scope(field, gate)
    result = _cell(field, point)
    _scope(field, gate)
    return result


def compare_at(field: Field, point: Position, q: Parameter, gate: ReadGate) -> ParameterComparison:
    _scope(field, gate)
    before, after = _cell(field, point), _cell(field, replace(point, q=q))
    difference = None if before.value is None or after.value is None else bounded(after.value - before.value)
    _scope(field, gate)
    return ParameterComparison(before, after, difference)


def along(point: Position, path: Branch, station_m: Fraction, *, purpose: str = "") -> Position:
    """Place a field sample along a route released for the caller's purpose."""
    need(not path.purposes or purpose in path.purposes, "PURPOSE_REFUSED", "the route is not released for this use")
    need(path.target == point.frame and len(path.corners[0]) == 3, "WRONG_FRAME", "the route and sample must share a 3D frame")
    world = path.forward(Point(path.source, (float(bounded(station_m)),)))
    x, y, z = (bounded(Fraction(str(v))) for v in world.at)
    error = world.error + math.ulp(math.hypot(*world.at)) * 4
    return replace(point, xyz=(x, y, z), position_error_m=error, route=path.digest)


@dataclass(frozen=True, slots=True)
class GridAxis:
    name: Dimension
    start: int | Fraction
    step: int | Fraction
    count: int

    def values(self) -> tuple[Fraction, ...]:
        return tuple(Fraction(self.start + self.step * i) for i in range(self.count))


def _on_slice(point: Position, coordinates: dict[Dimension, Fraction]) -> Position:
    x, y, z = point.xyz
    tick = coordinates.get("tick", Fraction(point.tick))
    need(tick.denominator == 1, "TICK_REFUSED", "a grid cannot round a time to a tick")
    xyz = (coordinates.get("x", x), coordinates.get("y", y), coordinates.get("z", z))
    return replace(point, xyz=xyz, tick=int(tick), q=coordinates.get("q", point.q), route=point.route if xyz == point.xyz else None)


def sliced(
    field: Field,
    fixed: Position,
    axes: Sequence[GridAxis],
    gate: ReadGate,
    *,
    stop: Callable[[], None] = lambda: None,
    budget: int = MAX_SAMPLES,
) -> tuple[Cell, ...]:
    _scope(field, gate)
    need(0 < len(axes) <= 5 and len({axis.name for axis in axes}) == len(axes), "SLICE_REFUSED", "give distinct axes")
    axes = tuple(axes)
    need(type(budget) is int and 0 < budget <= MAX_SAMPLES, "GRID_BUDGET", "invalid sample allowance")
    size = 1
    for axis in axes:
        need(type(axis.count) is int and 0 < axis.count <= budget // size, "GRID_BUDGET", "the slice exceeds its sample allowance")
        need(
            axis.name in ("x", "y", "z", "tick", "q")
            and type(axis.start) in (int, Fraction)
            and type(axis.step) in (int, Fraction)
            and (axis.count == 1 or axis.step != 0),
            "SLICE_REFUSED",
            "use an explicit exact step",
        )
        bounded(Fraction(axis.start))
        bounded(Fraction(axis.start + axis.step * (axis.count - 1)))
        if axis.name == "q":
            need(isinstance(field.parameter, Axis), "CATEGORY_REFUSED", "categories cannot be interpolated")
        size *= axis.count
    result = []
    names = tuple(axis.name for axis in axes)
    for i, values in enumerate(product(*(axis.values() for axis in axes))):
        if i % CHUNK == 0:
            stop()
            _scope(field, gate)
        result.append(_cell(field, _on_slice(fixed, dict(zip(names, values, strict=True)))))
    _scope(field, gate)
    return tuple(result)


def isovalue(cells: Sequence[Cell], level: Fraction, within: Fraction = Fraction(0)) -> tuple[Cell, ...]:
    """Keep supplied samples near a level. No contour is inferred between samples."""
    need(len(cells) <= MAX_SAMPLES, "GRID_BUDGET", "too many iso-value samples")
    level, within = bounded(level), bounded(within)
    need(within >= 0, "SAMPLE_TOLERANCE", "the iso-value tolerance cannot be negative")
    need(len({(cell.field, cell.source, cell.quantity) for cell in cells}) <= 1, "FIELD_REFUSED", "use samples of one field")
    return tuple(cell for cell in cells if cell.value is not None and abs(cell.value - level) <= within)


@dataclass(frozen=True, slots=True)
class Projection:
    at: XYZ
    lost_dimensions: int


@dataclass(frozen=True, slots=True)
class Projector:
    """An authored linear map from dimensionless artwork coordinates to a 3D preview."""

    rows: tuple[tuple[Fraction, ...], tuple[Fraction, ...], tuple[Fraction, ...]]

    def __post_init__(self) -> None:
        width = len(self.rows[0])
        need(width in (4, 5) and all(len(row) == width for row in self.rows), "PROJECTION_REFUSED", "use a 3 by 4 or 3 by 5 map")
        need(all(isinstance(v, Fraction) for row in self.rows for v in row), "PROJECTION_REFUSED", "give exact rational coefficients")
        for row in self.rows:
            for v in row:
                bounded(v)
        a, b, c = self.rows
        for i, j, k in combinations(range(width), 3):
            if a[i] * (b[j] * c[k] - b[k] * c[j]) - a[j] * (b[i] * c[k] - b[k] * c[i]) + a[k] * (b[i] * c[j] - b[j] * c[i]):
                return
        raise Refusal("PROJECTION_SINGULAR", "the preview needs three independent output axes")

    def project(self, point: tuple[Fraction, ...]) -> Projection:
        need(
            len(point) == len(self.rows[0]) and all(isinstance(v, Fraction) for v in point),
            "PROJECTION_REFUSED",
            "use one exact value for each input axis",
        )
        for v in point:
            bounded(v)
        x, y, z = (bounded(sum((a * b for a, b in zip(row, point, strict=True)), start=Fraction(0))) for row in self.rows)
        return Projection((x, y, z), len(point) - 3)

    def collisions(self, points: Sequence[tuple[Fraction, ...]]) -> tuple[tuple[int, ...], ...]:
        need(len(points) <= MAX_SAMPLES, "GRID_BUDGET", "too many abstract points")
        groups: dict[XYZ, list[int]] = {}
        for i, point in enumerate(points):
            groups.setdefault(self.project(point).at, []).append(i)
        return tuple(tuple(ids) for ids in groups.values() if len({points[i] for i in ids}) > 1)
