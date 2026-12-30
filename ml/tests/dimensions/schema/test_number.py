"""The same cases as `native/crates/sceno-types/tests/quantity.rs`."""

from collections.abc import Callable
from fractions import Fraction
from typing import Any

import pytest

from scenographist_ml.dimensions.schema.number import UNITS, convert, kept_in, number, per_pixel, seconds, ticks, written
from scenographist_ml.dimensions.schema.report import load
from scenographist_ml.errors import Refusal

CASES = load("cases.v1.json")


def code(what: Callable[[], object]) -> str:
    with pytest.raises(Refusal) as e:
        what()
    return e.value.code


@pytest.mark.parametrize("c", CASES["convert"], ids=lambda c: f"{c['value']}{c['unit']}-{c['to']}")
def test_units_give_the_hand_worked_answers(c: dict[str, str]) -> None:
    assert written(convert(number(c["value"]), c["unit"], c["to"])) == c["gives"]


@pytest.mark.parametrize("c", CASES["refused"], ids=lambda c: f"{c['value']}{c['unit']}-{c['to']}")
def test_a_unit_never_turns_into_one_of_another_kind(c: dict[str, str]) -> None:
    assert code(lambda: convert(number(c["value"]), c["unit"], c["to"])) == c["code"]


def test_clocks_give_the_hand_worked_answers() -> None:
    for c in CASES["clocks"]:
        at, rate, time = (number(c[k]) for k in ("ticks", "perSecond", "seconds"))
        assert (seconds(at, rate), ticks(time, rate)) == (time, at)
    for c in CASES["clocksRefused"]:
        assert code(lambda c=c: ticks(number(c["seconds"]), number(c["perSecond"]))) == c["code"]  # type: ignore[misc]
    assert code(lambda: seconds(Fraction(1, 2), Fraction(48000))) == "NOT_WHOLE"


def test_a_pixel_covers_the_paper_that_its_resolution_says() -> None:
    assert written(per_pixel(Fraction(300))) == "127/1500000"
    assert code(lambda: per_pixel(Fraction(0))) == "SCALE_REFUSED"


@pytest.mark.parametrize("value", [1, 1.5, float("nan"), True, None, ["1"]])
def test_a_json_number_is_refused_because_it_was_rounded_already(value: Any) -> None:
    assert code(lambda: number(value)) == "NUMBER_NOT_TEXT"


def test_every_pair_of_units_goes_there_and_back_or_is_refused() -> None:
    x = Fraction(5)
    for a in UNITS:
        for b in UNITS:
            if kept_in(a) == kept_in(b):
                back = convert(convert(x, a, b), b, a)
                assert back == x if "rad" not in (a, b) else abs(back - x) < Fraction(1, 10**10)
            else:
                assert code(lambda a=a, b=b: convert(x, a, b)) in ("UNIT_MISMATCH", "SCALE_NEEDED", "CLOCK_NEEDED")  # type: ignore[misc]
