"""Model-side read adapters for private Studio and gallery review sessions."""

from collections.abc import Callable, Mapping, Sequence
from dataclasses import dataclass, field
from fractions import Fraction
from typing import Any

from ...canonical import Json, canonical, digest_of, parse_json
from ...errors import Refusal, need
from ..journey import BoundJourney, view
from ..journey.bind import BoundBeat, BoundPath, Context
from ..journey.contract import Scenario
from ..schema import ExposureContext, bind_exposure
from ..schema.wire import HEX, choice, integer, items, text, token
from .contract import COMPARISON, MAX_PACKET, MAX_SLOTS, PACKET, PANEL_STATES, Authority, Live, Request, RouteChoice, Viewer, read_request
from .providers import CONCEPTS, FEATURES, HYPOTHESIS, RATINGS_SCHEMA, Sources, checked, concept_rows, feature_rows, hypothesis, rating_rows

type Recheck = Callable[[], None]


@dataclass(frozen=True, slots=True)
class ExposureAt:
    path: str
    scenario: str
    beat: str
    exposure: ExposureContext


@dataclass(frozen=True, slots=True)
class Caption:
    path: str
    scenario: str
    beat: str
    description: str
    source_sha256: str


@dataclass(frozen=True, slots=True)
class Scene:
    journey: BoundJourney
    context: Context
    exposures: tuple[ExposureAt, ...]
    sources: Sources = field(default_factory=Sources)
    captions: tuple[Caption, ...] = ()


@dataclass(frozen=True, slots=True)
class _Guard:
    viewer: Viewer
    request: Request
    authority: Authority
    live: Live

    def current(self) -> None:
        now = self.authority.verify(self.viewer, self.request.revision, self.request.generation)
        need(self.live == now and self.allowed("review", self.request.sha), "HANDOFF_STALE", "the private view or authority has changed")

    def allowed(self, use: str, subject: str) -> bool:
        return self.authority.permit(self.viewer, self.live, use, subject) is True

    def require(self, use: str, subject: str) -> None:
        need(self.allowed(use, subject), "HANDOFF_RIGHTS", "permission for this view or evidence was withdrawn")


def _open(viewer: Viewer, request: Request, authority: Authority, scene: Scene) -> _Guard:
    token(viewer.workspace)
    token(viewer.project)
    token(viewer.principal)
    expected = request.revision
    need(viewer.project == expected.project, "HANDOFF_RIGHTS", "the selected view belongs to another workspace")
    live = authority.verify(viewer, expected, request.generation)
    if live is None:
        raise Refusal("HANDOFF_RIGHTS", "private review is unavailable")
    need(live.workspace == viewer.workspace and live.visibility == "private-workspace",
         "HANDOFF_RIGHTS", "a private workspace is required")  # fmt: skip
    need(
        live.revision == expected == scene.journey.journey.revision and live.generation == request.generation,
        "HANDOFF_STALE",
        "the request is for another scene, take or generation",
    )
    need(type(live.immersive) is type(live.synthetic) is bool, "HANDOFF_SHAPE", "the review capability is invalid")
    integer(live.epoch)
    choice(live.panel, PANEL_STATES)
    token(live.panel_sha, HEX)
    guard = _Guard(viewer, request, authority, live)
    guard.current()
    _validate_scene(scene)
    return guard


def _validate_scene(scene: Scene) -> None:
    j, c = scene.journey.journey, scene.context
    r = j.revision
    graph = c.graph
    dims = c.dimensions
    need(
        (c.project, dims.project, dims.scene, dims.revision, dims.take, dims.graph, dims.policy, dims.digest())
        == (r.project, r.project, r.scene, r.number, r.take, r.graph_digest, r.policy, r.dimensions_digest),
        "HANDOFF_STALE",
        "the projection is for another immutable take",
    )
    need(
        graph.get("digest") == r.graph_digest
        and digest_of({key: value for key, value in graph.items() if key != "digest"}) == r.graph_digest
        and (graph.get("projectId"), graph.get("sceneId"), graph.get("revision"), graph.get("takeId"), graph.get("sceneDigest"))
        == (r.project, r.scene, r.number, r.take, r.take_digest)
        and (c.timeline.digest, c.wall_clock, c.wall_end) == (j.score.digest, j.score.clock, j.score.end),
        "HANDOFF_STALE",
        "the graph or timeline no longer matches the frozen journey",
    )
    scene.journey.current()


def _selection(scene: Scene, selection: RouteChoice) -> tuple[BoundPath, Scenario]:
    bound = scene.journey.selection(selection.path, selection.scenario)
    return bound, next(s for s in scene.journey.journey.scenarios if s.id == selection.scenario)


def _appropriate(path: BoundPath, scenario: Scenario, guard: _Guard) -> bool:
    modes = {*path.path.modes, *(("non-headset",) if scenario.modality not in ("AR", "VR") else ())}
    return set(guard.request.access) <= modes and (scenario.modality not in ("AR", "VR") or guard.live.immersive)


def _choose(scene: Scene, guard: _Guard) -> tuple[BoundPath, Scenario, str | None]:
    chosen, scenario = _selection(scene, guard.request.preferred)
    if _appropriate(chosen, scenario, guard):
        return chosen, scenario, None
    why = "immersive-unavailable" if scenario.modality in ("AR", "VR") and not guard.live.immersive else "access-alternative"
    if guard.request.fallback is None:
        raise Refusal("HANDOFF_ACCESS", "choose an available accessible presentation")
    alternate, view = _selection(scene, guard.request.fallback)
    need(
        view.modality not in ("AR", "VR")
        and _appropriate(alternate, view, guard)
        and {beat.beat.key for beat in alternate.beats} >= set(scene.journey.journey.essential),
        "HANDOFF_ACCESS",
        "the non-immersive fallback cannot deliver the required story or access mode",
    )
    return alternate, view, why


@dataclass(frozen=True, slots=True)
class _Scope:
    path: BoundPath
    scenario: Scenario
    beats: tuple[BoundBeat, ...]
    entities: Mapping[str, Mapping[str, Any]]


def _entities(scene: Scene) -> Mapping[str, Mapping[str, Any]]:
    return {entry["ref"]: entry for entry in scene.context.graph["entities"]}


def _exact_exposures(scene: Scene, scope: _Scope) -> dict[str, ExposureContext]:
    # Only the selected route and scenario can reach their source readers.
    need(len(scene.exposures) <= 144, "HANDOFF_LIMIT", "too many candidate exposures")
    slots = [slot for slot in scene.exposures if (slot.path, slot.scenario) == (scope.path.path.id, scope.scenario.id)]
    need(len(slots) <= MAX_SLOTS, "HANDOFF_LIMIT", "too many exposed beats")
    output: dict[str, ExposureContext] = {}
    for slot in slots:
        bound = next((entry for entry in scope.beats if entry.beat.id == slot.beat), None)
        need(bound is not None, "HANDOFF_EXPOSURE", "source exposure has no beat on this path")
        if bound is None:
            continue
        x, scene_context, s = slot.exposure, scene.context, scope.scenario
        beat = bound.beat
        need(
            beat.id not in output
            and (x.route_id, x.station_id, x.room_id)
            == (scope.entities[scope.path.path.route]["nativeKey"], scope.entities[beat.stop]["nativeKey"], bound.native_zone)
            and (x.scenario_id, x.variant_id, x.variant_value, x.variant_unit, x.modality) == (s.id, s.variant, s.value, s.unit, s.modality)
            and x.clock_id == scene.journey.journey.score.clock
            and beat.window.start <= x.start < x.end <= beat.window.end,
            "HANDOFF_EXPOSURE",
            "source exposure has the wrong station, clock, modality or scenario",
        )
        bind_exposure(
            x,
            project_id=scene_context.project,
            dimensions=scene_context.dimensions,
            graph=scene_context.graph,
            clock_end=Fraction(scene_context.wall_end),
        )
        output[beat.id] = x
    return output


def _permit_data(
    guard: _Guard,
    context: ExposureContext,
    kind: str,
    schema: str,
    raw: dict[str, Json],
    *,
    recheck: Callable[[], str | None],
    checks: list[Recheck],
    external: str | None = None,
) -> None:
    subject = digest_of([kind, context.digest(), checked(raw, schema, external=external)])
    guard.require(kind, subject)
    before = digest_of(raw)

    def verify() -> None:
        guard.require(kind, context.digest())
        guard.require(kind, subject)
        need(recheck() == before, "HANDOFF_STALE", "a selected evidence packet was replaced or withdrawn")

    checks.append(verify)


def _feature_hash(source: Scene, context: ExposureContext) -> str | None:
    current = source.sources.features(context)
    if current is None:
        return None
    raw = current.to_json()
    checked(raw, FEATURES, external=current.digest())
    return digest_of(raw)


def _raw_hash(projection: Mapping[str, Json] | None) -> str | None:
    return None if projection is None else digest_of(projection)


def _ratings_hash(scene: Scene, context: ExposureContext) -> str | None:
    report = scene.sources.ratings(context)
    return None if report is None else digest_of(report.json())


def _hypothesis_hash(scene: Scene, context: ExposureContext, sha: Json) -> str | None:
    found = [row for row in scene.sources.hypotheses(context) if row.get("sha256") == sha]
    return digest_of(found[0]) if len(found) == 1 else None


def _concepts(scene: Scene, scope: _Scope, context: ExposureContext, guard: _Guard, checks: list[Recheck]) -> list[Json] | None:
    if not guard.allowed("concepts", context.digest()) or (report := scene.sources.concepts(context)) is None:
        return None
    _permit_data(guard, context, "concepts", CONCEPTS, report, recheck=lambda: _raw_hash(scene.sources.concepts(context)), checks=checks)
    rows = concept_rows(report, context, guard.live)
    result: list[Json] = []
    for row in rows:
        if not isinstance(row, dict):
            raise Refusal("HANDOFF_EVIDENCE", "concept cannot be linked")
        for ref in row["targetRefs"]:
            target = scope.entities.get(ref)
            need(
                target is not None
                and target["status"] == "valid"
                and target["grant"]["status"] == "granted"
                and target["projectId"] == context.project_id
                and target["sceneId"] == context.scene_id
                and target["revision"] == context.revision
                and guard.allowed("element", digest_of(ref)),
                "HANDOFF_RIGHTS",
                "concept references an unavailable target",
            )

            def verify_target(subject: str = digest_of(ref)) -> None:
                guard.require("element", subject)

            checks.append(verify_target)
        result.append(row)
    return result


def _sections(scene: Scene, scope: _Scope, context: ExposureContext, guard: _Guard, checks: list[Recheck]) -> dict[str, Json]:
    x = context.digest()
    guard.require("exposure", x)

    def verify_exposure() -> None:
        guard.require("exposure", x)

    checks.append(verify_exposure)
    feature_status = "unavailable"
    measured: list[Json] = []
    if guard.allowed("features", x) and (feature := scene.sources.features(context)) is not None:
        raw = feature.to_json()
        _permit_data(
            guard, context, "features", FEATURES, raw, recheck=lambda: _feature_hash(scene, context), checks=checks, external=feature.digest()
        )
        measured = feature_rows(raw, context, guard.live)
        feature_status = "available"
    concepts = _concepts(scene, scope, context, guard, checks)
    hypotheses: list[Json] = []
    if guard.allowed("research", x):
        sources = scene.sources.hypotheses(context)
        need(len(sources) <= 12, "HANDOFF_LIMIT", "too many hypothesis records")
        seen: set[str] = set()
        for row in sources:
            sha = checked(row, HYPOTHESIS)
            need(sha not in seen, "HANDOFF_EVIDENCE", "repeated hypothesis record")
            seen.add(sha)

            def verify_hypothesis(stamp: str = sha) -> str | None:
                return _hypothesis_hash(scene, context, stamp)

            _permit_data(guard, context, "research", HYPOTHESIS, row, recheck=verify_hypothesis, checks=checks)
            hypotheses.append(hypothesis(row, context, guard.live))
    ratings: list[Json] = []
    state = guard.live.panel
    if state == "opted-in":
        state = "unavailable"
        if guard.allowed("ratings", x) and (report := scene.sources.ratings(context)) is not None:
            raw = report.json()
            _permit_data(guard, context, "ratings", RATINGS_SCHEMA, raw, recheck=lambda: _ratings_hash(scene, context), checks=checks)
            ratings = rating_rows(raw, context, guard.live, guard.request)
            state = "available" if any(isinstance(row, dict) and row["status"] == "reported" for row in ratings) else "insufficient"
    return {
        "exposureSha256": x,
        "exposure": context.to_json(),
        "locale": guard.request.locale,
        "occasion": guard.request.occasion,
        "measurementStatus": feature_status,
        "measurements": measured,
        "hypotheses": hypotheses,
        "concepts": concepts or [],
        "ratingStatus": state,
        "ratings": ratings,
    }


def _location(scene: Scene, guard: _Guard, scope: _Scope, anchor: BoundBeat) -> dict[str, Json]:
    b, r = anchor.beat, guard.request.revision
    window = {**b.window.to_json(), "clockId": scene.journey.journey.score.clock}
    return {
        "revision": r.to_json(), "pathId": scope.path.path.id, "routeRef": scope.path.path.route, "stopRef": b.stop, "zoneRef": b.zone,
        "scenario": scope.scenario.to_json(), "interval": window, "station": anchor.station.to_json(),
        "segmentM": None if anchor.route_segment is None else [str(t) for t in anchor.route_segment],
        "plan": anchor.plan.to_json(), "world": anchor.world.to_json(),
    }  # fmt: skip


def _captions(scene: Scene, scope: _Scope, guard: _Guard, checks: list[Recheck]) -> dict[str, Json]:
    need(len(scene.captions) <= 144, "HANDOFF_LIMIT", "too many authored captions")
    records: dict[str, Json] = {}
    for entry in scene.captions:
        if (entry.path, entry.scenario) != (scope.path.path.id, scope.scenario.id):
            continue
        description = text(entry.description, 400)
        sha = token(entry.source_sha256, HEX)
        subject = digest_of([guard.request.revision.to_json(), entry.path, entry.scenario, entry.beat, description, sha])
        need(
            entry.beat not in records and any(b.beat.id == entry.beat for b in scope.beats),
            "HANDOFF_ACCESS",
            "a caption does not have a unique authored beat",
        )
        if guard.allowed("caption", subject):
            records[entry.beat] = {"text": description, "sourceSha256": sha}

            def verify_caption(identifier: str = subject) -> None:
                guard.require("caption", identifier)

            checks.append(verify_caption)
    need(
        "captions" not in guard.request.access or bool(records),
        "HANDOFF_ACCESS",
        "there is no authorized caption for the requested presentation",
    )
    return records


def _beat(
    scene: Scene,
    guard: _Guard,
    scope: _Scope,
    beat: BoundBeat,
    extras: Json,
    *,
    caption: Json,
    element_refs: Sequence[str],
    authored: Mapping[str, Json],
) -> dict[str, Json]:
    b = beat.beat
    loc = _location(scene, guard, scope, beat)
    return {
        "beatId": b.id, "essentialId": b.key, "phase": b.phase, "location": loc, "locationSha256": digest_of(loc),
        "active": b.window.contains(guard.request.wall_tick),
        "authored": [
            {"basis": "authored", "readings": [item.to_json() for item in intent.record.readings]}
            for intent in beat.intents if intent.target.scenario == scope.scenario.id and intent.record is not None
        ],
        "authoredStatus": authored["targetStatus"], "authoredConflicts": authored["authorConflicts"],
        "elementRefs": element_refs,
        "cues": [{"ref": cue.ref, "channel": cue.channel, "window": cue.window.to_json(), "essential": cue.essential}
                 for cue, _ in beat.cues],
        "evidence": extras, "caption": caption,
    }  # fmt: skip


def _panel(state: str) -> dict[str, Json]:
    actions = ("opt-in", "skip") if state == "eligible" else ("skip", "withdraw") if state == "opted-in" else ()
    return {"state": state, "actions": actions, "voluntary": True, "purpose": "evaluation", "authority": "product"}


@dataclass(frozen=True, slots=True)
class Packet:
    _scene: Scene = field(repr=False)
    _guard: _Guard = field(repr=False)
    _checks: tuple[Recheck, ...] = field(repr=False)
    _body: str = field(repr=False)
    sha256: str

    def read(self) -> dict[str, Json]:
        self._guard.current()
        _validate_scene(self._scene)
        for check in self._checks:
            check()
        _validate_scene(self._scene)
        self._guard.current()
        value: dict[str, Json] = parse_json(self._body, MAX_PACKET)
        return value


def assemble(raw: bytes | str, *, viewer: Viewer, scene: Scene, authority: Authority) -> Packet:
    request = read_request(raw)
    guard = _open(viewer, request, authority, scene)
    need(request.wall_tick < scene.journey.journey.score.end, "HANDOFF_CLOCK", "selection lies beyond the half-open show")
    path, scenario, why = _choose(scene, guard)
    scope = _Scope(path, scenario, path.beats, _entities(scene))
    focus = request.focus
    if focus is not None and not any(b.beat.id == focus.beat for b in path.beats):
        need(why is not None, "HANDOFF_FOCUS", "the selected beat does not belong to this path")
        focus = None
    exposures = _exact_exposures(scene, scope)
    checks: list[Recheck] = []
    elements: dict[str, list[str]] = {}
    for anchor in path.beats:
        elements[anchor.beat.id] = []
        for ref in anchor.beat.objects:
            identifier = digest_of(ref)
            if guard.allowed("element", identifier):
                elements[anchor.beat.id].append(ref)

                def verify_element(subject: str = identifier) -> None:
                    guard.require("element", subject)

                checks.append(verify_element)
    captions = _captions(scene, scope, guard, checks)
    released_view = view(scene.journey, path.path.id, scenario.id, at=request.wall_tick)
    authored = items(released_view["beats"], len(path.beats), len(path.beats))
    rows: list[Json] = []
    for beat, authored_beat in zip(path.beats, authored, strict=True):
        need(
            isinstance(authored_beat, dict) and authored_beat.get("id") == beat.beat.id,
            "HANDOFF_SHAPE",
            "view beat does not match the authorized selection",
        )
        if not isinstance(authored_beat, dict):
            continue
        x = exposures.get(beat.beat.id)
        released = None if x is None else _sections(scene, scope, x, guard, checks)
        rows.append(
            _beat(
                scene, guard, scope, beat, released, caption=captions.get(beat.beat.id), element_refs=elements[beat.beat.id], authored=authored_beat
            )
        )
    body: dict[str, Json] = {
        "schema": PACKET, "audience": "private-workspace", "synthetic": guard.live.synthetic,
        "generation": request.generation, "revision": request.revision.to_json(),
        "workspaceScopeSha256": digest_of([viewer.workspace, viewer.project, guard.live.epoch]),
        "journeySha256": scene.journey.journey.digest(), "score": scene.journey.journey.score.to_json(),
        "selection": {"pathId": path.path.id, "scenario": scenario.to_json(), "wallTick": request.wall_tick,
                      "fallback": why, "access": path.path.modes,
                      "focus": None if focus is None else {"view": focus.view, "beatId": focus.beat}},
        "beats": rows, "panel": _panel(guard.live.panel), "prediction": {"status": "disabled", "reason": "independent-qualification-required"},
    }  # fmt: skip
    sha = digest_of(body)
    encoded = canonical({**body, "sha256": sha})
    need(len(encoded.encode()) <= MAX_PACKET, "HANDOFF_LIMIT", "review packet exceeds the client budget")
    packet = Packet(scene, guard, tuple(checks), encoded, sha)
    packet.read()
    return packet


def _measurement_index(rows: Sequence[Json]) -> dict[str, dict[str, Any]]:
    return {str(row["name"]): row for row in rows if isinstance(row, dict) and row["status"] == "known"}


def _changes(a: dict[str, Any], b: dict[str, Any]) -> list[Json]:
    left, right = a["evidence"], b["evidence"]
    if left is None or right is None:
        return []
    x, y = _measurement_index(left["measurements"]), _measurement_index(right["measurements"])
    keys = ("unit", "basis", "method", "calibrationSha256", "frameId")
    result: list[Json] = []
    for name in sorted(x.keys() & y.keys()):
        old, new = x[name], y[name]
        if all(old[k] == new[k] for k in keys):
            result.append({"name": name, "unit": old["unit"], "change": new["value"] - old["value"]})
    return result


def compare(before: Packet, after: Packet) -> dict[str, Json]:
    a, b = before._guard, after._guard
    need(a.viewer == b.viewer and a.request.revision.scene == b.request.revision.scene and a.live.synthetic == b.live.synthetic,
         "HANDOFF_RIGHTS", "comparison crosses viewer, project or evidence scope")  # fmt: skip
    grant = digest_of([before.sha256, after.sha256])
    a.require("compare", grant)
    b.require("compare", grant)
    left: dict[str, Any] = before.read()
    right: dict[str, Any] = after.read()
    mode_left, mode_right = (data["selection"]["scenario"]["modality"] for data in (left, right))
    by_key = [{row["essentialId"]: row for row in data["beats"] if row["essentialId"] is not None} for data in (left, right)]
    rows: list[Json] = [
        {"essentialId": key, "beforeLocationSha256": by_key[0][key]["locationSha256"], "afterLocationSha256": by_key[1][key]["locationSha256"],
         "changed": [name for name in ("interval", "scenario", "station", "plan", "world")
                     if by_key[0][key]["location"][name] != by_key[1][key]["location"][name]],
         "measurements": _changes(by_key[0][key], by_key[1][key]) if mode_left == mode_right else []}
        for key in sorted(by_key[0].keys() & by_key[1].keys())
    ]  # fmt: skip
    body: dict[str, Json] = {
        "schema": COMPARISON, "before": {"reviewSha256": before.sha256, "revision": left["revision"], "selection": left["selection"]},
        "after": {"reviewSha256": after.sha256, "revision": right["revision"], "selection": right["selection"]},
        "beats": rows, "ratings": "separate-cohorts" if mode_left != mode_right else "separate-take-or-scenario",
        "prediction": "disabled",
    }  # fmt: skip
    before.read()
    after.read()
    a.require("compare", grant)
    b.require("compare", grant)
    return {**body, "sha256": digest_of(body)}
