"""Reads amounts exactly, as fractions of a metre, a second or a degree. Nothing is guessed: a number without a unit, and one
that can be read in two ways, are problems and not numbers. The rules for commas and points are those of the product
(`shared/spatial-meaning.ts`): in French `1,5` is one and a half and `1.200` can be read in two ways, in English `1,200` can."""

import re
from dataclasses import dataclass
from fractions import Fraction
from typing import Literal

from .words import Locale

type Kind = Literal["length", "time", "angle"]
type Problem = Literal["missing-unit", "ambiguous-number", "mixed-units"]
FOOT, INCH = Fraction(3048, 10_000), Fraction(254, 10_000)
_UNITS: tuple[tuple[Kind, Fraction, str], ...] = (
    ("length", Fraction(1, 1000), "mm|millimetres?|millimeters?"), ("length", Fraction(1, 100), "cm|centimetres?|centimeters?"),
    ("time", Fraction(1, 1000), "ms|milliseconds?|millisecondes?"), ("time", Fraction(60), "min|mins|minutes?|mn"),
    ("length", Fraction(1), "m|metres?|meters?"), ("length", FOOT, "ft|feet|foot|pieds?|'"), 
    ("length", INCH, "inch|inches|pouces?|\"|in(?=$|[.,;)]| (?:to|left|right|from|of|clear|between|and"
     "|stage|house|up|down|closer|along|toward|towards|away|further|higher|lower|upstage|downstage)\\b)"),
    ("time", Fraction(1), "s(?!')|sec|secs|seconds?|secondes?"), ("angle", Fraction(1), "°|deg|degrees?|degres?"),
)  # fmt: skip
_UNIT = "|".join(f"(?P<u{i}>{words})" for i, (_, _, words) in enumerate(_UNITS))
_DIGITS = r"\d+(?:[.,]\d+)*"
_NUMBER = re.compile(rf"(?P<sign>[+-]\s?)?(?:(?P<whole>\d+)\s+(?P<over>\d+)/(?P<under>\d+)|(?P<top>\d+)/(?P<low>\d+)|(?P<digits>{_DIGITS}))")
_AFTER = re.compile(rf"\s*-?(?:{_UNIT})(?![^\W\d_])")
_SMALL = {
    "en": ("half a", "one", "two", "three", "four", "five", "six", "seven", "eight", "nine", "ten", "eleven", "twelve"),
    "fr": ("un demi", "un", "deux", "trois", "quatre", "cinq", "six", "sept", "huit", "neuf", "dix", "onze", "douze"),
}
_ONE = {"en": ("half an", "half", "an", "a"), "fr": ("une demie", "une demi", "une")}
_WORD = {
    k: re.compile("(?P<n>" + "|".join(sorted((*v, *_ONE[k]), key=len, reverse=True)) + r")(?P<half> and a half| et demie?)?(?![^\W\d_])")
    for k, v in _SMALL.items()
}  # fmt: skip
_TURNS = {"en": (("half turn", 180), ("half a turn", 180), ("quarter turn", 90), ("a quarter turn", 90), ("three-quarter turn", 270),
    ("full turn", 360)),
          "fr": (("demi-tour", 180), ("un demi-tour", 180), ("quart de tour", 90), ("un quart de tour", 90), ("tour complet", 360))}  # fmt: skip


@dataclass(frozen=True, slots=True)
class Amount:
    #: None together with a problem.
    kind: Kind | None
    value: Fraction
    end: int
    problem: Problem | None = None
    #: Which unit words were read, so that two units in one amount can be told apart.
    units: tuple[str, ...] = ()


def _plain(digits: str, locale: Locale) -> Fraction | None:
    """The number, or None if a reader of another language would see another one."""
    other, own = (",", ".") if locale == "en" else (".", ",")
    if digits.count(own) > 1 or (other in digits and (own in digits or digits.count(other) > 1 or locale == "en")):
        return None
    if other in digits:
        # French with a point: "1.5" is plain enough, "1.200" is not.
        return None if len(digits.split(other)[1]) == 3 else Fraction(digits)
    return Fraction(digits.replace(own, "."))


def _unit(text: str, at: int) -> tuple[Kind, Fraction, str, int] | None:
    found = _AFTER.match(text, at)
    if not found:
        return None
    i = next(i for i in range(len(_UNITS)) if found[f"u{i}"])
    return _UNITS[i][0], _UNITS[i][1], found[f"u{i}"], found.end()


_GROUPS = re.compile(r"\d{1,3}(?: \d{3})+(?![\d.,])")


def _number(text: str, at: int, locale: Locale) -> tuple[Fraction | None, int] | None:
    if (groups := _GROUPS.match(text, at)) and _unit(text, groups.end()):
        # "1 200 mm". Only spaces group digits without a doubt.
        return Fraction(groups[0].replace(" ", "")), groups.end()
    if found := _NUMBER.match(text, at):
        if found["under"] or found["low"]:
            low = int(found["under"] or found["low"])
            value = Fraction(int(found["whole"] or 0)) + Fraction(int(found["over"] or found["top"]), low) if low else None
        else:
            value = _plain(found["digits"], locale)
        return (-value if value is not None and (found["sign"] or "").startswith("-") else value), found.end()
    return None


def _words(text: str, at: int, locale: Locale) -> tuple[Fraction, int] | None:
    found = _WORD[locale].match(text, at)
    if not found:
        return None
    word = found["n"]
    value = (
        Fraction(1, 2) if "half" in word or "demi" in word else Fraction(1) if word in ("a", "an", "une") else Fraction(_SMALL[locale].index(word))
    )
    return value + (Fraction(1, 2) if found["half"] else 0), found.end()


def read(text: str, at: int, locale: Locale) -> Amount | None:
    """The amount that starts at this place of a folded text, or None if none does."""
    for phrase, degrees in _TURNS[locale]:
        if text.startswith(phrase, at):
            return Amount("angle", Fraction(degrees), at + len(phrase))
    got = _number(text, at, locale)
    if got is None:
        spoken = _words(text, at, locale)
        # "a" and "un" are only numbers in front of a unit.
        if spoken is None or not (unit := _unit(text, spoken[1])):
            return None
        kind, size, name, end = unit
        # "a metre and a half", "un metre cinquante" as people say it.
        if more := re.compile(r" and a half| et demie?").match(text, end):
            return Amount(kind, (spoken[0] + Fraction(1, 2)) * size, more.end(), units=(name,))
        return Amount(kind, spoken[0] * size, end, units=(name,))
    value, end = got
    if text.startswith(":", end) and text[end + 1 : end + 2].isdigit():
        clock = re.compile(r":\d+(?::\d+)*").match(text, end)
        return Amount(None, Fraction(0), clock.end() if clock else end, "missing-unit")
    unit = _unit(text, end)
    if value is None:
        return Amount(unit[0] if unit else None, Fraction(0), unit[3] if unit else end, "ambiguous-number")
    if unit is None:
        return Amount(None, value, end, "missing-unit")
    kind, size, name, end = unit
    total, names = value * size, [name]
    # "5 ft 6 in", "1 min 30 s", and "1 m 50" or "1 min 30", where the second unit goes without saying.
    while more := re.compile(rf"(?:\s*(?:and|et)\s+|\s*)(?P<digits>{_DIGITS})").match(text, end):
        part, next_unit = _plain(more["digits"], locale), _unit(text, more.end())
        if next_unit and next_unit[0] == kind and next_unit[1] < size and part is not None:
            total, size, end = total + part * next_unit[1] * (-1 if value < 0 else 1), next_unit[1], next_unit[3]
            names.append(next_unit[2])
            continue
        short = {"m": Fraction(1, 100), "min": Fraction(1), "mn": Fraction(1)}.get(name)
        if next_unit is None and short and len(names) == 1 and re.fullmatch(r"\d\d", more["digits"]) and value.denominator == 1 and part is not None:
            total, end = total + part * short, more.end()
        break
    return Amount(kind, total, end, units=tuple(names))
