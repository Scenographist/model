from collections.abc import Callable
from fractions import Fraction as F

import pytest

from scenographist_ml.dimensions.timeline.clock import TICKS, Found, Grid, Stamps, TimeMap, whole
from scenographist_ml.dimensions.timeline.report import load
from scenographist_ml.errors import Refusal
from scenographist_ml.evaluation.cue_time import Rate, exact


def code(what: Callable[[], object]) -> str:
    with pytest.raises(Refusal) as e:
        what()
    return e.value.code


@pytest.mark.parametrize("c", load("clock.v1.json")["rates"], ids=lambda c: f"{c['num']}-{c['den']}-{c['at']}")
def test_the_hand_worked_frames(c: dict) -> None:  # type: ignore[type-arg]
    grid = Grid(Rate(c["num"], c["den"]))
    assert grid.locate(exact(c["at"])) == Found(c["index"], exact(c["since"]))


def test_a_boundary_belongs_to_the_frame_that_begins() -> None:
    grid = Grid(Rate(30000, 1001))
    for i in (1, 17, 53946):
        at = grid.start(i)
        assert (grid.locate(at), grid.locate(at - F(1, 10**12)).index) == (Found(i, F(0)), i - 1)
        assert grid.exact(at) == i
        half = at + grid.rate.each / 2
        assert grid.nearest(half) == (i + 1, grid.rate.each / 2)
        assert grid.nearest(half - F(1, 10**12))[0] == i
        assert code(lambda half=half: grid.exact(half)) == "NOT_WHOLE"  # type: ignore[misc]


@pytest.mark.parametrize(("num", "den"), [(24000, 1001), (30000, 1001), (25, 1), (60000, 1001)])
def test_nothing_adds_up_over_hours(num: int, den: int) -> None:
    both = {v: TimeMap(Grid(Rate(num, den)), Grid(Rate(48000, 1)), v) for v in (TICKS, 48_000)}
    for i in (0, 1, 1000, 107_892, 10_000_000):
        assert both[TICKS].tick(both[TICKS].frames.start(i))[1] == 0
        # The second clock can't hold every frame, and says by how much. It is never more than half a tick, however late.
        assert abs(both[48_000].tick(both[48_000].frames.start(i))[1]) <= F(1, 2)


def test_an_offset_stays_in_the_map() -> None:
    at = TimeMap(Grid(Rate(25, 1), F(2)), Grid(Rate(48000, 1), F(1, 10)))
    assert at.read(12 * TICKS) == {
        "tick": 12 * TICKS, "seconds": "12", "frame": 250, "afterFrame": "0", "sample": 571200, "afterSample": "0",
    }  # fmt: skip
    assert at.digest != TimeMap(Grid(Rate(25, 1)), Grid(Rate(48000, 1), F(1, 10))).digest
    assert code(lambda: at.read(TICKS)) == "OUT_OF_RANGE"
    assert code(lambda: TimeMap(at.frames, at.samples, 90_000)) == "CLOCK_UNKNOWN"


def test_a_recording_without_a_steady_rate() -> None:
    marks = Stamps(F(1, 90_000), (0, 3000, 9000, 9001), 12_000)
    assert [marks.locate(F(t, 90_000)).index for t in (0, 2999, 3000, 8999, 9000, 9001, 11_999)] == [0, 0, 1, 1, 2, 3, 3]
    assert marks.locate(F(4500, 90_000)).since == F(1500, 90_000)
    assert code(lambda: marks.locate(F(12_000, 90_000))) == "OUT_OF_RANGE"
    assert code(lambda: Stamps(F(1, 90_000), (0, 0), 5)) == code(lambda: Stamps(F(1), (0, 5), 5)) == "STAMPS_REFUSED"


def test_a_time_between_two_ticks_goes_to_the_next_one() -> None:
    assert [whole(F(n, 10), 10) for n in (0, 1, 2)] == [0, 1, 2]
    assert whole(F(1, 3), 10) == 4
