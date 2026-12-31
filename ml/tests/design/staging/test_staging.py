from dataclasses import replace
from fractions import Fraction
from math import pi, sqrt

import pytest

from scenographist_ml.design.staging import Assignment, Bar, Cue, Fixture, Mark, Mask, Photometry, Stage, View, evaluate
from scenographist_ml.errors import Refusal
from scenographist_ml.vision.camera import Camera


def stage() -> Stage:
    beam = Photometry((0.0, pi / 3), (900.0, 900.0), "1" * 64, "synthetic")
    return Stage(
        "a" * 64,
        "m",
        Fraction(24),
        (0.0, 0.0, 1.0),
        (Bar("bridge", (0.0, 3.0, 0.0), (4.0, 3.0, 0.0)),),
        (Fixture("lamp-1", "Spot", "bridge", 0.0, "spot", beam), Fixture("lamp-2", "Spot", "bridge", 1.0, "spot", beam)),
        (Mark("actor", ((0, (0.0, 0.0, 0.0)), (24, (0.0, 0.0, 0.0))), (0.0, 1.0, 0.0)),),
        (View("seat-a", (2.0, 1.0, 6.0)), View("seat-b", (-2.0, 1.0, 6.0))),
        (),
    )


def cue(
    *,
    assignments: tuple[Assignment, ...] = (Assignment("key", "lamp-1"), Assignment("fill", "lamp-2")),
    fade_frames: int = 0,
    manual_hold: bool = False,
    expect_hidden: bool = False,
    observed_start: int | None = None,
) -> Cue:
    return Cue("reveal", 0, 25, "actor", assignments, fade_frames, manual_hold, expect_hidden, observed_start)


def test_aim_and_coverage_against_two_independent_closed_forms() -> None:
    plan = evaluate(stage(), (cue(),), (0, 24))
    first = plan.samples[0]
    assert first.beams[0].axis == (0.0, -1.0, 0.0)
    assert first.beams[0].lux == pytest.approx(900 / 9)
    assert first.beams[1].axis == pytest.approx((-4 / 5, -3 / 5, 0))
    assert first.beams[1].lux == pytest.approx(0.5 * 900 * (3 / 5) / 25)
    assert first.beams[1].photometry == "synthetic"
    assert plan.alternatives[0].before == cue().assignments
    assert plan.alternatives[0].after == (Assignment("key", "lamp-2"), Assignment("fill", "lamp-1"))
    assert plan.alternatives[0].revision == stage().revision


def test_actor_moves_through_a_fixed_focus_and_off_axis_falloff() -> None:
    scene = stage()
    narrow = Photometry((0.0, pi / 3), (900.0, 0.0), "1" * 64, "synthetic")
    focus = replace(scene.marks[0], id="focus")
    actor = replace(scene.marks[0], keys=((0, (sqrt(3), 0.0, 0.0)), (24, (6.0, 0.0, 0.0))))
    focused = replace(scene, marks=(actor, focus), fixtures=(replace(scene.fixtures[0], beam=narrow), scene.fixtures[1]))
    request = replace(cue(assignments=(Assignment("key", "lamp-1"),)), focus="focus")
    a, b = evaluate(focused, (request,), (0, 24)).samples
    assert a.beams[0].axis == b.beams[0].axis == (0, -1, 0)
    assert a.beams[0].inside_cone is True
    assert a.beams[0].lux == pytest.approx((900 / 2) * (sqrt(3) / 2) / 12)
    assert b.beams[0].inside_cone is False
    assert b.beams[0].lux == 0


def test_masks_reversed_viewpoints_movement_and_frame_witnesses() -> None:
    a, b, c, d = (-4.0, -1.0, 2.0), (4.0, -1.0, 2.0), (4.0, 5.0, 2.0), (-4.0, 5.0, 2.0)
    mask = Mask("drop", ((a, b, c), (a, c, d)))
    scene = stage()
    masked = replace(scene, masks=(mask,))
    request = cue(expect_hidden=True, observed_start=2)
    guarded = evaluate(masked, (request,), (0, 12, 24))
    assert guarded.state == "sampled"
    assert guarded.cue_drift == (("reveal", 2),)
    assert {v.witness for s in guarded.samples for v in s.views} == {"drop"}
    assert [(v.stage_side, v.audience_side) for v in guarded.samples[0].views] == [("left", "right"), ("right", "left")]
    gallery = replace(masked, marks=(replace(scene.marks[0], keys=((0, (0.0, 0.0, 0.0)), (24, (0.0, 0.0, 4.0)))),))
    report = evaluate(gallery, (request,), (0, 12, 24))
    assert report.state == "failed"
    assert report.samples[-1].views[0].visible
    assert report.samples[-1].seconds == Fraction(1)
    assert report.continuous is False
    reversed_scene = replace(scene, front=(0.0, 0.0, -1.0))
    assert evaluate(reversed_scene, (cue(),), (0,)).samples[0].views[0].stage_side == "right"
    near_centre = (View("just-left", (0.01, 1.0, 6.0)),)
    scaled = replace(scene, front=(0.0, 0.0, 0.000002), views=near_centre)
    assert evaluate(scaled, (cue(),), (0,)).samples[0].views[0].stage_side == "left"


def test_moving_a_bar_recomputes_all_frames_without_moving_authored_points() -> None:
    scene = stage()
    raised = replace(scene, revision="b" * 64, bars=(Bar("bridge", (0.0, 6.0, 0.0), (4.0, 6.0, 0.0)),))
    plan = evaluate(raised, (cue(fade_frames=2),), (1, 3, 24))
    assert [s.frame for s in plan.samples] == [0, 1, 2, 3, 24]
    assert [s.beams[0].lux for s in plan.samples] == pytest.approx([0.0, 12.5, 25.0, 25.0, 25.0])
    assert all(s.beams[0].position == (0.0, 6.0, 0.0) for s in plan.samples)
    assert scene.bars[0].start == (0.0, 3.0, 0.0)
    assert plan.work > 0


def test_unresolved_photometry_camera_and_manual_hold() -> None:
    scene = stage()
    camera = Camera("camera-c", 100, 100, 50, 50, (0.0, 0.0, 4.0), 0, 0)
    scene = replace(
        scene,
        views=(View("camera-c", camera.position, camera, (100, 100)),),
        fixtures=(replace(scene.fixtures[0], beam=None), replace(scene.fixtures[1], kind="wash")),
    )
    report = evaluate(scene, (cue(),), (0,))
    assert report.state == "hold"
    assert {b.reason for b in report.samples[0].beams} == {"unknown-photometry", "unsupported-fixture"}
    assert report.samples[0].views[0].pixel == (50, 50)
    held = evaluate(scene, (cue(manual_hold=True, expect_hidden=True),), (0,))
    assert held.state == "hold"
    assert held.samples[0].beams == ()
    assert held.samples[0].views[0].visible is None


def test_orphan_floating_bad_units_and_early_budget_refuse() -> None:
    scene = stage()
    with pytest.raises(Refusal, match="STAGING_REFUSED"):
        evaluate(scene, (cue(assignments=(Assignment("key", "Spot"),)),), (0,))
    for broken in (replace(scene, units="mm"), replace(scene, fixtures=(replace(scene.fixtures[0], bar="missing"), scene.fixtures[1]))):
        with pytest.raises(Refusal, match="STAGING_REFUSED"):
            evaluate(broken, (cue(),), (0,))
    with pytest.raises(Refusal, match="STAGING_BUDGET"):
        evaluate(scene, (cue(),), (0,), max_work=1)
