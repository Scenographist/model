from collections.abc import Callable
from dataclasses import dataclass, replace
from fractions import Fraction as F
from itertools import product
from math import cos, dist, pi, sin

import pytest

from scenographist_ml.data.scene import TICKS_PER_SECOND as TICK
from scenographist_ml.dimensions.fields.field import (
    Axis,
    Categories,
    Field,
    GridAxis,
    Interval,
    Position,
    Projector,
    SampleBox,
    TickGap,
    along,
    compare_at,
    isovalue,
    sample,
    sliced,
)
from scenographist_ml.dimensions.fields.forms import Length, extrude, profile
from scenographist_ml.dimensions.projection.route import Branch
from scenographist_ml.errors import Refusal, need
from scenographist_ml.planner.baseline import Revision

SOURCE = "d" * 64
REF = Revision("gallery", 7, SOURCE)


@dataclass(frozen=True)
class Scope:
    project: str
    take: str
    revision: Revision
    readable: frozenset[str]


@dataclass(frozen=True)
class Gate:
    expected: Scope
    live: Callable[[], Scope]

    def check(self) -> None:
        need(self.live() == self.expected, "STALE_SCOPE", "the fixture's read scope changed")


ACCESS = Scope("project-1", "take-1", REF, frozenset({"example"}))
GATE = Gate(ACCESS, lambda: ACCESS)
BASE = Position("room", (F(3), F(0), F(2)), 2 * TICK, F(1, 2))
ROUTE = Branch("main", "station", "room", ((0.0, 0.0, 0.0), (3.0, 0.0, 0.0), (3.0, 0.0, 4.0)), SOURCE)


def field(holes: tuple[SampleBox, ...] = ()) -> Field:
    return Field(
        "example",
        "project-1",
        "take-1",
        REF,
        "room",
        SOURCE,
        "unitless intensity",
        (Interval(F(0), F(4)), Interval(F(0), F(2)), Interval(F(0), F(4))),
        (0, 4 * TICK),
        Axis("dimmer", "one", Interval(F(0), F(1))),
        holes,
        lambda p: p.xyz[0] + 2 * p.xyz[1] + p.xyz[2] + p.time + (p.q if isinstance(p.q, F) else F(0)),
    )


def test_explicit_closed_rectangle_area_volume_and_sections() -> None:
    rectangle = profile(((0, 0), (2, 0), (2, 3), (0, 3), (0, 0)), "m")
    prism = extrude(rectangle, Length("4", "m"))
    assert rectangle.area_m2 == 2 * 3 == 6
    assert prism.volume_m3 == 2 * 3 * 4 == 24
    assert prism.section(Length("2000", "mm")) == rectangle
    assert prism.section(Length("5", "m")) is None
    with pytest.raises(Refusal, match="SECTION_BOUNDARY"):
        prism.section(Length("4", "m"))
    with pytest.raises(Refusal, match="DEGENERATE_SWEEP"):
        extrude(rectangle, Length("0", "m"))
    with pytest.raises(Refusal, match="NEGATIVE_LENGTH"):
        extrude(rectangle, Length("-1", "m"))
    with pytest.raises(Refusal, match="UNIT_MISMATCH"):
        extrude(rectangle, Length("4", "m2"))


@pytest.mark.parametrize(
    ("points", "code"),
    [
        (((0, 0), (2, 0), (2, 3), (0, 3)), "PROFILE_OPEN"),
        (((0, 0), (2, 3), (0, 3), (2, 0), (0, 0)), "PROFILE_CROSSES"),
        (((0, 0), (2, 0), (1, 0), (1, 2), (0, 0)), "PROFILE_CROSSES"),
        (((0, 0), (0, 3), (2, 3), (2, 0), (0, 0)), "PROFILE_ORIENTATION"),
    ],
)
def test_open_crossing_backtracking_and_unoriented_profiles(points: tuple[tuple[int, int], ...], code: str) -> None:
    with pytest.raises(Refusal, match=code):
        profile(points, "m")


def test_route_plan_time_parameter_and_volume_agree_at_shared_point() -> None:
    source = field()
    route = along(BASE, ROUTE, F(5))
    assert route.xyz == BASE.xyz
    assert sample(source, route, GATE).value == F(9, 4)
    for axes in (
        (GridAxis("x", F(3), F(1), 2), GridAxis("z", F(2), F(1), 2)),
        (GridAxis("x", F(3), F(1), 2), GridAxis("y", F(0), F(1), 2), GridAxis("z", F(2), F(1), 2)),
        (GridAxis("tick", 2 * TICK, TICK, 2),),
        (GridAxis("q", F(1, 2), F(1, 4), 2),),
    ):
        assert sliced(source, BASE, axes, GATE)[0].value == F(9, 4)
    other = replace(BASE, q=F(3, 4))
    assert sample(source, other, GATE).value == F(5, 2)
    assert (other.xyz, other.tick) == (BASE.xyz, BASE.tick)
    compared = compare_at(source, BASE, F(3, 4), GATE)
    assert (compared.after.point, compared.difference) == (other, F(1, 4))


def test_sparse_mask_matches_an_independent_exhaustive_grid() -> None:
    hole = SampleBox(tuple(Interval(F(v), F(v) + F(1, 10)) for v in (1, 1, 1)))  # type: ignore[arg-type]
    points = sliced(field((hole,)), BASE, tuple(GridAxis(a, F(0), F(1), 3) for a in ("x", "y", "z")), GATE)
    for found, (x, y, z) in zip(points, product(range(3), repeat=3), strict=True):
        assert found.point.xyz == (F(x), F(y), F(z))
        assert found.value == (None if (x, y, z) == (1, 1, 1) else F(x, 4) + y + F(z, 4) + 1)
        assert found.status == ("unavailable" if (x, y, z) == (1, 1, 1) else "synthetic")
    assert all(c.point.xyz != (F(1), F(1), F(1)) and c.value == F(5, 2) for c in isovalue(points, F(5, 2)))
    assert len(isovalue(points, F(5, 2))) == 2


def test_curve_chords_are_a_one_dimensional_route_with_a_visible_error_bound() -> None:
    chord_bound = 1 - cos(pi / 8)
    points = ((1.0, 0.0, 0.0), (cos(pi / 4), 0.0, sin(pi / 4)), (0.0, 0.0, 1.0))
    path = Branch("arc-chords", "arc-station", "room", points, SOURCE, chord_bound)
    at = along(BASE, path, F(str(dist(points[0], points[1]) / 2)))
    analytic_arc_midpoint = (cos(pi / 8), 0.0, sin(pi / 8))
    assert dist(tuple(map(float, at.xyz)), analytic_arc_midpoint) <= at.position_error_m
    assert sample(field(), at, GATE).status == "synthetic"


def test_projection_reports_loss_refuses_degenerate_axes_and_can_collapse_distinct_points() -> None:
    p = Projector(((F(1), F(0), F(0), F(0)), (F(0), F(1), F(0), F(0)), (F(0), F(0), F(1), F(0))))
    a, b = p.project((F(1), F(2), F(3), F(4))), p.project((F(1), F(2), F(3), F(5)))
    assert a == b and a.at == (F(1), F(2), F(3)) and a.lost_dimensions == 1
    assert p.collisions(((F(1), F(2), F(3), F(4)), (F(1), F(2), F(3), F(5)))) == ((0, 1),)
    with pytest.raises(Refusal, match="PROJECTION_SINGULAR"):
        Projector((p.rows[0], p.rows[0], p.rows[2]))


def test_large_grids_wrong_units_categories_stale_reads_and_cancellation_refuse() -> None:
    source = field()
    with pytest.raises(Refusal, match="GRID_BUDGET"):
        sliced(source, BASE, (GridAxis("x", F(0), F(1), 10**12),), GATE)
    with pytest.raises(Refusal, match="OFF_DOMAIN"):
        sample(source, replace(BASE, q=F(3)), GATE)
    with pytest.raises(Refusal, match="CATEGORY_REFUSED"):
        sample(source, replace(BASE, q="quiet"), GATE)
    choice = replace(source, parameter=Categories("mode", ("quiet", "standard")))
    assert sample(choice, replace(BASE, q="quiet"), GATE).status == "synthetic"
    with pytest.raises(Refusal, match="CATEGORY_REFUSED"):
        sliced(choice, replace(BASE, q="quiet"), (GridAxis("q", F(0), F(1), 2),), GATE)
    with pytest.raises(Refusal, match="WRONG_FRAME"):
        sample(source, replace(BASE, frame="sheet"), GATE)
    live = iter((ACCESS, ACCESS, replace(ACCESS, revision=replace(REF, revision=8))))
    with pytest.raises(Refusal, match="STALE_SCOPE"):
        sliced(source, BASE, (GridAxis("x", F(1), F(1), 2),), Gate(ACCESS, lambda: next(live)))

    def stop() -> None:
        raise Refusal("CANCELLED", "new preview")

    with pytest.raises(Refusal, match="CANCELLED"):
        sliced(source, BASE, (GridAxis("x", F(1), F(1), 2),), GATE, stop=stop)


def test_exact_time_gap_is_masked_in_point_slice_and_comparison() -> None:
    calls: list[object] = []

    def counted(p: object) -> F:
        calls.append(p)
        return F(7, 3)

    source = replace(field(), time_gaps=(TickGap(10, 12), TickGap(14, 14)), evaluate=counted)
    cells = sliced(source, BASE, (GridAxis("tick", 9, 1, 7),), GATE)
    assert [cell.value for cell in cells] == [F(7, 3), None, None, None, F(7, 3), None, F(7, 3)]
    assert [cell.reason for cell in cells] == [None, "TIME_GAP", "TIME_GAP", "TIME_GAP", None, "TIME_GAP", None]
    gap = replace(BASE, tick=12)
    assert sample(source, gap, GATE).status == "unavailable"
    assert compare_at(source, gap, F(3, 4), GATE).difference is None
    assert len(calls) == 3
    with pytest.raises(Refusal, match="DOMAIN_REFUSED"):
        replace(source, time_gaps=(TickGap(10, 12), TickGap(12, 14)))
    with pytest.raises(Refusal, match="DOMAIN_REFUSED"):
        replace(source, time_gaps=(TickGap(4 * TICK, 4 * TICK + 1),))
    with pytest.raises(Refusal, match="TICK_REFUSED"):
        TickGap(12, 10)


def test_uncertainty_can_reach_a_spatial_gap_without_the_centre_entering_it() -> None:
    hole = SampleBox((Interval(F(1), F(2)), Interval(F(1), F(2)), Interval(F(1), F(2))))
    point = replace(BASE, xyz=(F(3, 4), F(1), F(3, 2)))
    source = field((hole,))
    assert sample(source, replace(point, position_error_m=0.24), GATE).status == "synthetic"
    assert sample(source, replace(point, position_error_m=0.25), GATE).reason == "DOMAIN_HOLE"
    corner = replace(point, xyz=(F(3, 4), F(3, 4), F(3, 2)))
    # Both coordinate gaps are 1/4, so the distance to the hole is sqrt(2)/4.
    assert sample(source, replace(corner, position_error_m=0.35), GATE).status == "synthetic"
    assert sample(source, replace(corner, position_error_m=0.36), GATE).reason == "DOMAIN_HOLE"


def test_slice_keeps_station_provenance_only_for_the_original_position() -> None:
    station = along(BASE, ROUTE, F(5))
    temporal = sliced(field(), station, (GridAxis("tick", TICK, TICK, 2),), GATE)
    spatial = sliced(field(), station, (GridAxis("x", 3, 1, 2),), GATE)
    assert [c.point.route for c in temporal] == [ROUTE.digest, ROUTE.digest]
    assert [c.point.route for c in spatial] == [ROUTE.digest, None]


def test_field_station_requires_a_purpose_released_by_the_route() -> None:
    route = replace(ROUTE, purposes=("inspect",))
    with pytest.raises(Refusal, match="PURPOSE_REFUSED"):
        along(BASE, route, F(5))
    with pytest.raises(Refusal, match="PURPOSE_REFUSED"):
        along(BASE, route, F(5), purpose="preview")
    station = along(BASE, route, F(5), purpose="inspect")
    assert station.xyz == (F(3), F(0), F(2))
    assert station.route == route.digest
    assert sample(field(), station, GATE).value == F(9, 4)
