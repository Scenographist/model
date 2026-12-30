import math
import random
from dataclasses import replace

import pytest

from scenographist_ml.dimensions.projection.chain import Chain, Place, Point, Rigid
from scenographist_ml.dimensions.projection.report import INPUT, load
from scenographist_ml.dimensions.projection.route import Branch, draw, every_station

from .test_chain import close, code

CASES = load("cases.v1.json")


def branch(corners: list[list[float]], id: str = "main", error: float = 0.0) -> Branch:
    return Branch(id, f"{id}:station", "scene-world", tuple(tuple(float(v) for v in c) for c in corners), INPUT, error)


def plan(scale: float, height: float = 0.0, reach: tuple[float, float] = (3.0, -3.0)) -> Rigid:
    return Rigid("plan", "page", "scene-world", ((1.0, 0.0, 0.0), (0.0, 0.0, 1.0)), scale, (0.0, height, 0.0), INPUT, reach=reach)


def test_stations_give_the_hand_worked_places() -> None:
    c = CASES["route"]
    b = branch(c["corners"])
    assert b.length == c["length"]
    for s in c["stations"]:
        place, segment, fraction = b.at(s["s"])
        assert (list(place), segment, fraction) == (s["place"], s["segment"], s["fraction"])
        found = b.stations(place, 0.0)
        assert [(f.s, f.segment, f.fraction) for f in found] == [(s["s"], segment, fraction)]
    for s in (-0.001, 7.001, math.nan):
        assert code(lambda s=s: b.at(s)) == "OFF_THE_ROUTE"  # type: ignore[misc]


def test_a_route_of_7_m_is_140_mm_long_along_its_bends_at_1_to_50() -> None:
    c = CASES["route"]
    drawn = draw(branch(c["corners"]), Chain([branch(c["corners"]), plan(c["printed"]["scale"])]), "page", 50.0)
    assert drawn.printed * 1000 == pytest.approx(c["printed"]["millimetres"])
    assert drawn.shorter == pytest.approx(0, abs=1e-12)
    assert all(close(p.at, want) for p, want in zip(drawn.corners, c["printed"]["corners"], strict=True))
    # Not the straight line from the first to the last corner, which would be 100 mm.
    assert math.dist(drawn.corners[0].at, drawn.corners[-1].at) == pytest.approx(0.1)


def test_a_plan_says_how_much_of_a_slope_it_does_not_show() -> None:
    ramp = branch([[0, 0, 0], [4, 3, 0]])
    drawn = draw(ramp, Chain([ramp, plan(50.0)]), "page", 50.0)
    assert [drawn.printed * 50, drawn.shorter] == pytest.approx([4, 1])
    assert drawn.corners[1].lost == {"page": pytest.approx(-3)}
    low = Chain([ramp, plan(50.0, reach=(1.0, -1.0))])
    assert code(lambda: draw(ramp, low, "page", 50.0)) == "OFF_THE_DRAWING"


def test_a_crossing_has_two_stations_and_nobody_picks_one() -> None:
    c = CASES["crossing"]
    b = branch(c["corners"])
    assert b.length == c["length"]
    place = tuple(float(v) for v in c["place"])
    assert [{"s": s.s, "segment": s.segment, "occurrence": s.occurrence} for s in b.stations(place, 0.0)] == c["stations"]
    chain = Chain([b])
    assert code(lambda: chain.carry(Point("scene-world", place), "main:station")) == "SEVERAL_STATIONS"
    assert chain.carry(Point("scene-world", (8.0, 0.0, 1.0)), "main:station").at == (9.0,)


def test_going_back_the_same_way_gives_both_times_and_the_turn_only_one() -> None:
    b = branch([[0, 0, 0], [4, 0, 0], [0, 0, 0]])
    assert [s.s for s in b.stations((1.0, 0.0, 0.0), 0.0)] == [1.0, 7.0]
    assert [s.s for s in b.stations((4.0, 0.0, 0.0), 0.0)] == [4.0]
    # The start is also the end of a closed walk.
    assert [s.s for s in b.stations((0.0, 0.0, 0.0), 0.0)] == [0.0, 8.0]


def test_uncertainty_can_reach_both_legs_without_reaching_the_turn() -> None:
    b = branch([[-3, 0, 0], [0, 0, 0], [0, 0, 3]])
    at = (-0.8, 0.0, 0.8)
    # Each leg is 0.8 m from the query. The shared corner is sqrt(1.28) m away.
    found = b.stations(at, 1.0)
    assert [s.s for s in found] == pytest.approx([2.2, 3.8])
    assert [s.occurrence for s in found] == [1, 2]
    assert code(lambda: b.back(Point("scene-world", at, 1.0))) == "SEVERAL_STATIONS"
    # Once the uncertainty reaches the corner, the station interval is connected.
    assert len(b.stations(at, 1.2)) == 1


def test_one_connected_interval_can_span_more_than_two_legs() -> None:
    b = branch([[-2, 0, 0], [-0.4, 0, 0], [0.4, 0, 0], [2, 0, 0]])
    assert [(s.s, s.segment, s.off) for s in b.stations((-0.5, 0.0, 0.0), 1.0)] == [(1.5, 0, 0.0)]


def test_branches_that_meet_each_have_their_own_station() -> None:
    a, b = branch([[0, 0, 0], [4, 0, 0]], "a"), branch([[2, 0, 0], [2, 0, 5]], "b")
    assert [(s.branch, s.s) for s in every_station([b, a], (2.0, 0.0, 0.0), 0.0)] == [("a", 2.0), ("b", 0.0)]


def test_a_place_beside_the_route_has_no_station() -> None:
    b = branch(CASES["route"]["corners"])
    assert code(lambda: b.back(Point("scene-world", (1.0, 0.0, 0.5)))) == "OFF_THE_ROUTE"
    near = b.back(Point("scene-world", (1.0, 0.0, 0.01), 0.02))
    assert near.at == (1.0,)
    assert 0.0173 < near.error <= 0.02


@pytest.mark.parametrize("corners", [[[0, 0, 0]], [[0, 0, 0], [0, 0, 0]], [[0, 0, 0], [math.inf, 0, 0]], [[0, 0, 0], [1, 1]]])
def test_a_route_that_is_none_is_refused(corners: list[list[float]]) -> None:
    assert code(lambda: branch(corners)) == "ROUTE_REFUSED"


def test_the_stated_error_holds_when_every_corner_is_off() -> None:
    r = random.Random(7)  # noqa: S311
    corners: list[list[float]] = [[0, 0, 0], [3, 0, 0], [3, 0, 4], [6, 1, 6]]

    def off(c: Place, by: float) -> Place:
        d = [r.gauss(0, 1) for _ in c]
        return tuple(v + by * w / math.hypot(*d) for v, w in zip(c, d, strict=True))

    told = branch(corners, error=0.01)
    for _ in range(3000):
        true = replace(told, corners=tuple(off(c, 0.01) for c in told.corners))
        s = r.uniform(0, min(told.length, true.length))
        got = told.forward(Point("main:station", (s,)))
        real = true.at(s)[0]
        assert math.dist(got.at, real) <= got.error
        back = told.back(Point("scene-world", real))
        assert abs(back.at[0] - s) <= back.error
