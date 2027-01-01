"""Analytic stage, score and clearance witnesses through the production handoff."""

import os
from collections.abc import Callable
from dataclasses import replace
from fractions import Fraction
from pathlib import Path
from typing import Any

import pytest

from scenographist_ml.canonical import sha256_hex
from scenographist_ml.design.staging import Assignment, Mask, View, evaluate
from scenographist_ml.design.staging.handoff import (
    Blocking,
    Brief,
    CueDesign,
    Display,
    ExportApproval,
    ExportUse,
    FixturePosition,
    Link,
    Look,
    Scope,
    Sync,
    prepare,
    release_review,
)
from scenographist_ml.errors import Refusal
from scenographist_ml.planner.solver import NativeSolver
from scenographist_ml.vision.camera import Camera

from .test_staging import cue, stage

PER = 48_000
CAMERA = Camera("camera", 100, 100, 50, 50, (0.0, 1.0, 6.0), 0, 0)
DROP = Mask("curtain", (((-4, 0, 2), (4, 0, 2), (4, 3, 2)), ((-4, 0, 2), (4, 3, 2), (-4, 3, 2))))
SOURCE = "b" * 64


def score(*, camera_tick: int = 24_000, collision: bool = False) -> dict[str, Any]:
    def track(id_: str, target: str) -> dict[str, Any]:
        return {"id": id_, "target": {"kind": "light", "id": target}, "param": "intensity", "base": 0}

    def event(id_: str, at: int, output: str) -> dict[str, Any]:
        return {
            "id": id_,
            "order": 0,
            "trigger": {"type": "time", "at": at},
            "changes": [{"trackId": output, "curve": "step", "points": [{"at": 0, "value": 1}]}],
        }

    cues = [event("standby", 0, "fill"), event("reveal", 24_000, "key"), event("camera-cut", camera_tick, "camera-track")]
    if collision:
        cues.append(event("unowned-key", 24_000, "key"))
    return {
        "schema": "sceno.model.cue-scene/v1", "project": "fixture", "scene": "gallery", "revision": 7,
        "clock": {"origin": "show-start", "ticksPerSecond": PER},
        "score": {
            "version": 2, "ticksPerSecond": PER, "frameRate": {"num": 24, "den": 1}, "durationTicks": 96_000, "loop": None,
            "tracks": [track("fill", "lamp-2"), track("key", "lamp-1"), track("camera-track", "camera")],
            "cues": cues,
        },
        "objects": [], "points": {}, "anchors": [], "rules": [],
    }  # fmt: skip


def route(*, blocked: bool = False) -> dict[str, Any]:
    solids = []
    if blocked:
        solids.append(
            {
                "id": "set-wall",
                "role": "object",
                "base": 0,
                "top": 3,
                "opaque": True,
                "locked": True,
                "outline": [[-2, 1], [2, 1], [2, 2], [-2, 2]],
            }
        )
    return {
        "scene": {
            "schema": "sceno.model.route-scene/v1", "id": "gallery", "revision": 7, "units": "m", "scaleSource": "authored",
            "rooms": [{"id": "hall", "outline": [[-2, -2], [2, -2], [2, 5], [-2, 5]]}],
            "solids": solids, "portals": [], "routes": [{"id": "public", "name": "Public route", "points": [[0, 0], [0, 3]]}], "cues": [],
        },
        "revision": 7, "freedoms": [],
        "limits": [{"id": "audience-clear", "kind": "route", "routeId": "public", "footprint": {"diameterM": 0.8, "heightM": 1.9, "marginM": 0.1}}],
        "goals": [{"id": "keep", "kind": "movement", "weight": 1, "scale": 1}],
        "outputs": {}, "seed": 1, "budget": 32, "grid": 3, "keep": 1,
    }  # fmt: skip


def brief(*, camera_tick: int = 24_000, collision: bool = False) -> Brief:
    a = replace(cue(expect_hidden=True), id="standby", end=12, active_masks=("curtain",))
    b = replace(cue(), start=12, active_masks=())
    scene = replace(stage(), views=(View("camera", CAMERA.position, CAMERA, (100, 100)),), masks=(DROP,))
    screen = Display("screen", ((-0.4, 0.6, 0), (0.4, 0.6, 0), (0.4, 1.4, 0), (-0.4, 1.4, 0)), ("camera",), SOURCE)
    return Brief(
        scene,
        (a, b),
        (0, 11, 12, 24),
        score(camera_tick=camera_tick, collision=collision),
        (Link("standby", "standby"), Link("reveal", "reveal", (Sync("camera-cut"),), ("screen",))),
        displays=(screen,),
        looks=(Look("reveal", "#ffdf80", "warm reveal"),),
    )


def grant(draft: Brief) -> Scope:
    return Scope("fixture", "gallery", 7, draft.sha256, "1" * 64, "2" * 64)


def current(scope: Scope) -> Callable[[], Scope]:
    return lambda: scope


def test_scored_reveal_curtain_transition_and_invertible_edits() -> None:
    draft = replace(
        brief(), stations=(FixturePosition("lamp-1", 0.25),),
        blocking=(Blocking("actor", ((0, (0.0, 0.0, 0.0)), (24, (0.3, 0.0, 0.0)))),),
    )  # fmt: skip
    scope = grant(draft)
    report = prepare(draft, scope, current(scope))
    assert report.timing["verdict"] == "nothing"
    assert report.state == "manual"
    assert [sample.views[0].visible for sample in report.proposed.samples] == [False, False, True, True]
    assert report.proposed.samples[0].views[0].witness == "curtain"
    assert report.proposed.samples[-1].mark == (0.3, 0.0, 0.0)
    assert report.before.samples[0].beams[0].position == (0, 3, 0) and report.proposed.samples[0].beams[0].position == (1, 3, 0)
    assert [(edit.kind, edit.id, edit.before, edit.after) for edit in report.undo] == [
        (edit.kind, edit.id, edit.after, edit.before) for edit in reversed(report.edits)
    ]
    assert report.displays and all(all(corner.visible is True for corner in view.corners) for view in report.displays)
    assert report.to_json()["automaticEditMayContinue"] is False


def test_exact_sync_standing_track_conflict_and_observed_drift() -> None:
    for draft, code in ((brief(camera_tick=24_001), "COMPANION_OUT_OF_SYNC"), (brief(collision=True), "SAME_TICK_SAME_TRACK")):
        scope = grant(draft)
        report = prepare(draft, scope, current(scope))
        assert report.state == "failed"
        assert code in {item.code for item in report.findings}
        if code == "COMPANION_OUT_OF_SYNC":
            (sync,) = report.synchronization
            assert (sync.expected_tick, sync.event_tick, sync.residual_ticks) == ("24000", 24_001, "1")
    draft = brief()
    inconsistent = replace(draft, cues=(draft.cues[0], replace(draft.cues[1], observed_start=13)))
    scope = grant(inconsistent)
    rejected = prepare(inconsistent, scope, current(scope))
    assert rejected.proposed.cue_drift == (("reveal", 1),)
    assert any(item.code == "OBSERVED_FRAME_DRIFT" for item in rejected.findings)


def test_color_and_export_rights_remain_separate_from_preview() -> None:
    draft = brief()
    scope = grant(draft)
    report = prepare(draft, scope, current(scope))
    use = ExportUse("rehearsal-review", False, "design-reviewer", "synthetic-hall", "CA")
    approval = ExportApproval(str(report.to_json()["sha256"]), use, report.sources, "3" * 64)
    paper = release_review(report, current(scope), approval, lambda: approval)
    assert paper["format"] == "offline-review" and paper["deviceDispatch"] is False
    for wrong in (
        replace(approval, sources=()),
        replace(approval, use=replace(use, recipient="other-reviewer")),
        replace(approval, review_sha256="0" * 64),
    ):
        with pytest.raises(Refusal, match="STAGING_EXPORT_REFUSED"):
            release_review(report, current(scope), wrong, lambda: approval)
    live = iter((approval, None))
    with pytest.raises(Refusal, match="STAGING_EXPORT_REFUSED"):
        release_review(report, current(scope), approval, lambda: next(live))
    with pytest.raises(Refusal, match="STALE_STAGING"):
        prepare(replace(draft, blocking=(Blocking("actor", draft.stage.marks[0].keys),)), scope, current(scope))
    live_scope = iter((scope, None))
    with pytest.raises(Refusal, match="STALE_STAGING"):
        prepare(draft, scope, lambda: next(live_scope))


def test_locked_fixture_and_unowned_mask_refuse() -> None:
    draft = brief()
    locked = replace(draft.stage, fixtures=(replace(draft.stage.fixtures[0], locked_station=True), draft.stage.fixtures[1]))
    changed = replace(draft, stage=locked, stations=(FixturePosition("lamp-1", 0.4),))
    scope = grant(changed)
    with pytest.raises(Refusal, match="STAGING_EDIT_REFUSED"):
        prepare(changed, scope, current(scope))
    with pytest.raises(Refusal, match="STAGING_REFUSED"):
        evaluate(draft.stage, (replace(cue(), active_masks=("absent",)),), (0,))


def test_light_path_blocking_has_an_independent_witness() -> None:
    a, b, c, d = (-1, 1.5, -1), (1, 1.5, -1), (1, 1.5, 1), (-1, 1.5, 1)
    screen = Mask("overhead-flag", ((a, b, c), (a, c, d)))
    scene = replace(stage(), masks=(screen,))
    key = cue(assignments=(Assignment("key", "lamp-1"),))
    open_beam = evaluate(scene, (replace(key, active_masks=()),), (0,)).samples[0].beams[0]
    shadow = evaluate(scene, (key,), (0,)).samples[0].beams[0]
    assert open_beam.lux == pytest.approx(900 / 3**2) and open_beam.shadowed is False
    assert shadow.inside_cone is True and shadow.shadowed is True and shadow.lux == 0
    assert shadow.full_output_lux == 0 and shadow.preview_fraction == 1
    assert open_beam.full_output_lux == pytest.approx(900 / 3**2)


def test_validates_a_fixed_route_and_reports_a_blocked_crossing() -> None:
    binary = os.environ.get("SCENO_NATIVE")
    if binary is None:
        pytest.skip("set SCENO_NATIVE to recheck the native route and clearance proofs")
    program = Path(binary).resolve()
    worker = NativeSolver(program, sha256_hex(program.read_bytes()))
    for blocked, status in ((False, "alternatives"), (True, "infeasible")):
        draft = replace(brief(), route_question=route(blocked=blocked))
        scope = grant(draft)
        report = prepare(draft, scope, current(scope), solver=worker)
        assert report.route is not None and report.route["status"] == status
        if blocked:
            assert report.route["conflicts"] and report.state == "failed"
        else:
            assert report.route["confirmationSha256"] and report.state == "manual"
    moving = route()
    moving["freedoms"] = [{"object": "wall"}]
    draft = replace(brief(), route_question=moving)
    scope = grant(draft)
    with pytest.raises(Refusal, match="STAGING_ROUTE_REFUSED"):
        prepare(draft, scope, current(scope), solver=worker)


def test_changed_blocking_marks_reopen_measured_timing_and_route_dependencies() -> None:
    raw_score = score()
    raw_score["anchors"] = [
        {
            "id": "entry",
            "kind": "route-arrival",
            "zone": None,
            "at": 0,
            "basis": "measured",
            "jitter": 0,
            "route": [],
            "width": 1,
            "dependsOn": ["actor"],
        }
    ]
    question = route(blocked=True)
    question["scene"]["solids"][0]["id"] = "actor"
    original = brief()
    draft = replace(
        original, score=raw_score, route_question=question,
        blocking=(Blocking("actor", ((0, (0.0, 0.0, 0.0)), (24, (0.3, 0.0, 0.0)))),),
    )  # fmt: skip
    scope = grant(draft)
    checked = prepare(draft, scope, current(scope))
    assert checked.state == "manual" and checked.route is None
    assert {(f.code, f.subject) for f in checked.findings} >= {("STALE_CUE_ANCHOR", "entry"), ("STALE_ROUTE_GEOMETRY", "gallery")}


def retimed(*, second_start: int = 13) -> Brief:
    draft = brief(camera_tick=second_start * 2000)
    standby, reveal = draft.cues
    reveal = replace(reveal, observed_start=12)
    return replace(
        draft, frames=(2, 11, 12, 24), cues=(standby, reveal),
        links=(replace(draft.links[0], simultaneous=(Sync("reveal", 12),)), draft.links[1]),
        cue_designs=(
            replace(CueDesign.from_cue(standby), start=1, end=second_start),
            replace(CueDesign.from_cue(reveal), start=second_start),
        ),
        route_question=route(),
    )  # fmt: skip


def test_companions_are_evaluated_on_verified_proposed_ticks() -> None:
    consistent = retimed()
    scope = grant(consistent)
    report = prepare(consistent, scope, current(scope))
    # At 48 kHz and 24 fps, a frame is exactly 2000 ticks.
    assert report.timing["verdict"] == "manual" and report.state == "manual"
    expected, camera = sorted(report.synchronization, key=lambda row: row.event, reverse=True)
    assert (expected.stage_cue, expected.event, expected.expected_tick, expected.event_tick, expected.residual_ticks) == (
        "standby",
        "reveal",
        "26000",
        26_000,
        "0",
    )
    assert (camera.event, camera.expected_tick, camera.event_tick, camera.residual_ticks) == ("camera-cut", "26000", 26_000, "0")
    assert report.before.cue_drift == (("reveal", 0),)
    assert report.proposed.cue_drift == ()
    assert {item.code for item in report.findings} >= {"RETIME_OBSERVATION_STALE", "STALE_ROUTE_GEOMETRY"}
    assert report.route is None
    assert all(edit.kind == "cue-design" for edit in report.edits)
    assert [(edit.id, edit.after, edit.before) for edit in report.edits] == [(edit.id, edit.before, edit.after) for edit in reversed(report.undo)]

    inconsistent = retimed(second_start=14)
    scope = grant(inconsistent)
    rejected = prepare(inconsistent, scope, current(scope))
    assert rejected.timing["verdict"] == "manual" and rejected.state == "failed"
    witness = next(item for item in rejected.synchronization if item.event == "reveal")
    assert (witness.expected_tick, witness.event_tick, witness.residual_ticks) == ("26000", 28_000, "2000")
    assert ("COMPANION_OUT_OF_SYNC", "reveal") in {(item.code, item.subject) for item in rejected.findings}


def test_proposed_scenery_uses_the_same_masks_for_display_and_actor_witnesses() -> None:
    original = brief()
    reveal = replace(CueDesign.from_cue(original.cues[1]), active_masks=("curtain",))
    draft = replace(original, cue_designs=(reveal,), route_question=route())
    scope = grant(draft)
    report = prepare(draft, scope, current(scope))
    assert report.state == "failed"
    assert report.before.samples[-1].views[0].visible is True
    assert report.proposed.samples[-1].views[0].witness == "curtain"
    assert report.displays and all(corner.witness == "curtain" for sight in report.displays for corner in sight.corners)
    assert {"DISPLAY_NOT_FULLY_WITNESSED", "STAGE_SAMPLE_FAILED", "STALE_ROUTE_GEOMETRY"} <= {f.code for f in report.findings}
    assert report.route is None


def test_changed_focus_roles_and_fade_keep_photo_reference_and_operator_intent_separate() -> None:
    original = brief()
    focus = replace(original.stage.marks[0], id="focus", keys=((0, (0.0, 0.0, 0.0)), (24, (0.0, 0.0, 0.0))))
    design = replace(
        CueDesign.from_cue(original.cues[1]), focus="focus", fade_frames=2,
        assignments=(Assignment("back", "lamp-1"),),
    )  # fmt: skip
    draft = replace(original, stage=replace(original.stage, marks=(*original.stage.marks, focus)), frames=(0, 11, 12, 13, 24), cue_designs=(design,))
    scope = grant(draft)
    report = prepare(draft, scope, current(scope))
    first, halfway, complete = [s.beams[0] for s in report.proposed.samples if s.frame in (12, 13, 14)]
    assert all(light.role == "back" and light.axis == (0.0, -1.0, 0.0) for light in (first, halfway, complete))
    assert [light.full_output_lux for light in (first, halfway, complete)] == pytest.approx([100.0] * 3)
    assert [light.preview_fraction for light in (first, halfway, complete)] == pytest.approx([0.0, 0.375, 0.75])
    assert [light.lux for light in (first, halfway, complete)] == pytest.approx([0.0, 37.5, 75.0])
    assert report.looks[0].colour == "#ffdf80"
    assert report.to_json()["deviceDispatch"] is False


def test_cue_change_does_not_accept_unknown_or_colliding_boundaries() -> None:
    original = brief()
    design = CueDesign.from_cue(original.cues[1])
    previously_admitted = grant(original)
    changed = replace(original, cue_designs=(replace(design, fade_frames=1),))
    with pytest.raises(Refusal, match="STALE_STAGING"):
        prepare(changed, previously_admitted, current(previously_admitted))
    for changes, error in (
        ((replace(design, cue="foreign-cue"),), "STAGING_EDIT_REFUSED"),
        ((design, design), "STAGING_EDIT_REFUSED"),
        ((replace(design, fade_frames=False),), "STAGING_EDIT_REFUSED"),
        ((replace(design, start=11),), "overlapping cues"),
        ((replace(design, focus="unknown-focus"),), "unknown mark or focus"),
    ):
        draft = replace(original, cue_designs=changes)
        scope = grant(draft)
        with pytest.raises(Refusal, match=error):
            prepare(draft, scope, current(scope))


def test_nonintegral_schedule_tick_leaves_synchronization_unresolved() -> None:
    original = brief()
    frame_rate = Fraction(30_000, 1001)
    raw_score = score()
    raw_score["score"]["frameRate"] = {"num": frame_rate.numerator, "den": frame_rate.denominator}
    draft = replace(original, stage=replace(original.stage, rate=frame_rate), score=raw_score)
    scope = grant(draft)
    report = prepare(draft, scope, current(scope))
    # Frame 12 is exactly 96,096 / 5 clock ticks at this frame rate and sample clock.
    assert report.timing["verdict"] == "ask" and report.state == "manual"
    (sync,) = report.synchronization
    assert (sync.expected_tick, sync.event_tick, sync.residual_ticks) == (None, 24_000, None)
    assert ("COMPANION_TIME_UNKNOWN", "camera-cut") in {(finding.code, finding.subject) for finding in report.findings}
