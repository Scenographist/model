"""Revision-bound scenography review using the existing stage, cue and route evaluators."""

from collections.abc import Callable, Mapping
from dataclasses import asdict, dataclass, replace
from fractions import Fraction
from math import hypot
from typing import Any, Literal

from ...canonical import Json, canonical, digest_of, parse_json, sha256_hex
from ...errors import Refusal, need
from ...evaluation import cue_proposals
from ...planner.solver import UNCHANGED, Solver, confirm, solve
from . import MAX_WORK, Assignment, Cue, Plan, Point, Stage, ViewReading, _digest, _frame, _in_cue, _mask_arrays, _point, _view, evaluate


@dataclass(frozen=True, slots=True)
class Scope:
    project: str
    scene: str
    revision: int
    package_sha256: str
    grant_sha256: str
    policy_sha256: str


@dataclass(frozen=True, slots=True)
class Sync:
    event: str
    offset_frames: int = 0


@dataclass(frozen=True, slots=True)
class Link:
    stage_cue: str
    score_cue: str
    simultaneous: tuple[Sync, ...] = ()
    displays: tuple[str, ...] = ()


@dataclass(frozen=True, slots=True)
class Display:
    id: str
    corners: tuple[Point, Point, Point, Point]
    views: tuple[str, ...]
    source: str


@dataclass(frozen=True, slots=True)
class Look:
    cue: str
    colour: str
    intent: str


@dataclass(frozen=True, slots=True)
class FixturePosition:
    fixture: str
    station: float


@dataclass(frozen=True, slots=True)
class Blocking:
    mark: str
    keys: tuple[tuple[int, Point], ...]


@dataclass(frozen=True, slots=True)
class CueDesign:
    cue: str
    start: int
    end: int
    fade_frames: int
    focus: str | None
    assignments: tuple[Assignment, ...]
    active_masks: tuple[str, ...] | None

    @classmethod
    def from_cue(cls, cue: Cue) -> "CueDesign":
        return cls(cue.id, cue.start, cue.end, cue.fade_frames, cue.focus, cue.assignments, cue.active_masks)


@dataclass(frozen=True, slots=True)
class Brief:
    stage: Stage
    cues: tuple[Cue, ...]
    frames: tuple[int, ...]
    score: Mapping[str, Json]
    links: tuple[Link, ...]
    displays: tuple[Display, ...] = ()
    looks: tuple[Look, ...] = ()
    stations: tuple[FixturePosition, ...] = ()
    blocking: tuple[Blocking, ...] = ()
    route_question: Mapping[str, Json] | None = None
    cue_designs: tuple[CueDesign, ...] = ()

    @property
    def sha256(self) -> str:
        body = asdict(self)
        if not self.cue_designs:
            del body["cue_designs"]
        return digest_of(_wire(body))


@dataclass(frozen=True, slots=True)
class Finding:
    level: Literal["conflict", "manual"]
    code: str
    subject: str


@dataclass(frozen=True, slots=True)
class Edit:
    kind: Literal["fixture-station", "mark-keys", "cue-design"]
    id: str
    before: Json
    after: Json


@dataclass(frozen=True, slots=True)
class DisplayReading:
    cue: str
    frame: int
    display: str
    view: str
    corners: tuple[ViewReading, ...]


@dataclass(frozen=True, slots=True)
class SyncReading:
    stage_cue: str
    score_cue: str
    event: str
    expected_tick: str | None
    event_tick: int | None
    residual_ticks: str | None


@dataclass(frozen=True, slots=True)
class Review:
    scope: Scope
    stage_revision: str
    state: Literal["review", "manual", "failed"]
    before: Plan
    proposed: Plan
    timing: Mapping[str, Json]
    route: Mapping[str, Json] | None
    displays: tuple[DisplayReading, ...]
    looks: tuple[Look, ...]
    edits: tuple[Edit, ...]
    undo: tuple[Edit, ...]
    findings: tuple[Finding, ...]
    sources: tuple[str, ...]
    synchronization: tuple[SyncReading, ...] = ()

    def to_json(self) -> dict[str, Json]:
        body = {
            "schema": "scenographist-model.stage-production-review/v1",
            "automaticEditMayContinue": False,
            "deviceDispatch": False,
            "lightModel": "sampled full-output direct light with separate creative role and fade scaling",
            "colourModel": "creative preview intent",
            **asdict(self),
        }
        wire = {key: _wire(value) for key, value in body.items()}
        return {**wire, "sha256": digest_of(wire)}


def _wire(value: Any) -> Json:
    if isinstance(value, Fraction):
        return str(value)
    if isinstance(value, dict):
        return {key: _wire(item) for key, item in value.items()}
    if isinstance(value, list | tuple):
        return [_wire(item) for item in value]
    if value is None or isinstance(value, bool | str | int | float):
        return value
    raise Refusal("STAGING_REFUSED", "invalid value in stage receipt")


def _timing(
    brief: Brief, scope: Scope, scheduled: tuple[Cue, ...], edits: tuple[Edit, ...]
) -> tuple[dict[str, Json], list[Finding], tuple[SyncReading, ...]]:
    raw = parse_json(canonical(brief.score))
    try:
        scene = cue_proposals.read_scene(raw)
    except (KeyError, TypeError, AttributeError, ValueError, IndexError) as error:
        raise Refusal("STAGING_SCORE_REFUSED", "invalid score data in the frozen package") from error
    need(
        (scene.project, scene.id, scene.revision) == (scope.project, scope.scene, scope.revision),
        "STALE_STAGING",
        "the score belongs to another frozen revision",
    )
    cues = {cue.id: cue for cue in scheduled}
    ids = {link.stage_cue for link in brief.links}
    need(
        ids == cues.keys() and len(brief.links) == len(ids) == len({link.score_cue for link in brief.links}),
        "STAGING_LINK_REFUSED",
        "each stage cue must have one distinct score cue",
    )
    findings: list[Finding] = []
    edited = {edit.id for edit in edits}
    for key, anchor in scene.anchors.items():
        if edited & anchor.depends:
            findings.append(Finding("manual", "STALE_CUE_ANCHOR", key))
    for rule in scene.rules:
        geometry = {edge[key] for edge in (rule.first, rule.then) for key in ("from", "heardAt") if isinstance(edge.get(key), str)}
        if geometry & edited:
            findings.append(Finding("manual", "STALE_CUE_GEOMETRY", rule.id))
    wishes: list[Json] = []
    rate = brief.stage.rate
    if rate != Fraction(scene.frames.num, scene.frames.den):
        findings.append(Finding("conflict", "STAGE_SCORE_FRAME_RATE", scene.id))
    for link in sorted(brief.links, key=lambda value: value.stage_cue):
        cue = cues[link.stage_cue]
        score_cue = scene.cues.get(link.score_cue)
        if score_cue is None or score_cue.kind != "time":
            findings.append(Finding("manual", "STAGE_CUE_NOT_FIXED", link.score_cue))
            continue
        if scene.per_second is not None and Fraction(cue.end, rate) * scene.per_second > scene.duration:
            findings.append(Finding("conflict", "STAGE_CUE_OUTSIDE_SCORE", link.stage_cue))
        wishes.append({"cue": link.score_cue, "at": {"value": cue.start, "unit": "frame", "rate": [rate.numerator, rate.denominator]}})
    request = {
        "schema": cue_proposals.REQUEST,
        "base": {"projectId": scene.project, "sceneId": scene.id, "revision": scene.revision, "sha256": scene.sha256},
        "cues": wishes,
    }
    receipt = cue_proposals.check(raw, request, None)
    if receipt["verdict"] in ("conflict", "refused"):
        findings.append(Finding("conflict", "CUE_VERIFIER_REFUSED", scene.id))
    else:
        findings.extend(_standing(scene, receipt, brief.links))
        if receipt["verdict"] in ("ask", "manual"):
            findings.append(Finding("manual", "CUE_VERIFIER_HANDOFF", scene.id))
    readings, sync_findings = _synchronization(brief, scene, receipt)
    return receipt, [*findings, *sync_findings], readings


def _verified_times(report: Mapping[str, Json]) -> dict[str, int]:
    rows: Any = report.get("cues")
    return {row["cue"]: row["to"]["tick"] for row in rows} if isinstance(rows, list) else {}


def _synchronization(brief: Brief, scene: cue_proposals.Scene, report: Mapping[str, Json]) -> tuple[tuple[SyncReading, ...], list[Finding]]:
    scheduled = _verified_times(report) if report["verdict"] in ("nothing", "manual") else {}
    per_second = scene.per_second
    readings, findings = [], []
    linked_score_cues = {link.score_cue for link in brief.links}
    for link in sorted(brief.links, key=lambda value: value.stage_cue):
        companions = link.simultaneous
        need(
            len(companions) <= 16 and len({sync.event for sync in companions}) == len(companions)
            and all(sync.event and sync.event != link.score_cue and type(sync.offset_frames) is int
                    and abs(sync.offset_frames) <= 10_000_000 for sync in companions),
            "STAGING_LINK_REFUSED",
            "invalid, repeated or self-referential companion events",
        )  # fmt: skip
        start = scheduled.get(link.score_cue)
        for sync in companions:
            other = scene.cues.get(sync.event)
            expected = None if start is None or per_second is None else start + Fraction(sync.offset_frames, brief.stage.rate) * per_second
            actual = scheduled.get(sync.event)
            if sync.event not in linked_score_cues and other is not None and other.kind == "time":
                actual = other.at
            residual = actual - expected if actual is not None and expected is not None else None
            readings.append(
                SyncReading(
                    link.stage_cue,
                    link.score_cue,
                    sync.event,
                    str(expected) if expected is not None else None,
                    actual,
                    str(residual) if residual is not None else None,
                )
            )
            if residual is None:
                findings.append(Finding("manual", "COMPANION_TIME_UNKNOWN", sync.event))
            elif residual:
                findings.append(Finding("conflict", "COMPANION_OUT_OF_SYNC", sync.event))
    return tuple(readings), findings


def _standing(scene: cue_proposals.Scene, report: Mapping[str, Json], links: tuple[Link, ...]) -> list[Finding]:
    """The verifier reports edits. Stage review also exposes standing conflicts on the relevant tracks."""
    findings = []
    count = report.get("ruleCount")
    if isinstance(count, Mapping) and count.get("openBefore"):
        findings.append(Finding("manual", "STANDING_CUE_RULE_UNRESOLVED", scene.id))
    if scene.per_second is None:
        return findings
    changes = _verified_times(report)
    cues = {key: replace(cue, at=changes[key]) if key in changes else cue for key, cue in scene.cues.items()}
    active = {link.score_cue for link in links} | {event.event for link in links for event in link.simultaneous}
    starts = cue_proposals._starts(scene, cues, {})
    silent = cue_proposals._silent(replace(scene, cues=cues), {})
    audible = {key: cue for key, cue in cues.items() if silent.get(key) != "ZONE_CUE_WOULD_NOT_FIRE"}
    overlaps = cue_proposals._clashes(audible, active, starts)
    for (track, first, second), code in sorted(overlaps.items())[: cue_proposals.MAX_LISTED]:
        level: Literal["manual", "conflict"] = "manual" if code == "TRACK_UNCERTAIN" else "conflict"
        findings.append(Finding(level, code, f"{track}/{first}/{second}"))
    if len(overlaps) > cue_proposals.MAX_LISTED:
        has_conflicts = any(code != "TRACK_UNCERTAIN" for code in overlaps.values())
        findings.append(Finding("conflict" if has_conflicts else "manual", "CUE_OVERLAP_REPORT_LIMIT", scene.id))
    return findings


def _edited(brief: Brief) -> tuple[Stage, tuple[Edit, ...]]:
    stage = brief.stage
    fixtures, marks = {f.id: f for f in stage.fixtures}, {m.id: m for m in stage.marks}
    stations, paths = {f.fixture: f.station for f in brief.stations}, {m.mark: m.keys for m in brief.blocking}
    need(
        len(stations) == len(brief.stations) <= 32
        and stations.keys() <= fixtures.keys()
        and len(paths) == len(brief.blocking) <= 32
        and paths.keys() <= marks.keys(),
        "STAGING_EDIT_REFUSED",
        "edit must address an existing fixture or mark once",
    )
    need(
        all(not fixtures[key].locked_station or value == fixtures[key].station for key, value in stations.items()),
        "STAGING_EDIT_REFUSED",
        "the authored fixture station is locked",
    )
    edits = tuple(
        Edit("fixture-station", key, fixtures[key].station, value) for key, value in sorted(stations.items()) if fixtures[key].station != value
    ) + tuple(Edit("mark-keys", key, _wire(marks[key].keys), _wire(keys)) for key, keys in sorted(paths.items()) if marks[key].keys != keys)
    return replace(
        stage,
        fixtures=tuple(replace(f, station=stations[f.id]) if f.id in stations else f for f in stage.fixtures),
        marks=tuple(replace(m, keys=paths[m.id]) if m.id in paths else m for m in stage.marks),
    ), edits


def _schedule(brief: Brief) -> tuple[tuple[Cue, ...], tuple[Edit, ...], tuple[Finding, ...], bool]:
    designs = {design.cue: design for design in brief.cue_designs}
    need(
        len(designs) == len(brief.cue_designs) <= 32
        and designs.keys() <= {cue.id for cue in brief.cues}
        and all(_frame(frame) for design in designs.values() for frame in (design.start, design.end, design.fade_frames)),
        "STAGING_EDIT_REFUSED",
        "cue designs must address an existing cue once and use valid whole frames",
    )
    cues, edits, findings = [], [], []
    route_stale = False
    masks = {mask.id for mask in brief.stage.masks}
    for cue in brief.cues:
        previous = CueDesign.from_cue(cue)
        design = designs.get(cue.id, previous)
        if design == previous:
            cues.append(cue)
            continue
        moved = design.start != cue.start
        previously_active = masks if cue.active_masks is None else set(cue.active_masks)
        active = masks if design.active_masks is None else set(design.active_masks)
        route_stale |= previously_active != active or (bool(active) and (moved or cue.end != design.end))
        if moved and cue.observed_start is not None:
            findings.append(Finding("manual", "RETIME_OBSERVATION_STALE", cue.id))
        cues.append(replace(
            cue, start=design.start, end=design.end, fade_frames=design.fade_frames, focus=design.focus,
            assignments=design.assignments, active_masks=design.active_masks, observed_start=None if moved else cue.observed_start,
        ))  # fmt: skip
        edits.append(Edit("cue-design", cue.id, _wire(asdict(previous)), _wire(asdict(design))))
    return tuple(cues), tuple(edits), tuple(findings), route_stale


def _displays(brief: Brief, plan: Plan, cues: tuple[Cue, ...]) -> tuple[tuple[DisplayReading, ...], tuple[Finding, ...]]:
    displays = {display.id: display for display in brief.displays}
    views = {v.id: v for v in brief.stage.views}
    links = {link.stage_cue: link.displays for link in brief.links}
    need(
        len(displays) == len(brief.displays) <= 16 and all(
            _digest(d.source) and bool(d.id) and len(d.corners) == len(set(d.corners)) == 4 and all(_point(p) for p in d.corners)
            and 0 < len(d.views) == len(set(d.views)) <= 16 and set(d.views) <= views.keys()
            for d in displays.values()
        )
        and all(len(ids) == len(set(ids)) <= 16 and set(ids) <= displays.keys() for ids in links.values()),
        "STAGING_DISPLAY_REFUSED",
        "a display needs four distinct surveyed corners and named views",
    )  # fmt: skip
    count = sum(sum(4 * len(displays[id_].views) for id_ in links[sample.cue]) for sample in plan.samples)
    work = count * max(1, sum(len(mask.faces) for mask in brief.stage.masks))
    need(count <= 4096 and plan.work + work <= MAX_WORK, "STAGING_BUDGET", "display visibility exceeds the staging work allowance")
    masks = _mask_arrays(brief.stage)
    arrays = {cue.id: _in_cue(masks, cue.active_masks) for cue in cues}
    front = brief.stage.front
    length = hypot(*front)
    left = (front[2] / length, 0.0, -front[0] / length)
    held = {cue.id for cue in cues if cue.manual_hold}
    readings = []
    findings = []
    for sample in plan.samples:
        for id_ in links[sample.cue]:
            display = displays[id_]
            for view in display.views:
                corners = tuple(_view(views[view], point, left, arrays[sample.cue], sample.cue in held) for point in display.corners)
                readings.append(DisplayReading(sample.cue, sample.frame, id_, view, corners))
                if any(corner.visible is not True for corner in corners):
                    findings.append(Finding("manual", "DISPLAY_NOT_FULLY_WITNESSED", f"{sample.cue}@{sample.frame}/{id_}/{view}"))
    return tuple(readings), tuple(findings)


def _route(
    brief: Brief, scope: Scope, solver: Solver | None, edits: tuple[Edit, ...], guard: Callable[[], None], *, changed_scenery: bool
) -> tuple[Mapping[str, Json] | None, Finding | None]:
    if brief.route_question is None:
        return None, Finding("manual", "ROUTE_NOT_CHECKED", scope.scene)
    raw = canonical(brief.route_question).encode()
    q = parse_json(raw)
    need(
        isinstance(q, dict) and isinstance(q.get("scene"), dict) and q["scene"].get("id") == scope.scene
        and q["scene"].get("revision") == q.get("revision") == scope.revision and q.get("freedoms") == []
        and isinstance(q["scene"].get("solids", []), list)
        and all(isinstance(solid, dict) and isinstance(solid.get("id"), str) for solid in q["scene"].get("solids", []))
        and isinstance(q.get("limits"), list) and 0 < len(q["limits"]) <= 32
        and all(
            isinstance(rule, dict) and rule.get("kind") == "route" and isinstance(rule.get("id"), str)
            and bool(rule["id"]) and isinstance(rule.get("routeId"), str) and bool(rule["routeId"])
            for rule in q["limits"]
        ),
        "STAGING_ROUTE_REFUSED",
        "route review must use this frozen scene, explicit route limits and no edit freedoms",
    )  # fmt: skip
    if changed_scenery or {edit.id for edit in edits} & {solid["id"] for solid in q["scene"].get("solids", ())}:
        return None, Finding("manual", "STALE_ROUTE_GEOMETRY", scope.scene)
    if solver is None:
        return None, Finding("manual", "ROUTE_WORKER_UNAVAILABLE", scope.scene)
    answer = solve(solver, raw, guard)
    report: dict[str, Json] = {
        "questionSha256": sha256_hex(raw), "workerSha256": solver.sha256, "answerSha256": answer.answer_sha256,
        "status": answer.status, "limits": [rule["id"] for rule in q["limits"]], "conflicts": answer.conflicts,
    }  # fmt: skip
    if len(answer.alternatives) == 1 and answer.alternatives[0].id == UNCHANGED and not answer.alternatives[0].moves:
        report["confirmationSha256"] = confirm(solver, raw, answer.alternatives, guard)
        return report, None
    if answer.status == "infeasible":
        return report, Finding("conflict", "REQUIRED_ROUTE_BLOCKED", scope.scene)
    return report, Finding("manual", "REQUIRED_ROUTE_UNRESOLVED", scope.scene)


def prepare(
    brief: Brief,
    scope: Scope,
    live: Callable[[], Scope | None],
    *,
    solver: Solver | None = None,
    stop: Callable[[], None] = lambda: None,
) -> Review:
    """Return one offline review package. Product and stage operators own any subsequent action."""

    def guard() -> None:
        stop()
        need(live() == scope, "STALE_STAGING", "the staging grant or revision changed")

    guard()
    need(
        bool(scope.project and scope.scene)
        and type(scope.revision) is int
        and scope.revision >= 0
        and _digest(scope.grant_sha256)
        and _digest(scope.policy_sha256)
        and brief.sha256 == scope.package_sha256,
        "STALE_STAGING",
        "the stage, timing, routes and requested edits must match the admitted package",
    )
    ids = {cue.id for cue in brief.cues}
    need(
        len(brief.looks) <= 128
        and len({look.cue for look in brief.looks}) == len(brief.looks)
        and all(
            look.cue in ids
            and len(look.colour) == 7
            and look.colour.startswith("#")
            and all(c in "0123456789abcdefABCDEF" for c in look.colour[1:])
            and 0 < len(look.intent) <= 256
            for look in brief.looks
        ),
        "STAGING_LOOK_REFUSED",
        "creative colour needs a named cue, RGB intent and a bounded description",
    )
    before = evaluate(brief.stage, brief.cues, brief.frames)
    changed, spatial_edits = _edited(brief)
    scheduled, cue_edits, cue_findings, changed_scenery = _schedule(brief)
    edits = (*spatial_edits, *cue_edits)
    proposed = evaluate(changed, scheduled, brief.frames) if edits else before
    timing, findings, synchronization = _timing(brief, scope, scheduled, edits)
    findings.extend(cue_findings)
    displays, display_findings = _displays(brief, proposed, scheduled)
    findings.extend(display_findings)
    route, route_finding = _route(brief, scope, solver, edits, guard, changed_scenery=changed_scenery)
    if route_finding:
        findings.append(route_finding)
    for cue, drift in proposed.cue_drift:
        if drift:
            findings.append(Finding("conflict", "OBSERVED_FRAME_DRIFT", cue))
    if proposed.state == "failed":
        findings.append(Finding("conflict", "STAGE_SAMPLE_FAILED", scope.scene))
    elif proposed.state == "hold":
        findings.append(Finding("manual", "STAGE_SAMPLE_UNRESOLVED", scope.scene))
    if edits or brief.looks or proposed.alternatives:
        findings.append(Finding("manual", "STAGING_PRODUCT_HANDOFF", scope.scene))
    undo = tuple(replace(edit, before=edit.after, after=edit.before) for edit in reversed(edits))
    dependencies = {brief.stage.revision, digest_of(brief.score), *(f.beam.source for f in brief.stage.fixtures if f.beam)}
    dependencies.update(display.source for display in brief.displays)
    if brief.route_question is not None:
        dependencies.add(digest_of(brief.route_question))
    sources = tuple(sorted(dependencies))
    state: Literal["review", "manual", "failed"] = "failed" if any(f.level == "conflict" for f in findings) else "manual" if findings else "review"
    answer = Review(
        scope,
        brief.stage.revision,
        state,
        before,
        proposed,
        timing,
        route,
        displays,
        brief.looks,
        edits,
        undo,
        tuple(findings),
        sources,
        synchronization,
    )
    guard()
    return answer


@dataclass(frozen=True, slots=True)
class ExportUse:
    intended_use: str
    commercial: bool
    recipient: str
    venue: str
    territory: str


@dataclass(frozen=True, slots=True)
class ExportApproval:
    review_sha256: str
    use: ExportUse
    sources: tuple[str, ...]
    rights_receipt: str


def release_review(
    review: Review,
    live: Callable[[], Scope | None],
    approval: ExportApproval,
    current_export: Callable[[], ExportApproval | None],
) -> dict[str, Json]:
    """The existing rights and review authorities must attest this exact export as a human-readable report."""
    report = review.to_json()
    use = approval.use
    need(live() == review.scope, "STALE_STAGING", "the evaluation grant or frozen revision changed")
    need(
        review.state != "failed"
        and approval.review_sha256 == report["sha256"]
        and approval.sources == review.sources
        and _digest(approval.rights_receipt)
        and type(use.commercial) is bool
        and all(0 < len(value) <= 160 for value in (use.intended_use, use.recipient, use.venue, use.territory))
        and current_export() == approval,
        "STAGING_EXPORT_REFUSED",
        "a current use-specific export approval and all source rights are required",
    )
    body: dict[str, Json] = {
        "schema": "scenographist-model.stage-paper/v1", "format": "offline-review", "deviceDispatch": False,
        "approval": _wire(asdict(approval)), "report": report,
    }  # fmt: skip
    paper = {**body, "sha256": digest_of(body)}
    need(live() == review.scope and current_export() == approval, "STAGING_EXPORT_REFUSED", "the export approval or revision changed before release")
    return paper
