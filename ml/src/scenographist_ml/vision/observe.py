"""Turns what a decoder found into observations, each tied to its source, page, region and transform.

An observation says where something is on a page. It is not a measurement of the
room, and its text is data about the page, never an instruction.
"""

import math
from collections.abc import Callable, Mapping, Sequence
from dataclasses import dataclass
from typing import Any, Literal

from ..canonical import Json
from ..errors import need
from ..text import visible
from .sandbox import read_isolated

type Point = tuple[float, float]
type View = Literal["plan", "elevation", "perspective", "none"]
#: How far from a line its label may stand, and how well a decoder knows an end. In the units of the page.
LABEL_REACH = 14.0
SIGMA: Mapping[str, float] = {"png": 0.5, "pdf": 0.05}


@dataclass(frozen=True, slots=True)
class Source:
    asset: str
    sha256: str
    kind: Literal["png", "pdf"]
    #: From zero.
    page: int
    view: View
    project: str


@dataclass(frozen=True, slots=True)
class Observation:
    id: str
    kind: Literal["segment", "text"]
    label: str
    #: From the top left corner of the page, x right and y down. Pixels for an image, points for a PDF.
    points: tuple[Point, ...]
    sigma: float
    source: Source
    #: Smallest box around it on the page: left, top, right, bottom.
    region: tuple[float, float, float, float]
    #: Where a label came from, when it was not read next to the line.
    label_from: Literal["page", "person", "model"] | None = None
    #: Digest of the recognizer, for a label that one read.
    read_by: str | None = None

    def to_json(self) -> dict[str, Json]:
        s = self.source
        return {
            "id": self.id, "kind": self.kind, "label": {"untrusted": True, "text": self.label}, "labelFrom": self.label_from,
            "readBy": self.read_by,
            "points": [list(p) for p in self.points], "sigma": self.sigma, "region": list(self.region),
            "source": {"project": s.project, "asset": s.asset, "sha256": s.sha256, "page": s.page, "view": s.view},
            "transform": "page, origin top left, x right, y down",
        }  # fmt: skip


def _distance(p: Point, a: Point, b: Point) -> float:
    length = math.dist(a, b)
    t = 0.0 if length == 0 else max(0.0, min(1.0, ((p[0] - a[0]) * (b[0] - a[0]) + (p[1] - a[1]) * (b[1] - a[1])) / length**2))
    return math.dist(p, (a[0] + t * (b[0] - a[0]), a[1] + t * (b[1] - a[1])))


def observations(source: Source, reading: Mapping[str, Any], names: Mapping[int, str] | None = None) -> list[Observation]:
    """Gives each line the one label that stands next to it. A label that is near two lines belongs to neither.

    `names` are labels that a person gave to lines of an image, by their number.
    """
    marks = reading["marks"]
    lines = [i for i, m in enumerate(marks) if m["kind"] == "segment"]
    labels: dict[int, list[tuple[str, str | None]]] = {}
    for m in marks:
        if m["kind"] == "text" and (text := visible(m["text"])):
            at = m["points"][0]
            near = [i for i in lines if _distance(at, *marks[i]["points"]) <= LABEL_REACH]
            if len(near) == 1:
                labels.setdefault(near[0], []).append((text, m.get("readBy")))
    need(set(names or {}) <= set(lines), "UNKNOWN_LINE", "a name was given to a line that is not there")
    out = []
    for i, m in enumerate(marks):
        points = tuple((float(x), float(y)) for x, y in m["points"])
        near_by, given = labels.get(i, []), visible((names or {}).get(i, ""))
        read, reader = [t for t, _ in near_by], m.get("readBy")
        if m["kind"] == "text":
            label, whence = visible(m["text"]), "model" if reader else "page"
        elif given:
            # A name from a person does not hide that the page says something else.
            need(not read or read == [given], "LABEL_CONFLICT", "a person and the page name one line differently")
            label, whence = given, "person"
        else:
            label, reader = near_by[0] if len(near_by) == 1 else ("", None)
            whence = "" if not label else "model" if reader else "page"
        xs, ys = [p[0] for p in points], [p[1] for p in points]
        kind: Literal["segment", "text"] = "text" if m["kind"] == "text" else "segment"
        out.append(Observation(
            f"{source.sha256[:12]}-{source.page}-{i}", kind, label, points, SIGMA[source.kind], source,
            (min(xs), min(ys), max(xs), max(ys)), whence or None,  # type: ignore[arg-type]
            reader if whence == "model" else None,
        ))  # fmt: skip
    return out


def observe(source: Source, load: Callable[[], bytes], authorized: Callable[[], bool], names: Mapping[int, str] | None = None) -> list[Observation]:
    reading = read_isolated(load, source.sha256, authorized, source.kind, source.page)
    return observations(source, reading, names)


def to_reading(found: Sequence[Observation], width: int, height: int) -> dict[str, Json]:
    """What a `Reader` in `src/multimodal/observe.ts` returns. That code measures again and shapes the product's suggestion.

    The confidence is 0: nobody has compared these readers with real drawings.
    """
    marks: list[Json] = [
        {"kind": o.kind, "label": o.label, "points": [{"x": x, "y": y} for x, y in o.points], "sigmaPx": o.sigma, "confidence": 0, "occluded": False}
        for o in found
    ]
    return {"width": width, "height": height, "orientation": 1, "observations": marks}


def without(found: Sequence[Observation], withdrawn: Callable[[str], bool]) -> list[Observation]:
    """What is left after a source was withdrawn."""
    return [o for o in found if not withdrawn(o.source.asset)]
