"""Exact numbers with a unit. `native/crates/sceno-types/src/quantity.rs` follows the same rules, and both run
`contracts/experience/dimensions/schema/cases.v1.json`.

Numbers are text, `-1.25` or `127/5000`, because a JSON number has already been rounded once. Lengths are kept in metres, areas in
square metres, angles in degrees and times in seconds. A unit never turns into one of another kind: a pixel needs the scale of its
image, and a tick the rate of its clock.
"""

import re
from fractions import Fraction
from typing import Literal, get_args

from ...errors import Refusal, need

type Unit = Literal[
    "m", "cm", "mm", "in", "ft", "m2", "cm2", "mm2", "in2", "ft2", "deg", "rad", "s", "ms", "min", "tick", "sample", "px", "count", "step", "one"
]  # fmt: skip
UNITS: tuple[Unit, ...] = get_args(Unit.__value__)
#: Above and below the line. Two such numbers can be multiplied or added in 128 bits, so Rust gives the same answers.
LIMIT = 10**18
_INCH, _FOOT = Fraction(254, 10_000), Fraction(3048, 10_000)
#: Unit to the unit it is kept in, and how many of those it is.
_KEPT: dict[str, tuple[str, Fraction]] = {
    "m": ("m", Fraction(1)), "cm": ("m", Fraction(1, 100)), "mm": ("m", Fraction(1, 1000)), "in": ("m", _INCH), "ft": ("m", _FOOT),
    "m2": ("m2", Fraction(1)), "cm2": ("m2", Fraction(1, 10_000)), "mm2": ("m2", Fraction(1, 1_000_000)),
    "in2": ("m2", _INCH**2), "ft2": ("m2", _FOOT**2),
    "s": ("s", Fraction(1)), "ms": ("s", Fraction(1, 1000)), "min": ("s", Fraction(60)),
    "deg": ("deg", Fraction(1)),
    **{u: (u, Fraction(1)) for u in ("tick", "sample", "px", "count", "step", "one")},
}  # fmt: skip
#: Whole by nature. Half a tick is not a time, and half a pixel is a place between two.
WHOLE = frozenset({"tick", "sample", "count", "step"})
#: Within 3e-20 of pi. Radians are the only unit without an exact ratio, so they are rounded to 1e-12.
_PI = Fraction(21_053_343_141, 6_701_487_259)
_ROUND = 10**12
_TEXT = re.compile(r"-?(?:0|[1-9]\d{0,17})(?:\.\d{1,18}|/[1-9]\d{0,18})?")


def bounded(value: Fraction) -> Fraction:
    need(abs(value.numerator) <= LIMIT and value.denominator <= LIMIT, "NUMBER_TOO_LONG", "more digits than can be carried exactly")
    return value


def number(text: object) -> Fraction:
    need(isinstance(text, str), "NUMBER_NOT_TEXT", "a number has to be text, so that nothing rounds it on the way")
    need(isinstance(text, str) and _TEXT.fullmatch(text), "NUMBER_REFUSED", "not a plain decimal or a fraction")
    return bounded(Fraction(str(text)))


def written(value: Fraction) -> str:
    """The one way to write it: a whole number or a fraction in lowest terms."""
    return str(bounded(value))


def kept_in(unit: str) -> str:
    """The unit in which such a value is kept."""
    need(unit in UNITS, "UNIT_UNKNOWN", "not a unit of this contract")
    return "deg" if unit == "rad" else _KEPT[unit][0]


def convert(value: Fraction, unit: str, to: str) -> Fraction:
    """The same amount in another unit of its kind. Exact, except from or to radians: those are rounded to 1e-12, half to even."""
    a, b = kept_in(unit), kept_in(to)
    if a != b:
        both = {a, b}
        need("px" not in both, "SCALE_NEEDED", "a pixel is no length until the scale of its image is known")
        need(not both & {"tick", "sample"} or not both <= {"tick", "sample", "s"}, "CLOCK_NEEDED", "a tick or a sample needs the rate of its clock")
        raise Refusal("UNIT_MISMATCH", f"{unit} and {to} measure different things")
    need(unit not in WHOLE or value.denominator == 1, "NOT_WHOLE", f"a {unit} can't be divided")
    if unit == to:
        return bounded(value)
    if "rad" in (unit, to):
        exact = value * 180 / _PI if unit == "rad" else value * _PI / 180
        return bounded(Fraction(round(exact * _ROUND), _ROUND))
    return bounded(value * _KEPT[unit][1] / _KEPT[to][1])


def seconds(ticks: Fraction, per_second: Fraction) -> Fraction:
    need(ticks.denominator == 1, "NOT_WHOLE", "a tick can't be divided")
    need(per_second > 0, "RATE_REFUSED", "a clock has to run forward")
    return bounded(ticks / per_second)


def ticks(time: Fraction, per_second: Fraction) -> Fraction:
    """Refuses a time between two ticks. Whoever wants the nearest one has to say so."""
    need(per_second > 0, "RATE_REFUSED", "a clock has to run forward")
    need((at := time * per_second).denominator == 1, "NOT_WHOLE", "the time falls between two ticks")
    return bounded(at)


def per_pixel(dots_per_inch: Fraction) -> Fraction:
    """Metres of paper that one pixel covers. Paper, not the room: the scale of the drawing comes after it."""
    need(dots_per_inch > 0, "SCALE_REFUSED", "a resolution has to be more than nothing")
    return bounded(_INCH / dots_per_inch)
