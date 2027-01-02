"""Stateless selection and read-only proposals for linked dimensional views."""

import math
from collections.abc import Callable
from dataclasses import dataclass, replace

from ...canonical import Json
from ...errors import Refusal, need
from ...planner.baseline import Revision
from ..projection.chain import FARTHEST, Chain, Place, Point, Rigid
from ..projection.route import Branch
from ..projection.view import View, at_depth
from ..scenarios import MAX_TICK, Authored, Change, Comparison, Gate, VariantChoice, compare
from ..schema.model import Variant

MAX_ELEMENTS = 4096
type World = tuple[int, int, int]
type Sheet = tuple[float, float]


@dataclass(frozen=True, slots=True)
class Element:
    id: str
    world_mm: World | None
    locked: bool
    cue_id: str | None = None
    cue_tick: int | None = None
    error_mm: float = 0.0
    footprint_mm: tuple[int, int] | None = None
    clearance_to: str | None = None


@dataclass(frozen=True, slots=True)
class InspectionScene:
    project: str
    take: str
    revision: Revision
    route: Branch
    plan: Rigid | None
    section: Rigid | None
    elements: tuple[Element, ...]
    axis: Variant
    scenario: Authored | None = None
    partition: str | None = None
    camera: View | None = None

    def __post_init__(self) -> None:
        need(len(self.elements) <= MAX_ELEMENTS, "INSPECTION_BUDGET", "too many authored elements")
        for field in ("id", "cue_id"):
            ids = [getattr(row, field) for row in self.elements if getattr(row, field) is not None]
            need(len(ids) == len(set(ids)) and all(bool(i) for i in ids), "SELECTION_REFUSED", "element and cue identifiers must be unambiguous")


@dataclass(frozen=True, slots=True)
class Selection:
    view: str
    key: str
    occurrence: int | None = None
    pixel: Sheet | None = None
    depth_m: float | None = None


@dataclass(frozen=True, slots=True)
class Request:
    take: str
    revision: int
    generation: int
    selection: Selection
    tick: int
    variant: str
    section: str | None = None


@dataclass(frozen=True, slots=True)
class RouteHit:
    branch: str
    occurrence: int
    metres: float
    offset_m: float


@dataclass(frozen=True, slots=True)
class Inspection:
    element: str
    world_mm: World | None
    plan_mm: Sheet | None
    section_mm: Sheet | None
    route: tuple[RouteHit, ...]
    selected_occurrence: int | None
    cue_id: str | None
    cue_tick: int | None
    tick: int
    variant: str
    uncertainty_mm: float | None
    photo_px: Sheet | None
    pair_gap_mm: float | None
    queries: int
    plan_error_mm: float | None
    section_error_mm: float | None
    photo_error_px: float | None


@dataclass(frozen=True, slots=True)
class Edit:
    kind: str
    plan_delta_mm: Sheet | None = None


@dataclass(frozen=True, slots=True)
class Preview:
    before: Inspection
    after: Inspection
    operations: tuple[dict[str, Json], ...]
    inverse: tuple[dict[str, Json], ...]
    effects: Comparison | None = None


def _bound(scene: InspectionScene, request: Request, gate: Gate, current: Callable[[], Request | None]) -> None:
    gate.check()
    scope = gate.expected
    need(
        (scene.project, scene.take, scene.revision) == (scope.project, scope.take, scope.revision)
        and (request.take, request.revision) == (scope.take, scope.revision.revision),
        "WRONG_REVISION",
        "the request does not name this scoped take",
    )
    need(current() == request, "STALE_SELECTION", "the selection was removed or superseded")


def _world(scene: InspectionScene, element: Element) -> Point | None:
    if element.world_mm is None:
        return None
    need(all(type(v) is int and abs(v) <= FARTHEST * 1_000 for v in element.world_mm), "SPACE_REFUSED", "invalid authored world position")
    need(math.isfinite(element.error_mm) and element.error_mm >= 0, "SPACE_REFUSED", "invalid position uncertainty")
    return Point(scene.route.target, tuple(v / 1_000 for v in element.world_mm), element.error_mm / 1_000)


def _route_allowed(scene: InspectionScene, gate: Gate) -> bool:
    scope = gate.expected
    return "route" in scope.readable and (not scene.route.purposes or scope.purpose in scene.route.purposes)


def _resolve(scene: InspectionScene, selector: Selection, gate: Gate) -> Element:
    need(selector.view in {"route", "plan", "world", "section", "timeline", "image"}, "SELECTION_REFUSED", "unknown view")
    if selector.view == "route":
        need(_route_allowed(scene, gate), "PURPOSE_REFUSED", "the route is outside scope")
    key = "cue_id" if selector.view == "timeline" else "id"
    if selector.view == "timeline":
        need(selector.key in gate.expected.readable, "TARGET_UNAVAILABLE", "the selection is not available")
    element = next((e for e in scene.elements if e.id in gate.expected.readable and getattr(e, key) == selector.key), None)
    if element is None:
        raise Refusal("TARGET_UNAVAILABLE", "the selection is not available")
    if selector.view == "image":
        need("camera" in gate.expected.readable, "TARGET_UNAVAILABLE", "the selection is not available")
        need(selector.depth_m is not None, "DEPTH_NEEDED", "a pixel needs a checked depth")
        if scene.camera is None or selector.pixel is None or selector.depth_m is None:
            raise Refusal("CAMERA_NEEDED", "a pixel needs its calibrated camera and depth")
        need(scene.camera.source == scene.route.target, "WRONG_FRAME", "the image is registered in another world frame")
        inferred = at_depth(scene.camera, Point(scene.camera.target, selector.pixel), selector.depth_m, 0, purpose=gate.expected.purpose)
        target = _world(scene, element)
        need(
            target is not None and math.dist(inferred.at, target.at) <= inferred.error + target.error + 1e-9,
            "TARGET_UNAVAILABLE",
            "the ray and depth do not reach the selection",
        )
    return element


def _project(p: Point, step: Rigid | View | None, purpose: str) -> Point | None:
    if isinstance(step, View):
        if step.source != p.frame:
            return None
        frame = step.target
    elif step is not None and step.flat and step.target == p.frame:
        frame = step.source
    else:
        return None
    got, refused = Chain([step]).trace(p, frame, purpose)
    return None if refused else got


def _sheet(point: Point | None, scale: float) -> Sheet | None:
    if point is None:
        return None
    x, y = point.at
    return x * scale, y * scale


def _gap(scene: InspectionScene, element: Element, permitted: frozenset[str]) -> float | None:
    if element.clearance_to not in permitted or element.world_mm is None or element.footprint_mm is None:
        return None
    other = next((e for e in scene.elements if e.id == element.clearance_to), None)
    if other is None or other.world_mm is None or other.footprint_mm is None:
        return None
    sizes = (*element.footprint_mm, *other.footprint_mm)
    if not all(type(size) is int and size > 0 for size in sizes) or not all(type(v) is int for v in other.world_mm):
        return None
    return math.hypot(
        *(
            max(0, abs(element.world_mm[axis] - other.world_mm[axis]) - (a + b) / 2)
            for axis, a, b in zip((0, 2), element.footprint_mm, other.footprint_mm, strict=True)
        )
    )


def _inspect(scene: InspectionScene, request: Request, element: Element, gate: Gate, stop: Callable[[], None]) -> Inspection:
    p = _world(scene, element)
    plan = section = photo = None
    route: tuple[RouteHit, ...] = ()
    queries = 0
    permitted = gate.expected.readable
    if p is not None:
        if _route_allowed(scene, gate):
            stop()
            route = tuple(RouteHit(s.branch, s.occurrence, s.s, s.off) for s in scene.route.stations(p.at, p.error + scene.route.error))
            queries = 1
        purpose = gate.expected.purpose
        steps = (
            scene.plan if "plan-frame" in permitted else None,
            scene.section if "section-frame" in permitted else None,
            scene.camera if "camera" in permitted else None,
        )
        views = []
        for step in steps:
            if step is not None:
                stop()
                queries += 1
            views.append(_project(p, step, purpose))
        plan, section, photo = views
    occurrence = request.selection.occurrence
    if occurrence is not None:
        need(type(occurrence) is int and any(s.occurrence == occurrence for s in route), "OCCURRENCE_UNAVAILABLE", "the chosen pass is unavailable")
    elif len(route) == 1:
        occurrence = route[0].occurrence
    cue_id = element.cue_id if element.cue_id in permitted else None
    return Inspection(
        element.id, element.world_mm, _sheet(plan, 1_000), _sheet(section, 1_000), route, occurrence,
        cue_id, element.cue_tick if cue_id else None, request.tick, request.variant, None if p is None else element.error_mm,
        _sheet(photo, 1), _gap(scene, element, permitted), queries,
        plan.error * 1_000 if plan else None, section.error * 1_000 if section else None, photo.error if photo else None,
    )  # fmt: skip


def _validate(scene: InspectionScene, request: Request, gate: Gate, current: Callable[[], Request | None]) -> None:
    _bound(scene, request, gate, current)
    need(type(request.tick) is int and 0 <= request.tick <= MAX_TICK, "TICK_REFUSED", "select an exact score tick")
    need(type(request.generation) is int and 0 <= request.generation <= MAX_TICK, "SELECTION_REFUSED", "invalid selection generation")
    need(
        "visitor-mode" in gate.expected.readable
        and "score-time" in gate.expected.readable
        and scene.axis.status == "known"
        and request.variant in scene.axis.choices,
        "VARIANT_REFUSED",
        "choose an available authored visitor mode",
    )
    need(
        request.section is None
        or ("section-frame" in gate.expected.readable and scene.section is not None and scene.section.source == request.section),
        "SECTION_NEEDED",
        "select the authored section",
    )


def inspect(
    scene: InspectionScene,
    request: Request,
    gate: Gate,
    *,
    current: Callable[[], Request | None],
    stop: Callable[[], None] = lambda: None,
) -> Inspection:
    _validate(scene, request, gate, current)
    result = _inspect(scene, request, _resolve(scene, request.selection, gate), gate, stop)
    _bound(scene, request, gate, current)
    return result


def _physical(scene: InspectionScene, element: Element, edit: Edit, gate: Gate) -> World:
    need(not element.locked and element.id in gate.expected.editable, "PREVIEW_REFUSED", "the selected element cannot move")
    p, step, delta = _world(scene, element), scene.plan, edit.plan_delta_mm
    if p is None:
        raise Refusal("DEPTH_NEEDED", "the selected element has no world position")
    if step is None:
        raise Refusal("SCALE_NEEDED", "the plan has no calibrated scale")
    need("plan-frame" in gate.expected.readable, "PURPOSE_REFUSED", "the plan is outside scope")
    need(step.flat and step.target == p.frame, "WRONG_FRAME", "the plan must use the authored world frame")
    if delta is None or len(delta) != 2 or not all(math.isfinite(v) for v in delta):
        raise Refusal("EDIT_REFUSED", "supply two finite plan millimetres")
    chain = Chain([step])
    authority = gate.expected.purpose
    paper = chain.carry(p, step.source, authority)
    need(paper.error == 0, "MEASUREMENT_UNCERTAIN", "the translation needs an exact drawing and anchor")
    moved = replace(paper, at=tuple(x + dx / 1_000 for x, dx in zip(paper.at, delta, strict=True)))
    raw = tuple(v * 1_000 for v in chain.carry(moved, p.frame, authority).at)
    need(
        len(raw) == 3 and all(abs(v) <= FARTHEST * 1_000 and abs(v - round(v)) <= 1e-6 for v in raw),
        "EDIT_REFUSED",
        "the movement is off the world millimetre grid",
    )
    x, y, z = (round(v) for v in raw)
    return x, y, z


def _move(id: str, world: World) -> dict[str, Json]:
    return {"type": "move", "id": id, "position": {axis: v / 1_000 for axis, v in zip("xyz", world, strict=True)}}


def preview(
    scene: InspectionScene,
    request: Request,
    edit: Edit,
    gate: Gate,
    *,
    current: Callable[[], Request | None],
    stop: Callable[[], None] = lambda: None,
) -> Preview:
    _validate(scene, request, gate, current)
    element = _resolve(scene, request.selection, gate)
    before = _inspect(scene, request, element, gate, stop)
    if edit.kind in {"display-zoom", "annotation", "grade", "camera"}:
        _bound(scene, request, gate, current)
        return Preview(before, before, (), ())
    need(edit.kind == "translate-plan" and request.selection.view == "plan", "EDIT_REFUSED", "choose a physical translation in the calibrated plan")
    stop()
    proposed = _physical(scene, element, edit, gate)
    if element.world_mm is None:
        raise Refusal("DEPTH_NEEDED", "the selected element has no world position")
    if proposed == element.world_mm:
        _bound(scene, request, gate, current)
        return Preview(before, before, (), ())
    derived = replace(request, selection=replace(request.selection, occurrence=None))
    after = _inspect(scene, derived, replace(element, world_mm=proposed), gate, stop)
    effects = None
    if (
        scene.scenario is not None
        and scene.partition == element.id
        and proposed[1:] == element.world_mm[1:]
        and "partition" in gate.expected.readable & gate.expected.editable
    ):
        scenario = scene.scenario
        need(
            (scenario.route, scenario.plan, scenario.section) == (scene.route, scene.plan, scene.section)
            and (scenario.partition_mm, *scenario.partition_yz_mm) == element.world_mm,
            "REFERENCE_MISMATCH",
            "the scenario and inspector must use the same route, drawings and partition anchor",
        )
        left, right = VariantChoice(request.variant), VariantChoice(request.variant, Change("partition", proposed[0]))
        effects = compare(scenario, scene.axis, left, right, request.tick, gate=gate, stop=stop)
    _bound(scene, request, gate, current)
    return Preview(before, after, (_move(element.id, proposed),), (_move(element.id, element.world_mm),), effects)


def summary(info: Inspection) -> str:
    """A plain text alternative for a product inspector or replay transcript."""
    where: Place | World | None
    rows = [info.element]
    for label, where, unit in (
        ("Plan", info.plan_mm, "mm"),
        ("Section", info.section_mm, "mm"),
        ("World", info.world_mm, "mm"),
        ("Camera", info.photo_px, "px"),
    ):
        coords = ", ".join(f"{v:.6g}" for v in where) if where is not None else None
        rows.append(f"{label} {coords} {unit}" if coords is not None else f"{label} unavailable")
    rows.extend(f"Occurrence {s.occurrence} on {s.branch} at {s.metres:g} m" for s in info.route)
    if info.cue_id is not None:
        rows.append(f"Cue {info.cue_id} at tick {info.cue_tick}")
    rows.append(f"Score tick {info.tick}, {info.variant} mode")
    return "\n".join(rows)
