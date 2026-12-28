# ruff: noqa: E501 - lists of units and number words, not code
"""Lengths and times as people write them, exactly. No float takes part.

What can be read in two ways keeps both readings. Choosing one is not done here.
"""

import re
from collections.abc import Callable, Mapping
from dataclasses import dataclass
from fractions import Fraction
from functools import cache
from typing import Literal

from .words import fold

type Kind = Literal["length", "time"]
type Problem = Literal["NUMBER_UNCLEAR", "UNIT_MISSING", "UNIT_UNSUPPORTED", "TIME_UNCLEAR", "ANGLE_OR_SHARE"]

#: Unit to its exact size in metres or seconds. 1 inch is 25.4 mm by definition.
SIZES: Mapping[str, tuple[Kind, Fraction]] = {
    "mm": ("length", Fraction(1, 1000)), "cm": ("length", Fraction(1, 100)), "dm": ("length", Fraction(1, 10)), "m": ("length", Fraction(1)),
    "in": ("length", Fraction(254, 10000)), "ft": ("length", Fraction(3048, 10000)), "yd": ("length", Fraction(9144, 10000)),
    "ms": ("time", Fraction(1, 1000)), "s": ("time", Fraction(1)), "min": ("time", Fraction(60)),
}  # fmt: skip
_COMMON = {"mm": "mm", "cm": "cm", "dm": "dm", "m": "m", "ms": "ms", "s": "s|sec|sek", "min": "min|mins"}
_UNITS: Mapping[str, Mapping[str, str]] = {
    "en": {"mm": "millimetres?|millimeters?", "cm": "centimetres?|centimeters?|cms", "m": "metres?|meters?", "in": r"inch(?:es)?|in(?!\s+(?:the|a|an|its|my|world|front|this|that|shot|frame)\b)|\"",
           "ft": "ft|feet|foot|'(?!s)", "yd": "yards?|yd", "ms": "milliseconds?", "s": "seconds?|secs", "min": "minutes?"},
    "fr": {"mm": "millimetres?", "cm": "centimetres?", "m": "metres?", "in": "pouces?", "ft": "pieds?", "ms": "millisecondes?", "s": "secondes?", "min": "minutes?"},
    "de": {"mm": "millimetern?", "cm": "zentimetern?", "m": "metern?|metern", "in": "zoll", "ft": "fuß", "ms": "millisekunden?", "s": "sekunden?", "min": "minuten?"},
}  # fmt: skip
#: Measures that exist and that are not read here. Saying so is better than "missing unit".
_OTHER = {
    "en": "km|kilometres?|kilometers?|miles?|steps?|paces?|frames?|beats?|bars?|hours?|h|days?|px|pixels?|units?",
    "fr": "km|kilometres?|images?|heures?|h|temps|pixels?",
    "de": "km|kilometern?|schritte?|bilder|stunden?|std|takte?|pixel",
}  # fmt: skip
_SHARES = r"degrees?|degres?|grad|°|%|percent|prozent|pour cent"
_NUMBERS: Mapping[str, Mapping[str, Fraction]] = {
    "en": {w: Fraction(n) for n, ws in enumerate(["", "a|an|one", *"two three four five six seven eight nine ten eleven twelve".split()]) for w in ws.split("|") if w}
    | {"half a": Fraction(1, 2), "half an": Fraction(1, 2), "a half": Fraction(1, 2), "one and a half": Fraction(3, 2), "two and a half": Fraction(5, 2),
       "a quarter of a": Fraction(1, 4), "quarter of a": Fraction(1, 4), "three quarters of a": Fraction(3, 4)},
    "fr": {w: Fraction(n) for n, ws in enumerate(["", "un|une", *"deux trois quatre cinq six sept huit neuf dix onze douze".split()]) for w in ws.split("|") if w}
    | {"un demi": Fraction(1, 2), "un demi-": Fraction(1, 2), "une demi-": Fraction(1, 2), "un quart de": Fraction(1, 4)},
    "de": {w: Fraction(n) for n, ws in enumerate(["", "ein|eine|einen|einem|einer", *"zwei drei vier funf sechs sieben acht neun zehn elf zwolf".split()]) for w in ws.split("|") if w}
    | {"einen halben": Fraction(1, 2), "ein halber": Fraction(1, 2), "einem halben": Fraction(1, 2), "eine halbe": Fraction(1, 2), "einer halben": Fraction(1, 2),
       "anderthalb": Fraction(3, 2), "eineinhalb": Fraction(3, 2), "zweieinhalb": Fraction(5, 2)},
}  # fmt: skip
#: After a unit in words: "a metre and a half".
_AND_HALF = {"en": r"\s+and a half", "fr": r"\s+et demie?", "de": r"(?!)"}
_VULGAR = {"½": Fraction(1, 2), "¼": Fraction(1, 4), "¾": Fraction(3, 4)}


@dataclass(frozen=True, slots=True)
class Quantity:
    #: Metres or seconds.
    value: Fraction
    kind: Kind
    unit: str
    original: str
    start: int
    end: int


@dataclass(frozen=True, slots=True)
class Found:
    """One amount in a text. Exactly one reading and no problem means that it is clear."""

    start: int
    end: int
    readings: tuple[Quantity, ...]
    problem: Problem | None = None
    #: "1:15" is a point in time and not a length of time.
    clock: bool = False


def read_number(raw: str) -> tuple[Fraction, ...]:
    """Every value that these digits can have. None if they are no number.

    One mark with exactly three digits behind it can be a decimal mark or a mark for thousands: it depends on where the
    writer comes from, and not on the language of the sentence. In "0,125" it can only be the first.
    """
    t = raw.strip()
    if m := re.fullmatch(r"(?:(\d+)\s*)?([½¼¾])", t):
        return (Fraction(m[1] or 0) + _VULGAR[m[2]],)
    if m := re.fullmatch(r"(?:(\d+)\s+)?(\d+)/(\d+)", t):
        return (Fraction(m[1] or 0) + Fraction(int(m[2]), int(m[3])),) if int(m[3]) else ()
    if re.fullmatch(r"\d+", t):
        return (Fraction(t),)
    if m := re.fullmatch(r"(\d*)[.,](\d+)", t):
        decimal = Fraction(f"{m[1] or 0}.{m[2]}")
        if len(m[2]) == 3 and 1 <= len(m[1]) <= 3 and m[1][0] != "0":
            return decimal, Fraction(m[1] + m[2])
        return (decimal,)
    if m := re.fullmatch(r"(\d{1,3}) (\d{3})", t):
        # "camera 1 200 mm" has two numbers, "1 200 mm" has one.
        return Fraction(m[1] + m[2]), Fraction(m[2])
    for mark, point in ((",", "."), (".", ","), (" ", ","), (" ", ".")):
        if re.fullmatch(rf"\d{{1,3}}(?:{re.escape(mark)}\d{{3}})+(?:{re.escape(point)}\d+)?", t):
            return (Fraction(t.replace(mark, "").replace(point, ".")),)
    return ()


_DIGITS = r"(?:\d+\s+\d+/\d+|\d+/\d+|\d*\s?[½¼¾]|\d{1,3}(?: \d{3})+(?![\d.])(?:,\d+)?|\d+(?:[.,]\d+)*|(?<![\w])[.,]\d+)"


@cache
def _patterns(locale: str) -> tuple[re.Pattern[str], re.Pattern[str], re.Pattern[str], re.Pattern[str]]:
    words = "|".join(sorted((re.escape(w).replace(r"\ ", r"\s+") for w in _NUMBERS[locale]), key=len, reverse=True))
    units = []
    for name in ("mm", "cm", "dm", "ms", "min", "m", "s", "in", "ft", "yd"):
        both = "|".join(x for x in (_COMMON.get(name), _UNITS[locale].get(name)) if x)
        if both:
            units.append(f"(?P<{name}>{both})")
    # A quote sign and a degree sign end a unit by themselves.
    unit = rf"(?:{'|'.join(units)})(?:(?<=['\"])|(?!\w))"
    amount = re.compile(rf"(?P<sign>(?<![\w)])[+-]\s?)?(?P<digits>{_DIGITS})")
    return (
        amount,
        re.compile(rf"\s*{unit}(?P<half>{_AND_HALF[locale]})?"),
        re.compile(rf"(?<!\w)(?P<word>{words})(?=(?:\s+|(?<=[-']))(?:{unit}))", 0),
        re.compile(rf"\s*(?:(?P<share>{_SHARES})|(?P<other>{_OTHER[locale]}))(?!\w)"),
    )


def _unit(m: re.Match[str]) -> str:
    return next(k for k, v in m.groupdict().items() if v is not None and k != "half")


def read_quantities(text: str, locale: str, taken: Callable[[int], bool] = lambda _: False) -> list[Found]:
    """Every amount in the text. `taken` says which places already belong to something else, such as "Camera 2"."""
    t = fold(text)
    amount, unit, word, other = _patterns(locale)
    out: list[Found] = []
    at = 0
    while at < len(t):
        if taken(at):
            at += 1
            continue
        if m := re.compile(r"(?<![\w:])(\d{1,3}):(\d{2})(?::(\d{2}))?(?:[.,](\d{1,3}))?(?:\s*(?:min|uhr|h)\b)?(?![\w:])").match(t, at):
            out.append(_clock(text, m))
            at = m.end()
            continue
        if m := word.match(t, at):
            u = unit.match(t, m.end())
            assert u is not None  # noqa: S101 - the pattern looked ahead
            value = _NUMBERS[locale][re.sub(r"\s+", " ", m["word"])]
            out.append(_joined(text, t, locale, u, [value], start=at, taken=taken))
            at = out[-1].end
            continue
        m = amount.match(t, at)
        if m is None or (at and t[at - 1].isalnum()):
            at += 1
            continue
        values = read_number(m["digits"])
        sign = -1 if (m["sign"] or "").strip() == "-" else 1
        u = unit.match(t, m.end())
        # "1-2 m" is a range, and nobody has said which end counts.
        if u is None and (r := re.compile(rf"\s?-\s?({_DIGITS})").match(t, m.end())) and (u := unit.match(t, r.end())):
            both = [*values, *read_number(r[1])]
            out.append(Found(at, u.end(), _readings(text, at, u.end(), _unit(u), both), "NUMBER_UNCLEAR"))
            at = u.end()
            continue
        if u is None:
            o = other.match(t, m.end())
            end = o.end() if o else m.end()
            out.append(Found(at, end, (), ("ANGLE_OR_SHARE" if o["share"] else "UNIT_UNSUPPORTED") if o else "UNIT_MISSING"))
            at = end
            continue
        if not values:
            out.append(Found(at, u.end(), (), "NUMBER_UNCLEAR"))
            at = u.end()
            continue
        out.append(_joined(text, t, locale, u, [sign * v for v in values], start=at, taken=taken))
        at = out[-1].end
    return out


def _readings(text: str, start: int, end: int, unit: str, values: list[Fraction]) -> tuple[Quantity, ...]:
    kind, size = SIZES[unit]
    return tuple(Quantity(v * size, kind, unit, text[start:end], start, end) for v in dict.fromkeys(values))


def _joined(text: str, t: str, locale: str, u: re.Match[str], values: list[Fraction], *, start: int, taken: Callable[[int], bool]) -> Found:
    """An amount with its unit, and with the smaller units behind it: 1 m 20 cm, 1 min 30 s, 5 ft 6 in."""
    name, end = _unit(u), u.end()
    kind, size = SIZES[name]
    total = [v * size for v in values]
    if u["half"]:
        total = [v + size / 2 for v in total]
    amount, unit, _, _ = _patterns(locale)
    last = size
    sign = -1 if values[0] < 0 else 1
    while len(total) == 1 and not u["half"]:
        gap = re.compile(r"\s*").match(t, end)
        m = amount.match(t, gap.end() if gap else end)
        if m is None or m["sign"] or taken(m.start()):
            break
        more, part = read_number(m["digits"]), unit.match(t, m.end())
        if part is None:
            # "1 m 20" is 1.20 m in French and German.
            if (
                locale != "en"
                and name == "m"
                and re.fullmatch(r"\d\d", m["digits"])
                and total[0].denominator == 1
                and not re.match(r"\s*\d", t[m.end() :])
            ):
                total, end = [total[0] + sign * Fraction(int(m["digits"]), 100)], m.end()
            break
        small_kind, small = SIZES[_unit(part)]
        if small_kind != kind or small >= last or len(more) != 1 or more[0] * small >= last:
            break
        total, end, last = [total[0] + sign * more[0] * small], part.end(), small
    found = tuple(Quantity(v, kind, name, text[start:end], start, end) for v in dict.fromkeys(total))
    return Found(start, end, found, "NUMBER_UNCLEAR" if len(found) > 1 else None)


def _clock(text: str, m: re.Match[str]) -> Found:
    """1:30 is one minute and a half. With a third part it may be hours, or frames, so somebody has to say."""
    first, second, third = int(m[1]), int(m[2]), m[3]
    part = Fraction(f"0.{m[4]}") if m[4] else Fraction(0)
    if second >= 60 or (third and int(third) >= 60):
        return Found(m.start(), m.end(), (), "TIME_UNCLEAR", True)
    value = first * 60 + second + part if third is None else first * 3600 + second * 60 + int(third) + part
    q = Quantity(Fraction(value), "time", "min" if third is None else "h", text[m.start() : m.end()], m.start(), m.end())
    return Found(m.start(), m.end(), (q,), "TIME_UNCLEAR" if third else None, True)
