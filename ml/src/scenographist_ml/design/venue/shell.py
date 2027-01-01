"""Build a read-only shell from authorized, bounded, post-intake vector observations."""

import math
from collections.abc import Callable
from dataclasses import asdict, dataclass
from itertools import pairwise
from typing import Literal

from ...canonical import Json, digest_of
from ...dimensions.projection.chain import FARTHEST, Outline, Point, Region, Rigid, on_edge_or_in
from ...dimensions.projection.survey import Flat, Mark, survey
from ...errors import Refusal, need

SCHEMA = "scenographist-model.venue-shell/v1"
LIMIT = 64
EPSILON = 1e-8
type Segment = tuple[Flat, Flat]
type Status = Literal["measured", "assumed", "missing", "disputed", "manual"]
type Rights = Callable[[], Authorization | None]


@dataclass(frozen=True, slots=True)
class Source:
    id: str
    sha256: str
    page: int
    kind: Literal["plan", "section", "photo"]
    supported: bool = True


@dataclass(frozen=True, slots=True)
class Authorization:
    project: str
    scene: str
    revision: str
    purpose: str
    grant: str
    sources: tuple[Source, ...]
    vectors_sha256: str


@dataclass(frozen=True, slots=True)
class Registration:
    source: str
    region: Outline
    controls: tuple[Mark, Mark]
    checkpoints: tuple[Mark, ...]
    tolerance_m: float
    mark_error_m: float
    mirrored: bool = False


@dataclass(frozen=True, slots=True)
class WallMark:
    id: str
    observed: bool


@dataclass(frozen=True, slots=True)
class OpeningMark:
    id: str
    host: str
    kind: Literal["door", "window"]
    page_span: Segment
    occluded: bool = False


@dataclass(frozen=True, slots=True)
class Section:
    source: str
    feature: Literal["floor", "height"]
    metres: float
    #: Read from the independent measured mark, in the same vertical datum.
    independent_metres: float
    witness: str
    error_m: float | None = None


@dataclass(frozen=True, slots=True)
class OpeningHeight:
    """Section and independently checked clear height, with a bound on each reading."""

    opening: str
    source: str
    metres: float
    independent_metres: float
    error_m: float
    witness: str


@dataclass(frozen=True, slots=True)
class Room:
    id: str
    level: str
    registration: Registration
    # Explicitly closed page ring. Each wall addresses the same edge index across registrations.
    boundary: Outline
    walls: tuple[WallMark, ...]
    openings: tuple[OpeningMark, ...] = ()
    section: tuple[Section, ...] = ()
    opening_heights: tuple[OpeningHeight, ...] = ()


@dataclass(frozen=True, slots=True)
class Vectors:
    rooms: tuple[Room, ...]

    @property
    def sha256(self) -> str:
        rows = [asdict(room) for room in self.rooms]
        for row in rows:
            if not row["opening_heights"]:
                del row["opening_heights"]
            for reading in row["section"]:
                if reading["error_m"] is None:
                    del reading["error_m"]
        return digest_of({"rooms": rows})


@dataclass(frozen=True, slots=True)
class Correction:
    project: str
    scene: str
    wall: str
    site_span_m: Segment
    receipt: str


@dataclass(frozen=True, slots=True)
class Value:
    status: Status
    metres: float | None
    residual_m: float | None
    sources: tuple[str, ...]
    reason: str | None = None
    bounds_m: Flat | None = None
    witnesses: tuple[str, ...] = ()


@dataclass(frozen=True, slots=True)
class PlanFrame:
    """Registered page-to-site coefficients from the existing rigid survey."""

    source: str
    target: str
    axes: tuple[tuple[float, ...], ...]
    origin_m: tuple[float, ...]
    scale_m_per_page_unit: float
    mirrored: bool


@dataclass(frozen=True, slots=True)
class Wall:
    id: str
    status: Status
    span_m: Segment
    registration_sha256: str
    max_error_m: float
    drawing_residual_m: float
    correction: Correction | None
    correction_residual_m: float | None


@dataclass(frozen=True, slots=True)
class ClearHeight:
    status: Literal["measured", "missing", "disputed"]
    bounds_m: Flat | None
    sources: tuple[str, ...]
    witnesses: tuple[str, ...]
    reason: str | None


@dataclass(frozen=True, slots=True)
class Opening:
    id: str
    host: str
    kind: Literal["door", "window"]
    status: Status
    width_m: float | None
    span_m: Segment | None
    host_stations_m: tuple[float, float] | None
    residual_m: float | None
    reason: str | None
    width_uncertainty_m: float | None = None
    clear_height: ClearHeight | None = None


@dataclass(frozen=True, slots=True)
class RoomProposal:
    id: str
    level: str
    plan: Source
    registration_sha256: str | None
    checkpoint_residuals_m: tuple[tuple[str, float], ...]
    loop_m: Outline
    signed_area_m2: float | None
    area_status: Status
    floor: Value
    height: Value
    walls: tuple[Wall, ...]
    openings: tuple[Opening, ...]
    unregistered_corrections: tuple[Correction, ...]
    reason: str | None
    frame: PlanFrame | None = None


@dataclass(frozen=True, slots=True)
class Proposal:
    authorization: Authorization
    rooms: tuple[RoomProposal, ...]

    def to_json(self) -> dict[str, Json]:
        body: dict[str, Json] = {"schema": SCHEMA, "authoritative": False, **asdict(self)}
        return {**body, "sha256": digest_of(body)}


def _cross(a: Flat, b: Flat, c: Flat) -> float:
    return (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0])


def _finite(points: Outline) -> bool:
    return all(len(p) == 2 and all(math.isfinite(x) and abs(x) <= FARTHEST for x in p) for p in points)


def _signed_area(outline: Outline) -> float:
    first = outline[0]
    return math.fsum(_cross(first, a, b) for a, b in pairwise(outline)) / 2


def _touch(a: Flat, b: Flat, c: Flat, d: Flat) -> bool:
    if any(max(a[k], b[k]) < min(c[k], d[k]) or max(c[k], d[k]) < min(a[k], b[k]) for k in (0, 1)):
        return False
    return _cross(a, b, c) * _cross(a, b, d) <= 0 and _cross(c, d, a) * _cross(c, d, b) <= 0


def _closed(outline: Outline, *, convex: bool = False) -> bool:
    if not (4 <= len(outline) <= LIMIT + 1 and _finite(outline) and outline[0] == outline[-1]):
        return False
    edges = list(pairwise(outline))
    if any(math.dist(a, b) <= EPSILON for a, b in edges) or len(set(outline[:-1])) != len(edges):
        return False
    if abs(_signed_area(outline)) <= EPSILON:
        return False
    if any(_touch(a, b, c, d) for i, (a, b) in enumerate(edges) for c, d in edges[i + 2 : -1 if i == 0 else None]):
        return False
    if convex:
        turns = [_cross(outline[i - 1], p, outline[i + 1]) for i, p in enumerate(outline[:-1]) if i]
        turns.append(_cross(outline[-2], outline[0], outline[1]))
        return all(t >= 0 for t in turns) or all(t <= 0 for t in turns)
    return True


def _metres(p: Flat, step: Rigid) -> tuple[Flat, float, float]:
    site = step.forward(Point(step.source, p))
    x, z = site.at
    need(max(abs(x), abs(z)) <= FARTHEST, "PLAN_RANGE", "site coordinates exceed the proposal range")
    residual = math.dist(p, step.back(site).at) * step.scale
    return (x, z), site.error, residual


def _section(room: Room, name: Literal["floor", "height"], sources: dict[str, Source]) -> Value:
    offered = [s for s in room.section if s.feature == name]
    ids = tuple(s.source for s in offered)
    entries = [s for s in offered if sources[s.source].supported]
    if not entries:
        return Value("missing", None, None, ids, "UNSUPPORTED_LAYER" if offered else "MISSING_SECTION")
    tolerance = room.registration.tolerance_m
    values = tuple((v, s.error_m or 0.0) for s in entries for v in (s.metres, s.independent_metres))
    residual = max(v for v, _ in values) - min(v for v, _ in values)
    low = min(v - err for v, err in values)
    high = max(v + err for v, err in values)
    witnesses = tuple(s.witness for s in entries)
    if residual > tolerance or (name == "height" and low <= 0):
        return Value("disputed", None, residual, ids, "SECTION_CONFLICT", witnesses=witnesses)
    return Value("measured", entries[0].metres, residual, tuple(s.source for s in entries), bounds_m=(low, high), witnesses=witnesses)


def _height(mark: OpeningMark, room: Room, sources: dict[str, Source], ceiling: Value) -> ClearHeight:
    offered = tuple(reading for reading in room.opening_heights if reading.opening == mark.id)
    measured = tuple(reading for reading in offered if sources[reading.source].supported)
    ids = tuple(reading.source for reading in offered)
    witnesses = tuple(reading.witness for reading in measured)
    if not measured:
        return ClearHeight("missing", None, ids, (), "UNSUPPORTED_LAYER" if offered else "OPENING_HEIGHT_MISSING")
    intervals = tuple(
        (value - reading.error_m, value + reading.error_m) for reading in measured for value in (reading.metres, reading.independent_metres)
    )
    low, high = min(a for a, _ in intervals), max(b for _, b in intervals)
    if min(b for _, b in intervals) < max(a for a, _ in intervals) or low <= 0:
        return ClearHeight("disputed", None, ids, witnesses, "OPENING_HEIGHT_CONFLICT")
    if ceiling.bounds_m is not None and low > ceiling.bounds_m[1] + room.registration.tolerance_m:
        return ClearHeight("disputed", None, ids, witnesses, "OPENING_ABOVE_CEILING")
    return ClearHeight("measured", (low, high), tuple(reading.source for reading in measured), witnesses, None)


def _unanswered(
    mark: OpeningMark,
    status: Status,
    code: str,
    height: ClearHeight,
    residual: float | None = None,
) -> Opening:
    return Opening(mark.id, mark.host, mark.kind, status, None, None, None, residual, code, clear_height=height)


def _opening(mark: OpeningMark, wall: Wall, step: Rigid, tolerance: float, height: ClearHeight) -> Opening:
    if mark.occluded:
        return _unanswered(mark, "missing", "OPENING_OCCLUDED", height)
    if wall.status != "measured":
        return _unanswered(mark, "missing", "HOST_NOT_MEASURED", height)
    try:
        (a, a_error, _), (b, b_error, _) = (_metres(p, step) for p in mark.page_span)
    except Refusal as error:
        return _unanswered(mark, "missing", error.code, height)
    start, end = wall.span_m
    length = math.dist(start, end)
    along = ((end[0] - start[0]) / length, (end[1] - start[1]) / length)
    stations = tuple(sorted(math.sumprod((p[0] - start[0], p[1] - start[1]), along) for p in (a, b)))
    low, high = stations
    residual = max(*(abs(_cross(start, end, p)) / length for p in (a, b)), -low, high - length)
    if residual > tolerance or high - low <= EPSILON:
        return _unanswered(mark, "disputed", "OPENING_OUTSIDE_HOST", height, residual)
    return Opening(mark.id, mark.host, mark.kind, "measured", high - low, (a, b), (low, high), residual, None, a_error + b_error, height)


def _room(room: Room, auth: Authorization, sources: dict[str, Source], edits: dict[str, Correction]) -> RoomProposal:
    reg = room.registration
    source = sources[reg.source]
    floor = _section(room, "floor", sources)
    height = _section(room, "height", sources)
    residuals: tuple[tuple[str, float], ...] = ()

    def unavailable(reason: str) -> RoomProposal:
        retained = tuple(edits[wall.id] for wall in room.walls if wall.id in edits)
        openings = tuple(_unanswered(mark, "missing", reason, _height(mark, room, sources, height)) for mark in room.openings)
        return RoomProposal(room.id, room.level, source, None, residuals, (), None, "missing", floor, height, (), openings, retained, reason)

    if not source.supported:
        return unavailable("UNSUPPORTED_LAYER")
    if not _closed(reg.region, convex=True) or not _closed(room.boundary):
        return unavailable("LOOP_REFUSED")
    if not all(on_edge_or_in(reg.region, m.drawing) for m in (*reg.controls, *reg.checkpoints)):
        return unavailable("CONTROL_OUTSIDE_REGION")
    try:
        stamp = digest_of({"project": auth.project, "scene": auth.scene, "source": asdict(source), "registration": asdict(reg)})
        fitted = survey(
            room.id, f"{source.id}:page:{source.page}", f"{auth.scene}:site-xz", reg.controls, reg.checkpoints,
            tolerance=reg.tolerance_m, error=reg.mark_error_m, input=stamp, mirrored=reg.mirrored,
            regions=(Region(room.id, "measured", reg.region),), purposes=(auth.purpose,),
        )  # fmt: skip
        residuals = tuple(fitted.residuals.items())
        if fitted.step is None:
            return unavailable("PAGE_MIRRORED" if fitted.status == "mirrored" else "BAD_CHECKPOINT")
        step = fitted.step
        projected = tuple(_metres(p, step) for p in room.boundary)
    except Refusal as error:
        return unavailable(error.code)
    loop = tuple(p[0] for p in projected)
    walls = []
    for mark, (a, b) in zip(room.walls, pairwise(projected), strict=True):
        edit = edits.get(mark.id)
        span = a[0], b[0]
        delta = max(math.dist(p, q) for p, q in zip(span, edit.site_span_m, strict=True)) if edit else None
        status: Status = "measured" if mark.observed else "assumed"
        if delta is not None:
            status = "manual" if delta <= reg.tolerance_m else "disputed"
        walls.append(Wall(mark.id, status, span, step.digest, max(a[1], b[1]), max(a[2], b[2]), edit, delta))
    by_id = {w.id: w for w in walls}
    openings = tuple(_opening(o, by_id[o.host], step, reg.tolerance_m, _height(o, room, sources, height)) for o in room.openings)
    area_status: Status = "measured" if all(w.status == "measured" for w in walls) else "assumed"
    if any(w.status == "disputed" for w in walls):
        area_status = "disputed"
    return RoomProposal(
        room.id, room.level, source, step.digest, residuals, loop, _signed_area(loop), area_status, floor, height,
        tuple(walls), openings, (), None, PlanFrame(step.source, step.target, step.axes, step.origin, step.scale, reg.mirrored),
    )  # fmt: skip


def _validate(vectors: Vectors, sources: dict[str, Source], edits: dict[str, Correction], auth: Authorization) -> None:
    need(0 < len(vectors.rooms) <= LIMIT, "VENUE_BUDGET", "one to 64 rooms")
    ids: list[str] = []
    wall_ids = set()
    for room in vectors.rooms:
        reg = room.registration
        need(reg.source in sources and sources[reg.source].kind == "plan", "SOURCE_REFUSED", "a room requires an authorized plan")
        need(
            max(len(room.walls), len(room.openings), len(room.section), len(room.opening_heights), len(reg.checkpoints)) <= LIMIT
            and max(len(reg.region), len(room.boundary)) <= LIMIT + 1,
            "VENUE_BUDGET",
            "room vectors and controls exceed the budget",
        )
        need(len(room.walls) == len(room.boundary) - 1, "LOOP_REFUSED", "one wall mark per ring edge")
        hosts = {w.id for w in room.walls}
        ids.extend((room.id, *(w.id for w in room.walls), *(o.id for o in room.openings)))
        wall_ids.update(hosts)
        need(all(o.host in hosts and _finite(o.page_span) for o in room.openings), "HOST_REFUSED", "opening needs two points and a host in its room")
        need(all(s.source in sources and sources[s.source].kind == "section" and s.witness for s in room.section),
             "SOURCE_REFUSED", "section values require an authorized source and independent witness")  # fmt: skip
        need(all(math.isfinite(v) and abs(v) <= FARTHEST for s in room.section for v in (s.metres, s.independent_metres)),
             "NUMBER_REFUSED", "invalid section dimensions")  # fmt: skip
        need(
            all(s.error_m is None or 0 <= s.error_m <= FARTHEST for s in room.section),
            "NUMBER_REFUSED",
            "invalid section uncertainty",
        )
        opening_ids = {o.id for o in room.openings}
        need(
            all(s.opening in opening_ids and s.source in sources and sources[s.source].kind == "section" and s.witness for s in room.opening_heights),
            "SOURCE_REFUSED",
            "opening clear heights require a local opening, authorized section and independent witness",
        )
        need(
            all(0 < s.metres <= FARTHEST and 0 < s.independent_metres <= FARTHEST and 0 <= s.error_m <= FARTHEST for s in room.opening_heights),
            "NUMBER_REFUSED",
            "invalid opening clear-height reading or uncertainty",
        )
        marks = (*reg.controls, *reg.checkpoints)
        need(_finite(tuple(m.drawing for m in marks)) and _finite(tuple(m.site for m in marks)), "NUMBER_REFUSED", "invalid survey marks")
    need(len(set(ids)) == len(ids) and all(0 < len(i) <= 160 for i in ids), "IDENTITY_REFUSED", "feature IDs must be unique and bounded")
    need(
        all(
            e.wall in wall_ids and e.project == auth.project and e.scene == auth.scene and e.receipt and _finite(e.site_span_m)
            and math.dist(*e.site_span_m) > EPSILON for e in edits.values()
        ), "CORRECTION_REFUSED", "manual corrections must name a wall in this project and scene",
    )  # fmt: skip


def _sha(value: str) -> bool:
    return len(value) == 64 and set(value) <= set("0123456789abcdef")


def propose(
    expected: Authorization,
    rights: Rights,
    read_vectors: Callable[[], Vectors],
    *,
    corrections: tuple[Correction, ...] = (),
) -> Proposal:
    """Trusted intake supplies typed vectors. No bytes, PDF parser, or scene mutation enters here."""
    need(
        expected == rights() and _sha(expected.grant) and expected.purpose == "venue-reconstruction",
        "NOT_AUTHORIZED",
        "the source grant digest is not current",
    )
    need(
        all(0 < len(value) <= 160 for value in (expected.project, expected.scene, expected.revision)) and _sha(expected.vectors_sha256),
        "IDENTITY_REFUSED", "invalid project, scene, revision or vector digest",
    )  # fmt: skip
    need(0 < len(expected.sources) <= LIMIT and len(corrections) <= LIMIT, "VENUE_BUDGET", "too many sources or corrections")
    sources = {s.id: s for s in expected.sources}
    need(
        len(sources) == len(expected.sources)
        and all(0 < len(s.id) <= 160 and s.page >= 0 and _sha(s.sha256) for s in sources.values()),
        "SOURCE_REFUSED", "sources must have distinct IDs, pages and content digests",
    )  # fmt: skip
    edits = {e.wall: e for e in corrections}
    need(len(edits) == len(corrections), "CORRECTION_REFUSED", "one current correction per wall")
    vectors = read_vectors()
    _validate(vectors, sources, edits, expected)
    need(vectors.sha256 == expected.vectors_sha256, "SOURCE_DIGEST_MISMATCH", "the vector observations changed")
    result = Proposal(expected, tuple(_room(room, expected, sources, edits) for room in vectors.rooms))
    need(expected == rights(), "STALE_PROPOSAL", "the source, revision or permissions changed during preparation")
    return result


def current(proposal: Proposal, rights: Rights) -> bool:
    """Call at presentation time before releasing any previously prepared proposal."""
    return proposal.authorization == rights()
