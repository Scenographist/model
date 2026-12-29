import math
from fractions import Fraction as F

import pytest

from scenographist_ml.dimensions.projection.route import Branch
from scenographist_ml.dimensions.timeline.clock import TICKS as S
from scenographist_ml.dimensions.timeline.moment import P3, Thing, Visitor, Wall, pose, sees, sight
from scenographist_ml.dimensions.timeline.recording import recording
from scenographist_ml.dimensions.timeline.score import read
from scenographist_ml.dimensions.timeline.walk import Walk

from .test_clock import code
from .test_show import told, walk

THINGS = {
    "partition": Thing("partition", (5.0, 1.5, 0.0)),
    "plinth": Thing("plinth", (3.0, 0.5, 2.0)),
    "vase": Thing("vase", (3.0, 1.2, 2.0), holder="plinth"),
    "spot": Thing("spot", (3.0, 3.0, 2.0)),
}
ENTER = {"id": "in", "at": 5, "kind": "visitor", "zones": ["inner"]}
WALL = Wall("w", (0.0, 1.0), (4.0, 1.0), 2.0)


def test_what_stands_on_something_goes_along() -> None:
    show = told(ENTER).at(6 * S)
    assert pose(show, THINGS, "plinth").position == (4.5, 0.5, 2.0)
    assert pose(show, THINGS, "vase").position == (4.5, 1.2, 2.0)
    assert pose(show, THINGS, "partition").visible is False
    assert pose(show, THINGS, "spot").level == pytest.approx(0.6)
    assert (pose(told().at(3 * S), THINGS, "partition").visible, pose(show, THINGS, "vase").level) == (True, None)
    assert code(lambda: pose(show, THINGS, "nobody")) == "OBJECT_UNKNOWN"


def test_a_turn_takes_along_what_is_held() -> None:
    track = {"id": "t", "target": {"kind": "object", "id": "table"}, "param": "turn", "base": 90}
    score = {"version": 1, "frameRate": {"num": 25, "den": 1}, "durationTicks": S, "loop": None, "tracks": [track], "cues": []}
    show = recording(read({"schema": "scenographist.timeline/v1", "score": score}), []).at(0)
    held = pose(show, {"table": Thing("table", (1.0, 0.0, 1.0)), "cup": Thing("cup", (2.0, 1.0, 1.0), 10.0, holder="table")}, "cup")
    # A quarter to the left takes what was at +x to -z.
    assert held.position == pytest.approx((1.0, 1.0, 0.0))
    assert held.turn == 100


@pytest.mark.parametrize(
    ("eye", "to", "want"),
    [
        ((2.0, 1.6, 0.0), (2.0, 1.0, 2.0), "hidden"),
        ((2.0, 1.6, 0.0), (2.0, 3.0, 2.0), "clear"),
        ((5.0, 1.6, 0.0), (5.0, 1.0, 2.0), "clear"),
        ((2.0, 1.6, 0.0), (2.0, 1.0, 0.5), "clear"),
        ((4.0, 1.6, 0.0), (4.0, 1.0, 2.0), "unresolved"),
        ((2.0, 2.0, 0.0), (2.0, 2.0, 2.0), "unresolved"),
        ((2.0, 1.6, 0.0), (2.0, 1.0, 1.0), "unresolved"),
        ((-1.0, 1.6, 1.0), (5.0, 1.0, 1.0), "unresolved"),
        ((5.0, 1.6, 1.0), (6.0, 1.0, 1.0), "clear"),
    ],
)
def test_a_wall_hides_and_an_edge_leaves_it_open(eye: P3, to: P3, want: str) -> None:
    assert sees(eye, to, [WALL], 0.01) == sees(to, eye, [WALL], 0.01) == (want, "" if want == "clear" else "w")


def test_what_a_visitor_can_see_from_where_they_stand() -> None:
    branch = Branch("main", "main:station", "scene-world", ((0.0, 0.0, 0.0), (6.0, 0.0, 0.0)), "sha256:" + "0" * 64)
    who = Visitor(walk((0, 0), (5, 2), (30, 2), (32, 6)), branch, 1.6)
    show = told(ENTER).at(6 * S)
    # At second 6 they stand at 2 m, and the vase is behind the wall at (4.5, 1.2, 2).
    seen = sight(show, THINGS, "vase", who, [WALL], error=0.01)
    assert (seen.status, seen.why, seen.eye) == ("hidden", "w", (2.0, 1.6, 0.0))
    assert seen.metres == pytest.approx(math.dist((2, 1.6, 0), (4.5, 1.2, 2)))
    assert sight(show, THINGS, "partition", who, [], error=0.01).status == "off"
    later = sight(told(ENTER).at(32 * S), THINGS, "vase", who, [WALL], error=0.01)
    assert (later.status, later.eye) == ("clear", (6.0, 1.6, 0.0))
    assert code(lambda: sight(told().at(33 * S), THINGS, "vase", who, [], error=0.01)) == "MOTION_NEEDED"
    other = Visitor(Walk("w", "side", who.walk.marks), branch, 1.6)
    assert code(lambda: other.eye(F(1))) == "WRONG_FRAME"


def test_a_walk_gives_exact_crossings() -> None:
    zones = {"a": (F(0), F(2)), "b": (F(2), F(5))}
    # Through both, stands on the edge, and back. On the edge the visitor is in both.
    got = [(e.at, e.zones) for e in walk((0, 0), (4, 4), (7, 4), (8, 2), (9, 2), (12, 3)).events(zones)]
    assert got == [(0, ("a",)), (2 * S, ("a", "b")), (2 * S + 1, ("b",)), (8 * S, ("a", "b")), (9 * S + 1, ("b",))]
    # 3/7 of a second is a whole tick. A little farther it isn't, and the first tick inside counts.
    assert [e.at for e in walk((0, 0), (3, 7)).events({"z": (F(1), F(1000))})] == [0, 3 * S // 7]
    assert [e.at for e in walk((0, 0), (11, 26)).events({"z": (F(1), F(1000))})] == [0, 11 * S // 26 + 1]
    # Only touching the edge is a visit, and a short one.
    assert [(e.at, e.zones) for e in walk((0, 0), (1, 1), (2, 0)).events({"z": (F(1), F(3))})] == [(0, ()), (S, ("z",)), (S + 1, ())]


def test_the_length_of_a_route_gives_no_speed() -> None:
    w = walk((2, 0), (4, 6))
    assert w.station(F(3)) == 3
    for t in (1, 5):
        assert code(lambda t=t: w.station(F(t))) == "MOTION_NEEDED"  # type: ignore[misc]
    assert code(lambda: walk((0, 0))) == code(lambda: walk((0, 0), (0, 3))) == "WALK_REFUSED"
