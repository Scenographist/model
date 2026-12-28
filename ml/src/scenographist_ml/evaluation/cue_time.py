"""Show time as exact fractions, for the check of cue proposals (#342).

Written apart from the product's `shared/playback/ticks.ts` and from the Rust crate `sceno-temporal`, so that the three
can be compared. Nothing here is a float, and nothing is rounded without saying so.
"""

import re
from collections.abc import Mapping
from dataclasses import dataclass, field
from fractions import Fraction
from math import isqrt

from ..errors import Refusal, need

#: The clocks of the product's two score versions, by the ticks in a second.
CLOCKS: Mapping[int, int] = {1: 705_600_000, 2: 48_000}
MAX_TICK = (2**53 - 1) // 2
#: What a time may be given in, by the seconds in one. Frames, samples and ticks also need a rate.
SECONDS: Mapping[str, int] = {"s": 1, "min": 60}
_NUMBER = re.compile(r"-?\d{1,15}(\.\d{1,12})?(/[1-9]\d{0,8})?")


def exact(value: object) -> Fraction:
    """A whole number, or text such as `12.5` or `1001/30000`. A float is refused: nobody can say which time it meant."""
    if isinstance(value, str) and _NUMBER.fullmatch(value):
        top, _, bottom = value.partition("/")
        return Fraction(top) / int(bottom or 1)
    if isinstance(value, int) and not isinstance(value, bool):
        return Fraction(value)
    raise Refusal("TIME_REFUSED", "a time is a whole number or text with a decimal number or a fraction")


def text(value: Fraction) -> str:
    """The shortest exact text: decimal where it ends, a fraction where it does not."""
    top, bottom, twos, fives = value.numerator, value.denominator, 0, 0
    while bottom % 2 == 0:
        bottom, twos = bottom // 2, twos + 1
    while bottom % 5 == 0:
        bottom, fives = bottom // 5, fives + 1
    places = max(twos, fives)
    if bottom != 1 or places > 12:
        return f"{top}/{value.denominator}"
    digits = str(abs(top) * 10**places // value.denominator).rjust(places + 1, "0")
    whole, part = (digits[:-places], digits[-places:]) if places else (digits, "")
    return ("-" if top < 0 else "") + whole + (f".{part}" if part else "")


@dataclass(frozen=True, slots=True)
class Rate:
    """`num` frames or samples every `den` seconds."""

    num: int
    den: int

    def __post_init__(self) -> None:
        need(
            all(type(v) is int and 1 <= v <= 1_000_000 for v in (self.num, self.den)),
            "RATE_REFUSED",
            "a rate is two whole numbers from 1 to 1,000,000",
        )

    @property
    def each(self) -> Fraction:
        """Seconds of one frame or sample."""
        return Fraction(self.den, self.num)


def timecode(seconds: Fraction, rate: Rate) -> tuple[str, bool]:
    """The product's HH:MM:SS:FF, without dropped frames, and whether that frame starts on this very time."""
    frames = seconds / rate.each
    frame, fps = frames.numerator // frames.denominator, -(-rate.num // rate.den)
    total = frame // fps
    return f"{total // 3600:02}:{total // 60 % 60:02}:{total % 60:02}:{frame % fps:02}", frames.denominator == 1


def root(square: Fraction, places: int = 15) -> tuple[Fraction, Fraction]:
    """Two fractions that enclose the square root, equal when it is exact."""
    top, bottom = isqrt(square.numerator), isqrt(square.denominator)
    if top * top == square.numerator and bottom * bottom == square.denominator:
        return Fraction(top, bottom), Fraction(top, bottom)
    scale = 10**places
    low = isqrt(square.numerator * scale * scale // square.denominator)
    return Fraction(low, scale), Fraction(low + 1, scale)


type Span = tuple[Fraction, Fraction]


@dataclass(frozen=True, slots=True)
class Moment:
    """Seconds of show time, plus what is not known exactly. Each doubt has a name, so that it cancels between two
    moments that share it: a light that waits for a visitor is late by just as much as the visitor."""

    at: Fraction
    doubts: Mapping[str, Span] = field(default_factory=dict)

    def later(self, seconds: Fraction, doubts: Mapping[str, Span] | None = None) -> "Moment":
        return Moment(self.at + seconds, {**self.doubts, **(doubts or {})})

    @property
    def span(self) -> Span:
        return self.at + sum((d[0] for d in self.doubts.values()), Fraction(0)), self.at + sum((d[1] for d in self.doubts.values()), Fraction(0))


def between(first: Moment, second: Moment) -> Span:
    """The least and the most that `second` can be after `first`."""
    mine = Moment(second.at, {k: d for k, d in second.doubts.items() if k not in first.doubts}).span
    other = Moment(first.at, {k: d for k, d in first.doubts.items() if k not in second.doubts}).span
    return mine[0] - other[1], mine[1] - other[0]
