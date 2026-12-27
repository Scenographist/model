"""A length in metres from a flat drawing, or a reason why there is none.

The rules are those of `src/multimodal/measure.ts`: one stated dimension sets the
scale, and a second, independent one has to agree with it. Without both there is
no number. A shared file of cases keeps the two the same.
"""

import math
import re
from collections.abc import Sequence
from dataclasses import dataclass
from typing import Literal

from ..canonical import Json
from .observe import Observation

type Axis = Literal["width", "depth", "height"]
SIGMAS = 3.0
STATED_TO = 0.0005
AXIS_DEGREES = 2.0
MAX_RELATIVE = 0.05
#: Metres in a point, the unit of a PDF page, and how far a scale note may be off.
POINT = 0.0254 / 72
NOTE_WITHIN = 0.01
_AXES: dict[str, tuple[Axis, Axis]] = {"plan": ("width", "depth"), "elevation": ("width", "height")}
_UNIT = {"mm": 0.001, "cm": 0.01, "m": 1.0}
FOOT, INCH = 0.3048, 0.0254
_AXIS = r"(?:(width|depth|height) )?"
_METRIC = re.compile(_AXIS + r"([0-9]{1,6}(?:\.[0-9]{1,4})?)(?: ?(mm|cm|m))?")
#: 12'-6 1/2", 12 ft 6 in, 12', 6". Primes may be typed as quotes.
_FEET = re.compile(
    _AXIS
    + r"(?:([0-9]{1,4}) ?(?:'|\u2032|\u2019|ft)(?=[ 0-9-]|$))?(?: ?-? ?([0-9]{1,3})(?: ([0-9]{1,2})/(2|4|8|16|32|64))? ?(?:\"|\u2033|\u201d|in))?"
)
_PAGE_UNIT = re.compile(r"(?:all )?dimensions (?:are )?in (mm|cm|m|millimet(?:re|er)s|centimet(?:re|er)s|met(?:re|er)s)\.?")


@dataclass(frozen=True, slots=True)
class Measured:
    metres: float
    sigma: float
    metres_per_unit: float
    anchor: str
    witnesses: tuple[str, ...]
    target: str


@dataclass(frozen=True, slots=True)
class Abstained:
    reason: str


def page_unit(found: Sequence[Observation]) -> str | None:
    """The unit that a note gives to every bare number of the page: `All dimensions in mm`. None without a note, with two
    that differ, or when only a recognizer read it."""
    names = {"millim": "mm", "centim": "cm", "metres": "m", "meters": "m"}
    notes = {m[1] for o in found if o.kind == "text" and o.label_from != "model" and (m := _PAGE_UNIT.fullmatch(o.label.lower()))}
    units = {names.get(n[:6], n) for n in notes}
    return units.pop() if len(units) == 1 else None


def _metres(text: str, unit: str | None) -> tuple[str | None, float] | None:
    if m := _METRIC.fullmatch(text):
        return (m[1], float(m[2]) * _UNIT[u]) if (u := m[3] or unit) else None
    m = _FEET.fullmatch(text)
    if not m or (m[2] is None and m[3] is None) or (m[4] and int(m[4]) >= int(m[5])):
        return None
    if m[2] is not None and m[3] is not None and int(m[3]) >= 12:
        return None
    inches = int(m[3] or 0) + (int(m[4]) / int(m[5]) if m[4] else 0)
    return m[1], int(m[2] or 0) * FOOT + inches * INCH


def read_dimension(text: str, unit: str | None = None) -> tuple[Axis | None, float] | None:
    """`width 4.2 m`, `4200 mm` or `13'-9 1/2"`. No comma, because it means two things, and no number without a unit,
    unless the page gives one for all."""
    m = _metres(text, unit)
    if not m:
        return None
    metres = m[1]
    axis: Axis | None = {"width": "width", "depth": "depth", "height": "height"}.get(m[0] or "")  # type: ignore[assignment]
    return (axis, metres) if 0 < metres <= 1000 else None


def _length(o: Observation) -> float:
    return math.dist(o.points[0], o.points[1])


def _direction(o: Observation) -> int | None:
    """0 along x, 1 along y, None for a slanted line."""
    dx, dy = (abs(o.points[1][k] - o.points[0][k]) for k in (0, 1))
    limit = math.tan(math.radians(AXIS_DEGREES))
    return 0 if dx > 0 and dy <= dx * limit else 1 if dy > 0 and dx <= dy * limit else None


def _same_line(a: Observation, b: Observation) -> bool:
    reach = SIGMAS * math.hypot(a.sigma, b.sigma)

    def near(p: int, q: int) -> bool:
        return math.dist(a.points[p], b.points[q]) <= reach

    return (near(0, 0) and near(1, 1)) or (near(0, 1) and near(1, 0))


def _relative(o: Observation) -> float:
    return float(2 * o.sigma**2 / _length(o) ** 2)


def read_scale_note(text: str) -> int | None:
    """`1:50` or `Scale 1 : 50`."""
    m = re.fullmatch(r"(?:[Ss]cale:? )?1 ?: ?([1-9][0-9]{0,4})", text)
    return int(m[1]) if m else None


@dataclass(frozen=True, slots=True)
class Evidence:
    """A length with everything that speaks for it. It is evidence for a person, and never a verified dimension."""

    found: Measured
    #: Bounds that hold the length in 95 of 100 cases, if the stated uncertainties are right.
    low95: float
    high95: float
    #: Whether a note like `1:50` on the page says the same. A PDF page has a size of its own, a picture has none.
    note: Literal["agrees", "none", "not-comparable"]

    def to_json(self) -> dict[str, Json]:
        f = self.found
        return {
            "metres": f.metres, "sigma": f.sigma, "interval95": [self.low95, self.high95], "metresPerUnit": f.metres_per_unit,
            "anchor": f.anchor, "witnesses": list(f.witnesses), "target": f.target, "scaleNote": self.note,
            "basis": "stated dimensions on the page", "authoritative": False,
        }  # fmt: skip


def evidence(target: str, axis: Axis, found: Sequence[Observation]) -> Evidence | Abstained:
    """`measure`, and then what the page says about its own scale. A note alone never gives a length, because a page may
    have been printed to fit. One that disagrees with the dimensions needs a person."""
    m = measure(target, axis, found)
    if isinstance(m, Abstained):
        return m
    notes = {n for o in found if o.kind == "text" and (n := read_scale_note(o.label))}
    note: Literal["agrees", "none", "not-comparable"] = "none"
    if notes and found[0].source.kind != "pdf":
        note = "not-comparable"
    elif notes:
        if len(notes) > 1 or abs(notes.pop() * POINT / m.metres_per_unit - 1) > NOTE_WITHIN:
            return Abstained("scale-note-disagrees")
        note = "agrees"
    return Evidence(m, m.metres - 1.96 * m.sigma, m.metres + 1.96 * m.sigma, note)


def measure(target: str, axis: Axis, found: Sequence[Observation]) -> Measured | Abstained:
    if not found:
        return Abstained("target-not-found")
    first = found[0].source
    if any((o.source.sha256, o.source.page, o.source.project) != (first.sha256, first.page, first.project) for o in found):
        return Abstained("mixed-sources")
    if first.view == "none":
        return Abstained("no-geometry")
    if first.view == "perspective":
        return Abstained("perspective-view")
    lines = [o for o in found if o.kind == "segment" and _length(o) > 0]
    named = [o for o in lines if o.label == target]
    if len(named) != 1:
        return Abstained("duplicate-object" if named else "target-not-found")
    wanted, axes = named[0], _AXES[first.view]
    along = _direction(wanted)
    if along is None:
        return Abstained("not-along-an-axis")
    if axis not in axes:
        return Abstained("axis-not-in-view")
    if axes[along] != axis:
        return Abstained("axis-mislabeled")

    unit = page_unit(found)
    stated = [(o, d[0], d[1], _direction(o)) for o in lines if (d := read_dimension(o.label, unit))]
    if any(a is not None and way is not None and axes[way] != a for _, a, _, way in stated):
        return Abstained("axis-mislabeled")
    # A drawing can be stretched, so only dimensions along the same direction count.
    usable = sorted(((o, m) for o, _, m, way in stated if way == along), key=lambda s: (-_length(s[0]), s[0].id))
    if not usable:
        return Abstained("missing-scale")
    # What a recognizer read may speak against a scale. It can't make one.
    trusted = [s for s in usable if s[0].label_from != "model"]
    if not trusted:
        return Abstained("unconfirmed-text")
    anchor, known = trusted[0]
    per_unit = known / _length(anchor)
    scale = _relative(anchor) + (STATED_TO / known) ** 2

    def residual(o: Observation, metres: float) -> float:
        return abs(_length(o) * per_unit - metres)

    def spread(o: Observation, metres: float) -> float:
        return metres * math.sqrt(_relative(o) + scale + (STATED_TO / metres) ** 2)

    others = [s for s in usable if s[0] is not anchor]
    if any(residual(o, m) > SIGMAS * spread(o, m) for o, m in others):
        return Abstained("contradictory-references")
    witnesses = [(o, m) for o, m in others if o.label_from != "model" and not _same_line(o, anchor)]
    if not witnesses:
        return Abstained("no-independent-witness" if len(trusted) == len(usable) else "unconfirmed-text")
    strong = [o.id for o, m in witnesses if spread(o, m) / m <= MAX_RELATIVE]
    if not strong:
        return Abstained("witness-too-weak")
    metres = _length(wanted) * per_unit
    sigma = metres * math.sqrt(_relative(wanted) + scale)
    if sigma / metres > MAX_RELATIVE:
        return Abstained("too-uncertain")
    return Measured(metres, sigma, per_unit, anchor.id, tuple(strong), wanted.id)
