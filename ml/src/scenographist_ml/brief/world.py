"""What a brief is read against: one frozen scene, its cues, and the names that people use for things in it.

Names are data. One that reads like an order is still only a name.
"""

import math
from collections.abc import Mapping
from dataclasses import dataclass, field
from fractions import Fraction

from ..canonical import Json, digest_of
from ..data.scene import Scene, SceneObject
from ..data.schema import Timing
from ..errors import need
from .words import Locale, fold

type Exact = tuple[Fraction, Fraction, Fraction]


def exact(v: float) -> Fraction:
    """The number as it is written: 0.1 is a tenth."""
    return Fraction(repr(v)) if isinstance(v, float) else Fraction(v)


@dataclass(frozen=True, slots=True)
class Viewpoint:
    """A place that somebody looks from. The audience is one, and so is an entrance."""

    id: str
    at: tuple[float, float, float]
    looks: tuple[float, float, float]


@dataclass(frozen=True, slots=True)
class World:
    scene: Scene
    timing: Timing
    viewpoints: tuple[Viewpoint, ...] = ()
    #: Id of an object, a cue or a viewpoint to the names that people use in that language. An object's own name is always one.
    names: Mapping[Locale, Mapping[str, tuple[str, ...]]] = field(default_factory=dict)
    may_change: Mapping[str, frozenset[str]] = field(default_factory=dict)

    def __post_init__(self) -> None:
        ids = [o.id for o in self.scene.objects] + list(self.timing.cues) + [v.id for v in self.viewpoints]
        need(len(ids) == len(set(ids)), "WORLD_REFUSED", "one id stands for two things")
        need(
            all(set(n) <= set(ids) for n in self.names.values()) and set(self.may_change) <= set(self.scene.by_id()),
            "WORLD_REFUSED",
            "a name or a permission for nothing",
        )

    def digest(self) -> str:
        """Everything that the reading depends on. An answer to a question counts only while this is the same."""
        view: Json = {v.id: [list(v.at), list(v.looks)] for v in self.viewpoints}
        names: Json = {k: {i: list(n) for i, n in v.items()} for k, v in self.names.items()}
        may: Json = {i: sorted(f) for i, f in self.may_change.items()}
        return digest_of({"scene": self.scene.digest(), "timing": self.timing.to_json(), "viewpoints": view, "names": names, "mayChange": may})

    def called(self, locale: Locale) -> dict[str, tuple[set[str], bool]]:
        """Every name in small letters to the ids that it may mean, and whether it is only part of a name."""
        out: dict[str, tuple[set[str], bool]] = {}
        full: list[tuple[str, str]] = [(fold(o.name), o.id) for o in self.scene.objects]
        full += [(fold(n), i) for i, names in self.names.get(locale, {}).items() for n in names]
        for name, i in full:
            out.setdefault(name, (set(), False))[0].add(i)
        # "the chair" for one of "red chair" and "blue chair". English puts the noun last and French puts it first.
        for name, i in full:
            words = name.split()
            for part in {words[-1], words[-1] + "s"} if locale == "en" else {words[0], words[0] + "s"}:
                if len(words) > 1 and (part not in out or out[part][1]):
                    out.setdefault(part, (set(), True))[0].add(i)
        return out


def turned(x: Fraction, z: Fraction, degrees: Fraction) -> tuple[Fraction, Fraction]:
    """A direction on the floor in the frame of something that stands at this yaw, in the frame of the scene."""
    quarter = degrees / 90
    if quarter.denominator == 1:
        c, s = [(1, 0), (0, 1), (-1, 0), (0, -1)][int(quarter) % 4]
        return x * c + z * s, -x * s + z * c
    c2, s2 = Fraction(math.cos(math.radians(degrees))), Fraction(math.sin(math.radians(degrees)))
    return x * c2 + z * s2, -x * s2 + z * c2


def upright(o: SceneObject) -> bool:
    return o.rotation[0] % 360 == 0 and o.rotation[2] % 360 == 0
