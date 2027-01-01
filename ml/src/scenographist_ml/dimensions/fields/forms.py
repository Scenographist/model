"""Exact simple polygons and straight sweeps in a named coordinate plane."""

from collections.abc import Sequence
from dataclasses import dataclass, field
from fractions import Fraction
from itertools import pairwise

from ...errors import need
from ..schema.number import bounded, convert, number

MAX_VERTICES = 256
MAX_METRES = 10_000
type Point = tuple[Fraction, Fraction]


@dataclass(frozen=True, slots=True)
class Length:
    value: str
    unit: str

    @property
    def metres(self) -> Fraction:
        value = convert(number(self.value), self.unit, "m")
        need(abs(value) <= MAX_METRES, "LENGTH_REFUSED", "length exceeds the coordinate bounds")
        return value


def _cross(a: Point, b: Point, c: Point) -> Fraction:
    return (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0])


def _on(a: Point, b: Point, c: Point) -> bool:
    return min(a[0], b[0]) <= c[0] <= max(a[0], b[0]) and min(a[1], b[1]) <= c[1] <= max(a[1], b[1])


def _meets(a: Point, b: Point, c: Point, d: Point) -> bool:
    ac, ad, ca, cb = _cross(a, b, c), _cross(a, b, d), _cross(c, d, a), _cross(c, d, b)
    if ac * ad < 0 and ca * cb < 0:
        return True
    return (ac == 0 and _on(a, b, c)) or (ad == 0 and _on(a, b, d)) or (ca == 0 and _on(c, d, a)) or (cb == 0 and _on(c, d, b))


@dataclass(frozen=True, slots=True)
class Profile:
    """A closed, counterclockwise, simple polygon. The repeated endpoint is explicit."""

    vertices: tuple[Point, ...]
    frame: str
    area_m2: Fraction = field(init=False)

    def __post_init__(self) -> None:
        n = len(self.vertices) - 1
        need(3 <= n <= MAX_VERTICES, "PROFILE_BUDGET", f"a profile needs 3 to {MAX_VERTICES} edges")
        need(self.vertices[0] == self.vertices[-1], "PROFILE_OPEN", "the last vertex must repeat the first")
        need(bool(self.frame), "WRONG_FRAME", "the profile needs an authored plane")
        vertices = self.vertices[:-1]
        need(all(isinstance(v, Fraction) and abs(v) <= MAX_METRES for point in vertices for v in point), "LENGTH_REFUSED", "invalid vertex")
        need(len(set(vertices)) == n, "PROFILE_CROSSES", "a boundary vertex is repeated")
        edges = tuple(pairwise(self.vertices))
        for i, (a, b) in enumerate(edges):
            c = edges[(i + 1) % n][1]
            dot = (a[0] - b[0]) * (c[0] - b[0]) + (a[1] - b[1]) * (c[1] - b[1])
            need(_cross(a, b, c) != 0 or dot < 0, "PROFILE_CROSSES", "the boundary doubles back")
            for j in range(i + 2, n - (i == 0)):
                need(not _meets(a, b, *edges[j]), "PROFILE_CROSSES", "nonadjacent edges touch or cross")
        twice = sum((a[0] * b[1] - a[1] * b[0] for a, b in edges), start=Fraction(0))
        need(twice != 0, "DEGENERATE_PROFILE", "the profile encloses no area")
        need(twice > 0, "PROFILE_ORIENTATION", "the boundary must run counterclockwise in its plane")
        object.__setattr__(self, "area_m2", twice / 2)


def profile(points: Sequence[tuple[int | str, int | str]], unit: str, *, frame: str = "profile-plane") -> Profile:
    need(len(points) <= MAX_VERTICES + 1, "PROFILE_BUDGET", "too many vertices")
    vertices = tuple((Length(str(x), unit).metres, Length(str(y), unit).metres) for x, y in points)
    return Profile(vertices, frame)


@dataclass(frozen=True, slots=True)
class Extrusion:
    profile: Profile
    bottom_m: Fraction
    height_m: Fraction
    drift_m: Point = (Fraction(0), Fraction(0))

    def __post_init__(self) -> None:
        need(self.height_m >= 0, "NEGATIVE_LENGTH", "extrusion height must be positive")
        need(self.height_m > 0, "DEGENERATE_SWEEP", "zero height encloses no volume")
        need(
            max(abs(self.bottom_m), self.height_m, abs(self.bottom_m + self.height_m)) <= MAX_METRES,
            "LENGTH_REFUSED",
            "the extrusion goes beyond the coordinate bounds",
        )
        dx, dy = self.drift_m
        need(
            all(isinstance(v, Fraction) and abs(v) <= MAX_METRES for v in (dx, dy))
            and all(max(abs(x + dx), abs(y + dy)) <= MAX_METRES for x, y in self.profile.vertices),
            "LENGTH_REFUSED",
            "the sweep goes beyond the coordinate bounds",
        )

    @property
    def volume_m3(self) -> Fraction:
        return self.profile.area_m2 * self.height_m

    def section(self, height: Length) -> Profile | None:
        z = height.metres
        top = self.bottom_m + self.height_m
        need(z not in (self.bottom_m, top), "SECTION_BOUNDARY", "the cut coincides with a cap")
        if not self.bottom_m < z < top:
            return None
        if not any(self.drift_m):
            return self.profile
        progress = (z - self.bottom_m) / self.height_m
        dx, dy = (delta * progress for delta in self.drift_m)
        vertices = tuple((bounded(x + dx), bounded(y + dy)) for x, y in self.profile.vertices)
        return Profile(vertices, self.profile.frame)


def extrude(boundary: Profile, height: Length, *, bottom: Length = Length("0", "m")) -> Extrusion:
    return Extrusion(boundary, bottom.metres, height.metres)


def sweep(boundary: Profile, displacement: tuple[Length, Length, Length], *, bottom: Length = Length("0", "m")) -> Extrusion:
    """Translate a profile linearly while rising along the normal of its own plane."""
    dx, dy, rise = (component.metres for component in displacement)
    return Extrusion(boundary, bottom.metres, rise, (dx, dy))
