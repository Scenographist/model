"""Reversible previews over the incumbent planner, scene and authored journey."""

from collections.abc import Callable, Mapping, Sequence
from dataclasses import dataclass, replace
from fractions import Fraction
from math import dist, isfinite, prod
from typing import Any

from ...canonical import Json, canonical, digest_of
from ...data.candidates import make
from ...data.scene import Op
from ...design.experience_score import Story, Variant, audit
from ...errors import Refusal, need
from ...planner.baseline import gate, revision_of
from ...planner.pipeline import Outside, Ranking, Request, run
from ..journey import BoundJourney, preview_edit, view
from ..journey import Context as JourneyContext
from ..journey.contract import PHASES
from ..schema import ExposureContext, bind_exposure
from ..schema.wire import choice, token
from .brief import CHANNELS

APPROACHES = (
    "open-sightline",
    "lower-contrast",
    "raise-contrast",
    "quiet-layer",
    "staged-reveal",
    "visitor-choice",
    "slow-dwell",
    "threshold",
    "texture",
    "small-discovery",
    "non-headset",
)
MAX_CONTROLS = 24


@dataclass(frozen=True, slots=True)
class Selection:
    path: str
    scenario: str
    exposure: ExposureContext

    def wire(self) -> dict[str, Json]:
        return {"pathId": self.path, "scenarioId": self.scenario, "exposure": self.exposure.to_json()}


@dataclass(frozen=True, slots=True)
class Spatial:
    id: str
    channel: str
    approach: str
    target: str
    operation: str
    offset: tuple[float, float, float] | None = None
    material: str | None = None

    def wire(self) -> dict[str, Json]:
        return {
            "id": self.id, "channel": self.channel, "approach": self.approach, "target": self.target,
            "operation": self.operation, "offset": self.offset, "material": self.material,
        }  # fmt: skip


@dataclass(frozen=True, slots=True)
class Presentation:
    id: str
    channel: str
    approach: str
    target: str
    selection: Selection

    def wire(self) -> dict[str, Json]:
        return {
            "id": self.id, "channel": self.channel, "approach": self.approach, "target": self.target,
            "selection": self.selection.wire(),
        }  # fmt: skip


@dataclass(frozen=True, slots=True)
class Editorial:
    id: str
    channel: str
    approach: str
    target: str
    phase: str

    def wire(self) -> dict[str, Json]:
        return {"id": self.id, "channel": self.channel, "approach": self.approach, "target": self.target, "phase": self.phase}


type Control = Spatial | Presentation | Editorial
type Permission = Callable[[str, str, str], bool]
type StoryFor = Callable[[Selection, str], tuple[Story, Variant] | None]


@dataclass(frozen=True, slots=True)
class Context:
    source: BoundJourney
    journey: JourneyContext
    present: Selection
    planner: Request
    outside: Outside
    controls: tuple[Control, ...]
    authorize: Permission
    story: StoryFor | None = None
    presentation_verified: Callable[[Selection, str], bool] = lambda *_: False


@dataclass(frozen=True, slots=True)
class Preview:
    kind: str
    targets: tuple[str, ...]
    before: str
    after: str
    forward: Json
    inverse: Json
    after_exposure: ExposureContext
    physical: tuple[Json, ...]
    access: tuple[str, ...]

    def wire(self) -> dict[str, Json]:
        return {
            "kind": self.kind, "targetRefs": self.targets, "beforeSha256": self.before, "afterSha256": self.after,
            "forward": self.forward, "inverse": self.inverse, "application": "review-preview", "exposureSha256": self.after_exposure.digest(),
        }  # fmt: skip

    def digest(self) -> str:
        return digest_of(self.wire())


def _node(context: Context, ref: str, kinds: Sequence[str]) -> Mapping[str, Any]:
    rows = [node for node in context.journey.graph["entities"] if node.get("ref") == ref]
    need(len(rows) == 1, "CONCEPT_REFERENCE", "graph entity is missing or ambiguous")
    row: Mapping[str, Any] = rows[0]
    r = context.source.journey.revision
    need(
        row["kind"] in kinds
        and row["status"] == "valid"
        and row["grant"]["status"] == "granted"
        and (row["projectId"], row["sceneId"], row["revision"]) == (r.project, r.scene, r.number),
        "CONCEPT_REFERENCE",
        "the graph entity is withheld, stale or of the wrong kind",
    )
    return row


class Checked:
    """One bounded run with a pinned brief, scene, allowed control catalogue and current authority."""

    def __init__(self, context: Context, brief: str, extent: str | None) -> None:
        self.context = context
        self.brief = brief
        self.extent = extent
        rows = context.controls
        need(
            len(rows) <= MAX_CONTROLS and len({token(row.id) for row in rows}) == len(rows),
            "CONCEPT_BUDGET",
            "options exceed the bounded catalogue or repeat an identity",
        )
        for row in rows:
            choice(row.channel, CHANNELS)
            choice(row.approach, APPROACHES)
            need(len(row.target) <= 512, "CONCEPT_REFERENCE", "reference is too long")
        self.catalogue = digest_of([row.wire() for row in rows])
        self.start = context.outside.clock()
        self.current()

    def current(self) -> None:
        c = self.context
        need(
            not c.outside.cancelled() and c.outside.clock() - self.start < 8, "CONCEPT_BUDGET", "concept preview stopped or exceeded its time budget"
        )
        c.source.current()
        r = c.source.journey.revision
        q = c.planner
        here = c.outside.live()
        need(
            (q.project, q.task.scene.id, q.task.scene.revision, q.document_sha256) == (r.project, r.scene, r.number, r.take_digest)
            and (here.scene, here.document_sha256, here.epoch) == (revision_of(q.task), q.document_sha256, q.epoch),
            "CONCEPT_REVISION",
            "the planner, journey and live frozen take disagree",
        )
        graph = c.journey.graph
        need(
            graph.get("digest") == r.graph_digest and digest_of({k: v for k, v in graph.items() if k != "digest"}) == r.graph_digest,
            "CONCEPT_REVISION",
            "the graph has changed since binding",
        )
        need(
            c.authorize(c.present.exposure.digest(), self.brief, self.catalogue) is True,
            "CONCEPT_AUTHORITY",
            "the brief and allowed controls no longer share authority",
        )

    def selection(self, selection: Selection, preferences: tuple[str, ...]) -> tuple[dict[str, Json], tuple[str, ...]]:
        c = self.context
        b = c.source.selection(selection.path, selection.scenario)
        r = c.source.journey.revision
        ctx = selection.exposure
        bind_exposure(ctx, project_id=r.project, dimensions=c.journey.dimensions, graph=c.journey.graph, clock_end=Fraction(c.journey.wall_end))
        original = c.present.exposure
        need(
            (ctx.project_id, ctx.scene_id, ctx.revision, ctx.take_id, ctx.take_sha256, ctx.graph_sha256, ctx.policy_sha256, ctx.instrument)
            == (original.project_id, original.scene_id, original.revision, original.take_id, original.take_sha256, original.graph_sha256,
                original.policy_sha256, original.instrument),
            "CONCEPT_REVISION", "the selected scenario belongs to a different frozen presentation",
        )  # fmt: skip
        scenario = next(s for s in c.source.journey.scenarios if s.id == selection.scenario)
        need(
            (ctx.scenario_id, ctx.variant_id, ctx.variant_value, ctx.variant_unit, ctx.modality)
            == (scenario.id, scenario.variant, scenario.value, scenario.unit, scenario.modality),
            "CONCEPT_REFERENCE",
            "the exposure and authored scenario disagree",
        )
        route = _node(c, b.path.route, ("route",))
        window_matches = any(
            _node(c, row.beat.stop, ("stop",))["nativeKey"] == ctx.station_id and row.beat.window.start <= ctx.start < ctx.end <= row.beat.window.end
            for row in b.beats
        )
        need(
            ctx.route_id == route["nativeKey"] and ctx.clock_id == c.source.journey.score.clock and window_matches,
            "CONCEPT_REFERENCE",
            "the exposure is outside the authored route, station or time window",
        )
        body = view(c.source, selection.path, selection.scenario)
        coverage = body.get("essentialCoverage")
        need(
            isinstance(coverage, dict) and all(grade == "authored" for grade in coverage.values()),
            "CONCEPT_ACCESS",
            "the selected route lacks an essential story beat",
        )
        access = set(b.path.modes)
        if ctx.modality not in ("VR", "AR"):
            access.add("non-headset")
        need(set(preferences) - {"no-strobing"} <= access, "CONCEPT_ACCESS", "the selected route lacks an explicit sensory option")
        if "no-strobing" in preferences:
            # This attests to the exact authored delivery profile, without making a safety claim.
            need(c.presentation_verified(selection, "no-strobing") is True, "CONCEPT_NO_STROBING", "the delivery constraint has no current receipt")
            access.add("no-strobing")
        return body, tuple(sorted(access))

    def preflight_story(self, selection: Selection, edit_sha: str, mandatory: bool) -> None:
        factory = self.context.story
        supplied = factory(selection, edit_sha) if factory is not None else None
        if supplied is None:
            need(not mandatory, "CONCEPT_STORY", "a narrative or interaction change requires a rehearsal")
            return
        try:
            checked = audit(*supplied, active=True)
        except ValueError:
            raise Refusal("CONCEPT_STORY", "the story rehearsal inputs are invalid") from None
        need(not checked.findings and not checked.unresolved and checked.exit_states > 0, "CONCEPT_STORY", "the story rehearsal did not pass")


def _spatial(checked: Checked, option: Spatial, access: tuple[str, ...]) -> Preview:
    c = checked.context
    row = _node(c, option.target, ("object",))
    id = row["nativeKey"]
    before = c.planner.task.scene.by_id().get(id)
    if before is None:
        raise Refusal("CONCEPT_REFERENCE", "the graph object is not in the planner scene")
    need(not before.locked, "CONCEPT_CONSTRAINT", "the scene object is protected")
    targets = [option.target]
    previous: tuple[float, float, float] | str | None
    value: tuple[float, float, float] | str | None
    if option.operation == "set material":
        need(
            option.channel in ("material", "color") and option.material is not None and option.offset is None,
            "CONCEPT_CONTROL",
            "a finish control names one material",
        )
        ref = option.material
        if ref is None:
            raise Refusal("CONCEPT_CONTROL", "a finish control needs a material reference")
        material = _node(c, ref, ("material",))
        value, previous = material["nativeKey"], before.material
        targets.append(ref)
    else:
        need(
            option.operation in ("move", "resize")
            and option.channel in ("architecture", "geometry")
            and option.material is None
            and option.offset is not None,
            "CONCEPT_CONTROL",
            "a geometry control needs an explicit bounded vector",
        )
        offset = option.offset
        if offset is None:
            raise Refusal("CONCEPT_CONTROL", "a geometry control needs an offset")
        need(
            len(offset) == 3 and all(type(x) in (int, float) and isfinite(x) and abs(x) <= 2 for x in offset),
            "CONCEPT_CONTROL",
            "adjustments are bounded to two metres per axis",
        )
        bases = before.position if option.operation == "move" else before.size
        previous = bases
        value = (round(bases[0] + offset[0], 9), round(bases[1] + offset[1], 9), round(bases[2] + offset[2], 9))
    need(previous != value, "CONCEPT_CONTROL", "the selected change is already present")
    operation = Op(option.operation, id, value)
    inverse = Op(option.operation, id, previous)
    forward_candidate, inverse_candidate = make((operation,)), make((inverse,))
    task = replace(c.planner.task, brief="Preview an authorized authored experience concept.", candidates=(forward_candidate,))
    allowed = gate(task)
    need(bool(allowed.passed), "CONCEPT_CONSTRAINT", "the standard planner hard checks rejected this edit")
    proposed = allowed.verdicts[forward_candidate.id].after
    if proposed is None:
        raise Refusal("CONCEPT_CONSTRAINT", "the scene after the edit could not be opened")
    back = gate(replace(task, scene=proposed, candidates=(inverse_candidate,)))
    need(
        bool(back.passed) and back.verdicts[inverse_candidate.id].after == task.scene,
        "CONCEPT_INVERSE",
        "the planner inverse did not restore the frozen scene",
    )
    q = replace(c.planner, task=task, may_change={id: c.planner.may_change.get(id, frozenset())}, slides={}, shifts={})
    result = run(q, replace(c.outside, model=None, ranking=Ranking()))
    need(
        result.status == "proposed" and result.body.get("candidateId") == forward_candidate.id and result.body.get("edit") is not None,
        "CONCEPT_CONSTRAINT",
        "the incumbent planner did not return this allowed edit",
    )
    new = proposed.by_id()[id]
    impacts: tuple[Json, ...] = ()
    if option.operation == "move":
        impacts = (
            {
                "metric": "objectCentreDisplacement",
                "unit": "m",
                "status": "compared",
                "delta": round(dist(before.position, new.position), 9),
                "basis": "simulated",
                "method": "planner-clone",
            },
        )
    elif option.operation == "resize":
        impacts = (
            {
                "metric": "objectEnvelopeVolume",
                "unit": "m3",
                "status": "compared",
                "delta": round(prod(new.size) - prod(before.size), 9),
                "basis": "simulated",
                "method": "planner-clone",
            },
        )
    checked.preflight_story(c.present, proposed.digest(), False)
    return Preview(
        "planner-edit",
        tuple(targets),
        task.scene.digest(),
        proposed.digest(),
        result.body["edit"],
        {"expectedSceneSha256": proposed.digest(), "restoreSceneSha256": task.scene.digest(), "operations": [inverse.to_json()]},
        c.present.exposure,
        impacts,
        access,
    )


def _presentation(checked: Checked, option: Presentation, preferences: tuple[str, ...]) -> Preview:
    c = checked.context
    prior, next_ = c.present, option.selection
    need(
        prior != next_ and option.channel in ("light", "color", "sound", "movement", "interaction", "narrative"),
        "CONCEPT_CONTROL",
        "an alternate authorized presentation is required",
    )
    _, access = checked.selection(next_, preferences)
    before_path = c.source.selection(prior.path, prior.scenario)
    after_path = c.source.selection(next_.path, next_.scenario)
    if option.channel in ("movement", "interaction", "narrative"):
        _node(c, option.target, ("route", "stop", "cue"))
        refs = {p.path.route for p in (before_path, after_path)}
        refs.update(beat.beat.stop for p in (before_path, after_path) for beat in p.beats)
        refs.update(cue.ref for p in (before_path, after_path) for beat in p.beats for cue, _ in beat.cues if cue.channel == "interaction")
    else:
        _node(c, option.target, ("cue", "track"))
        channel = "audio" if option.channel == "sound" else "light"
        refs = {
            reference
            for p in (before_path, after_path)
            for beat in p.beats
            for cue, _ in beat.cues
            if cue.channel == channel
            for reference in (cue.ref, cue.track)
            if reference is not None
        }
    need(option.target in refs, "CONCEPT_REFERENCE", "the proposed lever is not part of either reviewed path")
    forward, backward = next_.wire(), prior.wire()
    checked.preflight_story(next_, digest_of(forward), option.channel in ("narrative", "interaction"))
    return Preview(
        "presentation-preview",
        (option.target,),
        digest_of(backward),
        digest_of(forward),
        {"setSelection": forward, "expectedSelectionSha256": digest_of(backward)},
        {"setSelection": backward, "expectedSelectionSha256": digest_of(forward)},
        next_.exposure,
        (),
        access,
    )


def replay_phase(
    source: BoundJourney,
    context: JourneyContext,
    *,
    expected: str,
    path_id: str,
    beat_id: str,
    phase: str,
) -> BoundJourney:
    """Replay the narrow editorial patch on the expected overlay, using the existing preview validator."""
    selected = next((path for path in source.journey.paths if path.id == path_id), None)
    if selected is None or sum(beat.id == beat_id for beat in selected.beats) != 1:
        raise Refusal("CONCEPT_REFERENCE", "the editable beat is absent")
    phase = choice(phase, PHASES)
    beats = tuple(replace(beat, phase=phase) if beat.id == beat_id else beat for beat in selected.beats)
    draft = replace(source.journey, paths=tuple(replace(path, beats=beats) if path.id == path_id else path for path in source.journey.paths))
    return preview_edit(source, expected, canonical(draft.to_json()), context).after


def _editorial(checked: Checked, option: Editorial, access: tuple[str, ...]) -> Preview:
    c = checked.context
    need(option.channel == "narrative", "CONCEPT_CONTROL", "the editorial lever only changes the authored beat phase")
    _node(c, option.target, ("stop",))
    phase = choice(option.phase, PHASES)
    current = c.source.journey
    path = c.source.selection(c.present.path, c.present.scenario).path
    selected = [beat for beat in path.beats if beat.stop == option.target]
    need(len(selected) == 1 and selected[0].phase != phase, "CONCEPT_CONTROL", "select exactly one authored beat and a different phase")
    beat = selected[0]
    draft = replay_phase(c.source, c.journey, expected=current.digest(), path_id=path.id, beat_id=beat.id, phase=phase)
    changed = draft.journey.digest()
    restored = replay_phase(draft, c.journey, expected=changed, path_id=path.id, beat_id=beat.id, phase=beat.phase)
    need(restored.journey.digest() == current.digest(), "CONCEPT_INVERSE", "the journey inverse did not restore the original")
    checked.preflight_story(c.present, changed, True)

    def patch(expected: str, value: str) -> dict[str, Json]:
        return {"expectedJourneySha256": expected, "pathId": path.id, "beatId": beat.id, "setPhase": value}

    return Preview(
        "journey-edit",
        (option.target,),
        current.digest(),
        changed,
        patch(current.digest(), phase),
        patch(changed, beat.phase),
        c.present.exposure,
        (),
        access,
    )


def preflight(checked: Checked) -> Preview:
    c = checked.context
    _, access = checked.selection(c.present, ())
    baseline = gate(replace(c.planner.task, candidates=(make(()),)))
    need(bool(baseline.passed), "CONCEPT_UNCHANGED", "the unchanged design failed planner preflight")
    checked.preflight_story(c.present, digest_of(c.present.wire()), False)
    stamp = digest_of(c.present.wire())
    return Preview("unchanged", (), stamp, stamp, None, None, c.present.exposure, (), access)


def candidate(checked: Checked, option: Control, preferences: tuple[str, ...]) -> Preview:
    checked.current()
    c = checked.context
    if checked.extent in ("station", "route"):
        path = c.source.selection(c.present.path, c.present.scenario)
        beats = path.beats
        if checked.extent == "station":
            beats = tuple(b for b in beats if _node(c, b.beat.stop, ("stop",))["nativeKey"] == c.present.exposure.station_id)
        permitted = {ref for b in beats for ref in (b.beat.stop, *b.beat.objects)}
        permitted.update(ref for b in beats for link, _ in b.cues for ref in (link.ref, link.track) if ref is not None)
        if checked.extent == "route":
            permitted.add(path.path.route)
        need(option.target in permitted, "CONCEPT_REFERENCE", "the control is outside the named station or route")
        if isinstance(option, Presentation):
            need(
                option.selection.path == c.present.path
                and (checked.extent != "station" or option.selection.exposure.station_id == c.present.exposure.station_id),
                "CONCEPT_REFERENCE",
                "the presentation would leave the named station or route",
            )
    if isinstance(option, Presentation):
        return _presentation(checked, option, preferences)
    _, access = checked.selection(checked.context.present, preferences)
    return _spatial(checked, option, access) if isinstance(option, Spatial) else _editorial(checked, option, access)
