"""Use an authorized venue proposal as evidence for the existing orthogonal study."""

from collections.abc import Callable, Mapping
from dataclasses import dataclass, replace
from math import ceil, floor, isfinite
from typing import Any

from ...canonical import Json, canonical, digest_of, parse_json
from ...errors import need
from ...planner.solver import Solver
from .programme import Opening, Point, Programme
from .search import Study, study


@dataclass(frozen=True, slots=True)
class Scope:
    project: str
    scene: str
    revision: int
    evidence_revision: str
    proposal_sha256: str


@dataclass(frozen=True, slots=True)
class Binding:
    programme: Programme
    site_origin_mm: tuple[int, int, int]
    room_ids: tuple[str, str]
    max_wall_error_m: float


def _millimetres(value: Any) -> int:
    need(type(value) in (float, int) and isfinite(value) and abs(value) <= 100_000, "VENUE_GEOMETRY", "invalid site coordinate")
    mm = round(float(value) * 1000)
    need(abs(value * 1000 - mm) <= 1e-6, "VENUE_GEOMETRY", "the orthogonal study requires whole millimetres")
    return mm


def _rectangle(room: Any, tolerance: float) -> tuple[int, int, int, int]:
    loop = room["loop_m"]
    need(
        room["area_status"] == "measured"
        and room["registration_sha256"]
        and room["reason"] is None
        and len(room["walls"]) == 4
        and len(loop) == 5
        and loop[0] == loop[-1],
        "VENUE_GEOMETRY",
        "the brief requires a measured closed rectangular room",
    )
    need(
        all(wall["status"] == "measured" and 0 <= wall["max_error_m"] <= tolerance for wall in room["walls"]),
        "VENUE_GEOMETRY",
        "a disputed, assumed or insufficiently calibrated wall cannot bind the study",
    )
    points = [(_millimetres(x), _millimetres(z)) for x, z in loop]
    edges = {frozenset((a, b)) for a, b in zip(points[:-1], points[1:], strict=True)}
    spans = {frozenset((_millimetres(x), _millimetres(z)) for x, z in wall["span_m"]) for wall in room["walls"]}
    need(edges == spans, "VENUE_GEOMETRY", "measured wall spans must bound the same room ring")
    left, right = min(a[0] for a in points), max(a[0] for a in points)
    near, far = min(a[1] for a in points), max(a[1] for a in points)
    corners = {(left, near), (left, far), (right, near), (right, far)}
    need(
        len(corners) == 4
        and set(points[:-1]) == corners
        and all((a[0] == b[0]) != (a[1] == b[1]) for a, b in zip(points[:-1], points[1:], strict=True)),
        "VENUE_GEOMETRY",
        "the surveyed room has non-orthogonal or crossed edges",
    )
    return left, near, right, far


def _vertical(room: Any, name: str) -> tuple[int, Point]:
    value = room[name]
    need(value["status"] == "measured", "VENUE_GEOMETRY", f"the {name} has no qualified section reading")
    nominal = _millimetres(value["metres"])
    bounds = value.get("bounds_m")
    if bounds is None:
        return nominal, (nominal, nominal)
    need(
        type(bounds) is list
        and len(bounds) == 2
        and all(type(v) in (float, int) and isfinite(v) and abs(v) <= 100_000 for v in bounds)
        and bounds[0] <= value["metres"] <= bounds[1],
        "VENUE_GEOMETRY",
        f"the {name} has an invalid section interval",
    )
    if bounds[0] == bounds[1] == value["metres"]:
        return nominal, (nominal, nominal)
    return nominal, (floor(bounds[0] * 1000), ceil(bounds[1] * 1000))


def _shared_doors(rooms: tuple[Any, Any], divider_mm: int) -> dict[str, Any]:
    doors = {}
    for room in rooms:
        shared = {wall["id"] for wall in room["walls"] if all(_millimetres(p[1]) == divider_mm for p in wall["span_m"])}
        for opening in room["openings"]:
            if opening["host"] in shared and opening["kind"] == "door":
                doors[opening["id"]] = opening
    return doors


def _height(surveys: tuple[Any, ...]) -> tuple[int | None, Point | None]:
    fields = [survey.get("clear_height") for survey in surveys]
    bounds = [field["bounds_m"] for field in fields if field and field["status"] == "measured"]
    if not bounds or any(field and field["status"] == "disputed" for field in fields):
        return None, None
    if max(lo for lo, _ in bounds) > min(hi for _, hi in bounds):
        return None, None
    low, high = floor(min(lo for lo, _ in bounds) * 1000), ceil(max(hi for _, hi in bounds) * 1000)
    return (low + high) // 2, (low, high)


def _width(opening: Opening, origins: int, divider: int, surveys: tuple[Any, ...]) -> tuple[int | None, Point | None]:
    centre = origins + opening.x
    intervals, centres, clearances, nominals = [], [], [], []
    for survey in surveys:
        span, error = survey["span_m"], survey.get("width_uncertainty_m")
        if survey["status"] != "measured" or span is None or type(error) not in (int, float) or not isfinite(error):
            return None, None
        left, right = sorted(_millimetres(p[0]) for p in span)
        if any(_millimetres(p[1]) != divider for p in span):
            return None, None
        e = ceil(1000 * error)
        if not left < centre < right or e < 0:
            return None, None
        span_width = right - left
        intervals.append((span_width - e, span_width + e))
        nominals.append(2 * min(centre - left, right - centre))
        centres.append((left + right - 2 * e, left + right + 2 * e))
        # Reserve a symmetric corridor around the authorised route centre. A
        # jamb's full error may move toward the route, even with an aligned plan.
        clearances.append(2 * min(centre - left - e, right - centre - e))
    if any(max(lo for lo, _ in ranges) > min(hi for _, hi in ranges) for ranges in (intervals, centres)):
        return None, None
    low = max(0, min(clearances))
    high = max(hi for _, hi in intervals)
    nominal = min(nominals)
    return nominal, (low, high)


def bind(
    programme: Programme,
    proposal: Mapping[str, Json],
    scope: Scope,
    *,
    room_ids: tuple[str, str],
    portal_ids: Mapping[str, tuple[str, ...]],
    max_wall_error_m: float,
) -> Binding:
    """Bind the plan frame and an explicit opening map to this frozen Product revision."""
    claimed = proposal.get("sha256")
    need(
        claimed == scope.proposal_sha256 and digest_of({k: v for k, v in proposal.items() if k != "sha256"}) == claimed,
        "STALE_VENUE",
        "the venue receipt does not match the admitted digest",
    )
    document: Any = parse_json(canonical(proposal))
    need(
        isinstance(document, dict) and document.get("schema") == "scenographist-model.venue-shell/v1" and document.get("authoritative") is False,
        "VENUE_GEOMETRY",
        "a venue reconstruction proposal is required",
    )
    auth = document["authorization"]
    need(
        auth.get("purpose") == "venue-reconstruction"
        and auth["project"] == scope.project
        and auth["scene"] == scope.scene == programme.scene
        and auth["revision"] == scope.evidence_revision
        and programme.revision == scope.revision,
        "STALE_VENUE",
        "the site or frozen revisions differ",
    )
    need(isfinite(max_wall_error_m) and max_wall_error_m > 0, "VENUE_GEOMETRY", "an allowed wall uncertainty is required")
    indexed = {room["id"]: room for room in document["rooms"]}
    need(all(id_ in indexed for id_ in room_ids) and room_ids[0] != room_ids[1], "VENUE_GEOMETRY", "select two distinct surveyed rooms")
    rooms = indexed[room_ids[0]], indexed[room_ids[1]]
    left, near, right, divider = _rectangle(rooms[0], max_wall_error_m)
    rear_left, rear_near, rear_right, far = _rectangle(rooms[1], max_wall_error_m)
    elevation, datum = _vertical(rooms[0], "floor")
    rear_elevation, rear_datum = _vertical(rooms[1], "floor")
    need(
        (left, right, divider) == (rear_left, rear_right, rear_near)
        and rooms[0]["level"] == rooms[1]["level"]
        and elevation == rear_elevation
        and datum == rear_datum == (elevation, elevation),
        "VENUE_GEOMETRY",
        "the room pair must share one orthogonal divider and a resolved common floor datum",
    )
    heights = tuple(_vertical(r, "height") for r in rooms)
    ceiling = min(nominal for nominal, _ in heights)
    ceiling_bounds = (min(lo for _, (lo, _) in heights), min(hi for _, (_, hi) in heights))
    need(
        (programme.width, programme.depth, programme.divider, programme.ceiling) == (right - left, far - near, divider - near, ceiling),
        "VENUE_GEOMETRY",
        "the surveyed shell differs from the centred Product layout frame",
    )
    shared = _shared_doors(rooms, divider)
    mapped = [source for ids in portal_ids.values() for source in ids]
    need(
        {o.id for o in programme.openings} == portal_ids.keys()
        and set(mapped) == shared.keys()
        and len(mapped) == len(set(mapped))
        and all(portal_ids.values()),
        "VENUE_OPENINGS",
        "map every surveyed divider door to one authored opening",
    )
    openings = []
    for opening in programme.openings:
        surveys = tuple(shared[id_] for id_ in portal_ids[opening.id])
        width, width_bounds = _width(opening, left, divider, surveys)
        height, height_bounds = _height(surveys)
        openings.append(replace(opening, width=width, clear_height=height, width_bounds=width_bounds, height_bounds=height_bounds))
    qualified = replace(
        programme, measured=True, openings=tuple(openings), shell_evidence=scope.proposal_sha256,
        ceiling_bounds=ceiling_bounds if ceiling_bounds != (ceiling, ceiling) else None,
    )  # fmt: skip
    qualified.validate()
    return Binding(qualified, (left, elevation, near), room_ids, max_wall_error_m)


def study_venue(
    programme: Programme,
    proposal: Mapping[str, Json],
    scope: Scope,
    live: Callable[[], Scope | None],
    solver: Solver,
    *,
    room_ids: tuple[str, str],
    portal_ids: Mapping[str, tuple[str, ...]],
    max_wall_error_m: float,
    seed: int,
    cap: int,
    stop: Callable[[], None],
) -> tuple[Binding, Study]:
    """Evaluate the bound study while both the venue evidence and Product revision remain admitted."""

    def guard() -> None:
        stop()
        need(live() == scope, "STALE_VENUE", "venue evidence or Product revision changed")

    guard()
    bound = bind(programme, proposal, scope, room_ids=room_ids, portal_ids=portal_ids, max_wall_error_m=max_wall_error_m)
    result = study(bound.programme, solver, expected_revision=scope.revision, seed=seed, cap=cap, stop=guard)
    guard()
    return bound, result
