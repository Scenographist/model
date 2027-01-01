"""Read Product-derived geometry for bounded, conservative near-duplicate grouping."""

import re
from collections import Counter
from collections.abc import Mapping, Sequence
from dataclasses import dataclass
from fractions import Fraction
from types import MappingProxyType
from typing import Any

from ...canonical import Json, parse_json, sha256_hex
from ...data.splits import NEAR
from ...dimensions.schema.model import read as read_dimensions
from ...dimensions.schema.number import number
from ...errors import need
from ..schema import bind_exposure
from ..schema.wire import fields, items, token
from .catalogue import MAX_SOURCE_BYTES, PAYLOAD, Entry

_TOLERANCE = round(1000 * NEAR)
MAX_GEOMETRIES = 48
type Point = tuple[int, int, int]
type Box = tuple[str, Point, Point]


@dataclass(frozen=True, slots=True)
class Geometry:
    bounds: Point
    boxes: tuple[Box, ...]
    metrics: Mapping[str, Json]


def _mm(v: object) -> int:
    if type(v) in (float, int):
        v = str(v)
    x = number(v)
    need(abs(x) <= 10_000, "DATASET_GEOMETRY", "world coordinates exceed fixture bounds")
    return round(x * 1000)


def _xyz(raw: object, keys: tuple[str, str, str] = ("x", "y", "z")) -> Point:
    v = fields(raw, " ".join(keys))
    return _mm(v[keys[0]]), _mm(v[keys[1]]), _mm(v[keys[2]])


def _owned(graph: Mapping[str, Any], kind: str) -> list[Mapping[str, Any]]:
    result = []
    for value in items(graph.get("entities"), 1, 1500):
        need(isinstance(value, dict), "DATASET_POISON", "a graph entity is malformed")
        if value.get("kind") != kind:
            continue
        need(
            value.get("status") == "valid"
            and isinstance(value.get("grant"), dict)
            and value["grant"].get("status") == "granted"
            and (value.get("projectId"), value.get("sceneId"), value.get("revision")) == (graph["projectId"], graph["sceneId"], graph["revision"])
            and isinstance(value.get("properties"), dict),
            "DATASET_GEOMETRY",
            "a projected graph entity is withheld, stale or unresolved",
        )
        result.append(value)
    return result


def _normalize(boxes: Sequence[Box]) -> tuple[Box, ...]:
    origin = tuple(min(position[axis] for _, position, _ in boxes) for axis in range(3))
    return tuple(sorted((kind, (pos[0] - origin[0], pos[1] - origin[1], pos[2] - origin[2]), size) for kind, pos, size in boxes))


def _features(graph: Mapping[str, Any], entry: Entry, bounds: Point) -> dict[str, Json]:
    routes = [r for r in _owned(graph, "route") if r["nativeKey"] == entry.exposure.route_id]
    need(len(routes) == 1, "DATASET_GEOMETRY", "the route is unresolved")
    points = []
    for point in items(routes[0]["properties"].get("points"), 2, 64):
        v = fields(point, "x z")
        points.append((_mm(v["x"]), _mm(v["z"])))
    distance_squared = [(a - c) ** 2 + (b - d) ** 2 for (a, b), (c, d) in zip(points, points[1:], strict=False)]
    materials = _owned(graph, "material")
    hues = sorted({token(m["properties"].get("color"), _HEX_COLOUR)[1:].lower() for m in materials})
    cues = _owned(graph, "cue")
    cue_ticks = sorted(
        q["properties"]["at"]
        for q in cues
        if type(q["properties"].get("at")) is int
        and isinstance(q["properties"].get("trigger"), dict)
        and q["properties"]["trigger"].get("type") == "time"
    )
    tracks = _owned(graph, "track")
    parameters = tuple(sorted({p for track in tracks if (p := track["properties"].get("param")) in ("gain", "intensity")}))
    volume = Fraction(bounds[0] * bounds[1] * bounds[2], 1000**3)
    return {
        "roomEnvelopeM3": str(volume),
        "routeLegLengthsSquaredMm2": tuple(distance_squared),
        "materialColoursSRGB": tuple("#" + hue for hue in hues),
        "timeCueTicks": tuple(cue_ticks),
        "controlledScoreParameters": parameters,
    }


# Product material colour is literal sRGB metadata, not calibration.
_HEX_COLOUR = re.compile(r"#[0-9a-fA-F]{6}")


def open_geometry(raw: bytes, entry: Entry, *, product_commit: str) -> Geometry:
    """Verify the payload before deriving any comparison features."""
    need(len(raw) <= MAX_SOURCE_BYTES, "DATASET_LIMIT", "the frozen scene exceeds the bounded source size")
    need(sha256_hex(raw) == entry.source, "DATASET_POISON", "the frozen source differs from its approved digest")
    payload = fields(parse_json(raw, MAX_SOURCE_BYTES), "schema graph dimensions clockEnd")
    need(payload["schema"] == PAYLOAD and isinstance(payload["graph"], dict), "DATASET_POISON", "unknown frozen source shape")
    graph = payload["graph"]
    need(graph.get("productCommit") == product_commit, "DATASET_POISON", "not the approved Product projection version")
    items(graph.get("edges"), 1, 6000)
    bind_exposure(
        entry.exposure,
        project_id=entry.exposure.project_id,
        dimensions=read_dimensions(payload["dimensions"]),
        graph=graph,
        clock_end=number(payload["clockEnd"]),
    )
    material = _owned(graph, "geometry")
    need(1 <= len(material) <= MAX_GEOMETRIES, "DATASET_LIMIT", "geometry is empty or over the bounded budget")
    boxes = []
    asset_ids = set()
    for item in material:
        props = item["properties"]
        kind = token(props.get("kind"))
        location = _xyz(props.get("position"))
        size = _xyz(props.get("size"), ("width", "height", "depth"))
        need(min(size) > 0, "DATASET_GEOMETRY", "extents must be positive")
        if props.get("asset") is not None:
            asset_ids.add(token(props["asset"]))
        boxes.append((kind, location, size))
    need(asset_ids <= {asset.id for asset in entry.assets}, "DATASET_RIGHTS", "a graph asset lacks origin lineage")
    nodes = _owned(graph, "scene")
    need(len(nodes) == 1, "DATASET_GEOMETRY", "a single envelope is required")
    bounds = _xyz(nodes[0]["properties"].get("bounds"), ("width", "height", "depth"))
    need(min(bounds) > 0, "DATASET_GEOMETRY", "envelope must have positive extents")
    return Geometry(bounds, _normalize(boxes), MappingProxyType(_features(graph, entry, bounds)))


def layout_key(geometry: Geometry) -> tuple[tuple[str, int], ...]:
    return tuple(sorted(Counter(kind for kind, _, _ in geometry.boxes).items()))


def _close(a: Point, b: Point) -> bool:
    return all(abs(x - y) <= _TOLERANCE for x, y in zip(a, b, strict=True))


def near_duplicate(one: Geometry, other: Geometry) -> bool:
    """Conservative layout matching under global translation, rename and reordering.

    Appearance, route, timing and rotation are intentionally ignored when reserving relatives.
    """
    if layout_key(one) != layout_key(other) or not _close(one.bounds, other.bounds):
        return False
    if one.boxes == other.boxes:
        return True
    targets = [[j for j, (kind, b, d) in enumerate(other.boxes) if kind == label and _close(a, b) and _close(c, d)] for label, a, c in one.boxes]
    match: dict[int, int] = {}

    def place(i: int, seen: set[int]) -> bool:
        for j in targets[i]:
            if j in seen:
                continue
            seen.add(j)
            if j not in match or place(match[j], seen):
                match[j] = i
                return True
        return False

    return all(place(i, set()) for i in range(len(targets)))
