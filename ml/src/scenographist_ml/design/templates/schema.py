"""Non-executable recipes for fitting typed slots to an admitted room."""

import re
from collections.abc import Mapping, Sequence
from dataclasses import dataclass
from typing import Any, Literal, cast

from ...canonical import Json, digest_of, parse_json
from ...errors import need
from ...retrieval.design_assets import Modality, Request

SCHEMA = "scenographist-model.experience-template/v1"
DISCIPLINES = frozenset({"museum", "gallery", "stage", "hospitality", "immersive"})
MAX_MM = 100_000
_TOKEN = re.compile(r"[a-z][a-z0-9-]{0,62}")

type GridPoint = tuple[int, int]
type Size = tuple[int, int, int]  # x, y, z
type Fit = Literal["fixed", "preferred"]


def token(value: object) -> str:
    need(isinstance(value, str) and _TOKEN.fullmatch(value) is not None, "TEMPLATE_REFUSED", "invalid contract token")
    return cast("str", value)


def integer(value: object, low: int, high: int) -> int:
    need(type(value) is int and low <= value <= high, "TEMPLATE_REFUSED", "integer outside bounds")
    return cast("int", value)


def record(raw: object, fields: set[str]) -> Mapping[str, Any]:
    need(isinstance(raw, dict) and raw.keys() == fields, "TEMPLATE_REFUSED", "unknown or missing template fields")
    return cast("Mapping[str, Any]", raw)


def rows(raw: object, low: int, high: int) -> Sequence[object]:
    need(isinstance(raw, list) and low <= len(raw) <= high, "TEMPLATE_REFUSED", "invalid number of template items")
    return cast("Sequence[object]", raw)


def sizes(raw: object, low: int = 1) -> Size:
    x, y, z = [integer(value, low, MAX_MM) for value in rows(raw, 3, 3)]
    return x, y, z


@dataclass(frozen=True, slots=True)
class ObjectSlot:
    id: str
    role: str
    anchor: str
    min_size: Size
    turn: int
    fit: Fit


@dataclass(frozen=True, slots=True)
class StyleSlot:
    id: str
    role: str


@dataclass(frozen=True, slots=True)
class CueSlot:
    id: str
    required: bool


@dataclass(frozen=True, slots=True)
class MediaSlot:
    id: str
    request: Request
    use: str
    required: bool


type Slot = ObjectSlot | StyleSlot | CueSlot | MediaSlot


@dataclass(frozen=True, slots=True)
class Route:
    id: str
    points: tuple[str, ...]


@dataclass(frozen=True, slots=True)
class Recipe:
    id: str
    version: int
    discipline: str
    min_room: Size
    passage: int
    headroom: int
    anchors: tuple[tuple[str, GridPoint], ...]
    routes: tuple[Route, ...]
    slots: tuple[Slot, ...]
    digest: str


def _required(raw: object) -> bool:
    need(type(raw) is bool, "TEMPLATE_REFUSED", "required must be boolean")
    return cast("bool", raw)


def _slot(raw: object, anchors: Mapping[str, GridPoint]) -> Slot:
    need(isinstance(raw, dict), "TEMPLATE_REFUSED", "slot must be an object")
    item = cast("Mapping[str, Any]", raw)
    slot_id = token(item.get("id"))
    kind = item.get("kind")
    if kind == "object":
        values = record(raw, {"id", "kind", "role", "anchor", "minSizeMm", "turn", "fit"})
        anchor, fit = token(values["anchor"]), values["fit"]
        need(anchor in anchors and fit in ("fixed", "preferred"), "TEMPLATE_REFUSED", "unknown anchor or fit mode")
        return ObjectSlot(slot_id, token(values["role"]), anchor, sizes(values["minSizeMm"]), integer(values["turn"], 0, 3), fit)
    if kind == "style":
        values = record(raw, {"id", "kind", "role"})
        return StyleSlot(slot_id, token(values["role"]))
    if kind == "cue":
        values = record(raw, {"id", "kind", "required"})
        return CueSlot(slot_id, _required(values["required"]))
    need(kind == "media", "TEMPLATE_REFUSED", "unknown slot kind")
    values = record(raw, {"id", "kind", "modality", "use", "required", "constraints"})
    modality = values["modality"]
    need(modality in ("visual", "material", "spatial", "sound"), "TEMPLATE_REFUSED", "unknown media modality")
    return MediaSlot(slot_id, _media(modality, values["constraints"]), token(values["use"]), _required(values["required"]))


def _media(modality: Modality, raw: object) -> Request:
    need(
        isinstance(raw, dict) and raw.keys() <= {"dimensionsMm", "material", "durationMs", "loop", "viewpoint", "textureMaps"},
        "TEMPLATE_REFUSED",
        "unknown asset constraint",
    )
    body = cast("Mapping[str, Any]", raw)
    return Request(
        modality,
        material=token(body["material"]) if "material" in body else None,
        dimensions_mm=sizes(body["dimensionsMm"]) if "dimensionsMm" in body else None,
        duration_ms=integer(body["durationMs"], 1, 3_600_000) if "durationMs" in body else None,
        loop=_required(body["loop"]) if "loop" in body else None,
        viewpoint=token(body["viewpoint"]) if "viewpoint" in body else None,
        texture_maps=frozenset(token(x) for x in rows(body["textureMaps"], 1, 8)) if "textureMaps" in body else frozenset(),
    )


def read_recipe(raw: str | bytes) -> Recipe:
    """Expose only declarative slots. Coordinates are normalized offsets from the named room origin."""
    value: object = parse_json(raw, max_bytes=65_536)
    body = record(value, {"schema", "id", "version", "discipline", "minRoomMm", "passageMm", "headroomMm", "anchors", "routes", "slots"})
    need(body["schema"] == SCHEMA and token(body["discipline"]) in DISCIPLINES, "TEMPLATE_REFUSED", "unknown schema or discipline")
    anchors: dict[str, GridPoint] = {}
    raw_anchors = body["anchors"]
    need(isinstance(raw_anchors, dict) and 2 <= len(raw_anchors) <= 32, "TEMPLATE_REFUSED", "invalid anchor table")
    for key, location in raw_anchors.items():
        x, z = [integer(v, -10_000, 10_000) for v in rows(location, 2, 2)]
        anchors[token(key)] = (x, z)
    routes: list[Route] = []
    for raw_route in rows(body["routes"], 1, 4):
        route = record(raw_route, {"id", "points"})
        points = tuple(token(p) for p in rows(route["points"], 2, 12))
        need(set(points) <= anchors.keys() and len(set(points)) == len(points), "TEMPLATE_REFUSED", "unresolved or circular route")
        need(len({anchors[p] for p in points}) == len(points), "TEMPLATE_REFUSED", "coincident route points")
        routes.append(Route(token(route["id"]), points))
    slots = tuple(_slot(s, anchors) for s in rows(body["slots"], 1, 24))
    need(
        len({s.id for s in slots}) == len(slots) and len({r.id for r in routes}) == len(routes) and any(isinstance(s, ObjectSlot) for s in slots),
        "TEMPLATE_REFUSED",
        "duplicate IDs or no object slot",
    )
    need(
        all(r.points[0] == routes[0].points[0] and r.points[-1] == routes[0].points[-1] for r in routes),
        "TEMPLATE_REFUSED",
        "alternate routes must connect the same entry and exit",
    )
    return Recipe(
        token(body["id"]),
        integer(body["version"], 1, 1_000_000),
        body["discipline"],
        sizes(body["minRoomMm"]),
        integer(body["passageMm"], 100, MAX_MM),
        integer(body["headroomMm"], 100, MAX_MM),
        tuple(sorted(anchors.items())),
        tuple(routes),
        slots,
        digest_of(cast("Json", value)),
    )
