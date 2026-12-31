from dataclasses import replace
from math import cos, radians, sin

import pytest

from scenographist_ml.errors import Refusal
from scenographist_ml.world.ar import (
    FieldProfile,
    FieldReceipt,
    Limits,
    Point,
    Preview,
    SurveyPoint,
    Target,
    assess,
    field_status,
    fit_floor,
    lifecycle,
    observation,
    place,
    start,
)

ANGLE = radians(5)
NORMAL = (0.0, cos(ANGLE), sin(ANGLE))
TARGET = Target(take_digest="a" * 64, object_id="one-metre-plinth", dimensions_m=(1.0, 1.0, 1.0), intended_use="visual review")
LIMITS = Limits(
    intended_use="visual review",
    reference="synthetic acceptance plan v1",
    preregistered_ms=5,
    position_m=0.04,
    scale_ratio=0.02,
    heading_deg=2,
    drift_m=0.03,
)


def point(id_: str, take: Point, *, due_east: float = 0.0) -> SurveyPoint:
    x, y, z = take
    # Ground truth uses a 90 degree turn, then lands in a tilted survey coordinate frame.
    a, b, c = 2 + z + due_east, 1 + y, 4 - x
    physical = (a, b * cos(ANGLE) - c * sin(ANGLE), b * sin(ANGLE) + c * cos(ANGLE))
    return SurveyPoint(id=id_, take_m=take, surveyed=physical, unit="m", uncertainty_m=0.001, method="laser-measure")


ANCHORS = point("a", (0, 0, 0)), point("b", (2, 0, 0))
CHECKS = point("p", (0, 0, 2)), point("q", (0, 0, 3))


def test_tilted_metric_frame_and_independent_plinth() -> None:
    fit = fit_floor(TARGET, ANCHORS, NORMAL, observed_ms=10, expires_ms=100)
    assert place(fit, (0, 1, 2)) == pytest.approx((4, 2, 4))
    a, b = (p.surveyed for p in CHECKS)
    assert sum((x - y) ** 2 for x, y in zip(a, b, strict=True)) ** 0.5 == pytest.approx(1)
    result = assess(fit, CHECKS, LIMITS, repeated=CHECKS, repeated_ms=20)
    assert result.verdict == "pass"
    assert result.fit.baseline_error_m == pytest.approx(0, abs=1e-12)
    assert result.worst_m == pytest.approx(0, abs=1e-12)
    assert result.scale_ratio == pytest.approx(0, abs=1e-12)
    assert result.heading_error_deg == pytest.approx(0, abs=1e-12)
    assert result.worst_drift_m == 0
    assert assess(fit, CHECKS[:1], LIMITS).verdict == "unknown"
    assert assess(fit, CHECKS, None).verdict == "unknown"


def test_reversed_wrong_units_short_baseline_invalid_floor_and_heldout_failure() -> None:
    a, b = ANCHORS
    reversed_sites = replace(a, surveyed=b.surveyed), replace(b, surveyed=a.surveyed)
    reversed_fit = fit_floor(TARGET, reversed_sites, NORMAL, observed_ms=10, expires_ms=100)
    assert reversed_fit.baseline_error_m == pytest.approx(0, abs=1e-12)
    assert assess(reversed_fit, CHECKS, LIMITS).verdict == "fail"
    # Both anchors can fit exactly while the independently surveyed span exposes a wrong size.
    fit = fit_floor(TARGET, ANCHORS, NORMAL, observed_ms=10, expires_ms=100)
    misread = point("q", (0, 0, 3), due_east=0.15)
    failure = assess(fit, (CHECKS[0], misread), LIMITS)
    assert failure.verdict == "fail" and failure.scale_ratio == pytest.approx(0.15)
    assert failure.worst_m == pytest.approx(0.15)
    x, y, z = b.surveyed
    mixed = replace(b, surveyed=(x * 100, y * 100, z * 100), unit="cm")
    assert place(fit_floor(TARGET, (a, mixed), NORMAL, observed_ms=10, expires_ms=100), (0, 1, 2)) == pytest.approx((4, 2, 4))
    wrong = fit_floor(TARGET, (a, replace(mixed, unit="m")), NORMAL, observed_ms=10, expires_ms=100)
    assert assess(wrong, CHECKS, LIMITS).verdict == "fail"
    with pytest.raises(Refusal, match="BASELINE"):
        fit_floor(TARGET, (a, point("near", (0.01, 0, 0))), NORMAL, observed_ms=10, expires_ms=100)
    for normal in ((0, 0, 0), (0, -1, 0), (1, 0, 0)):
        with pytest.raises(Refusal, match="FLOOR"):
            fit_floor(TARGET, ANCHORS, normal, observed_ms=10, expires_ms=100)
    with pytest.raises(Refusal, match="INDEPENDENCE"):
        assess(fit, (replace(a, id="renamed"),), LIMITS)
    drift = assess(fit, CHECKS, LIMITS, repeated=(CHECKS[0], misread), repeated_ms=20)
    assert drift.verdict == "fail" and drift.worst_drift_m == pytest.approx(0.15)


def test_tracking_loss_cancellation_reload_and_denial() -> None:
    fit = fit_floor(TARGET, ANCHORS, NORMAL, observed_ms=10, expires_ms=100)
    proof = assess(fit, CHECKS, LIMITS)
    initial = Preview(target=TARGET)
    assert start(initial, user_gesture=False, supported=True, now_ms=8) == initial
    assert start(initial, user_gesture=True, supported=False, now_ms=8).view == "plan"
    permission = start(initial, user_gesture=True, supported=True, now_ms=8)
    denied = lifecycle(permission, "denied", epoch=1, now_ms=9)
    assert denied.view == "plan" and denied.target == TARGET
    aligning = lifecycle(permission, "granted", epoch=1, now_ms=9)
    assert aligning.alignment is None
    assert observation(aligning, 1, proof, now_ms=100).view == "aligning"
    live = observation(aligning, 1, proof, now_ms=11)
    assert live.view == "overlay"
    for event in ("lost", "cancelled", "origin moved", "take changed", "hidden", "ended", "reload"):
        back = lifecycle(live, event, epoch=1, now_ms=20)
        assert back.view == "plan" and back.target == TARGET and back.alignment is None
        assert lifecycle(back, "restored", epoch=2, now_ms=22) == back
        assert observation(back, 1, proof, now_ms=22) == back
        started = start(back, user_gesture=True, supported=True, now_ms=22)
        fresh = lifecycle(started, "granted", epoch=3, now_ms=24)
        assert observation(fresh, 3, proof, now_ms=25).alignment is None
    assert lifecycle(live, "tick", epoch=1, now_ms=100).view == "plan"


def test_browser_double_has_no_field_qualification() -> None:
    fit = fit_floor(TARGET, ANCHORS, NORMAL, observed_ms=10, expires_ms=100)
    result = assess(fit, CHECKS, LIMITS, repeated=CHECKS, repeated_ms=40)
    profile = FieldProfile(id="survey-test", hardware="fixture", runtime="fixture-runtime", build="build-a")
    receipt = FieldReceipt(
        profile=profile, evidence="browser-double", assessment=result, operator="fixture", tracking_lost_ms=15, plan_restored_ms=16, realigned_ms=20
    )
    assert field_status(receipt, profile, TARGET, accepted_digest=receipt.digest()) == ("physical device evidence unavailable",)
    with pytest.raises(Refusal, match="PROFILE"):
        field_status(receipt, replace(profile, hardware="another"), TARGET)
