from dataclasses import replace

import pytest

from scenographist_ml.errors import Refusal
from scenographist_ml.world.vr import (
    Capability,
    Event,
    Limits,
    Origin,
    Profile,
    Record,
    Stereo,
    desktop,
    qualify,
    readiness,
    stereo_errors,
    transition,
)

CAPABILITY = Capability(secure=True, runtime=True, permission=True, spaces=("local", "local-floor"), inputs=frozenset({"controller"}))
ORIGIN = Origin(take_digest="a" * 64, stop="start", focus="enter-vr", quiet=False)
WALKABLE = frozenset({"start", "permitted"})


def test_capability_is_not_qualification() -> None:
    assert readiness(CAPABILITY, "seated", input_kind="controller").space == "local"
    assert readiness(CAPABILITY, "standing", input_kind="controller").space == "local-floor"
    assert readiness(replace(CAPABILITY, spaces=("local",)), "standing", input_kind="controller").status == "degraded"
    assert readiness(replace(CAPABILITY, permission=None), "standing", input_kind="controller").status == "unknown"
    assert readiness(replace(CAPABILITY, permission=False), "standing", input_kind="controller").status == "unavailable"
    assert readiness(CAPABILITY, "standing", input_kind="hand").status == "unavailable"


def test_replay_cancel_denial_disconnect_and_focus() -> None:
    fallback = desktop(ORIGIN)
    probe = readiness(CAPABILITY, "standing", input_kind="controller")

    def move(event: Event) -> None:
        nonlocal fallback
        fallback = transition(fallback, event, probe, walkable=WALKABLE)

    move(Event(action="enter", epoch=0))
    assert str(fallback.phase) == "desktop"
    move(Event(action="enter", epoch=0, gesture=True))
    assert str(fallback.phase) == "requesting"
    move(Event(action="deny", epoch=1))
    assert (fallback.phase, fallback.focus, fallback.epoch) == ("desktop", "enter-vr", 2)
    move(Event(action="started", epoch=1))
    assert str(fallback.phase) == "desktop"
    move(Event(action="enter", epoch=2, gesture=True))
    move(Event(action="cancel", epoch=3))
    assert fallback.focus == "enter-vr"
    move(Event(action="enter", epoch=4, gesture=True))
    move(Event(action="started", epoch=5))
    move(Event(action="teleport", epoch=5, stop="upper-floor", gesture=True))
    assert fallback.stop == "start" and fallback.reason == "destination lacks verified clearance"
    move(Event(action="teleport", epoch=5, stop="permitted", gesture=True))
    move(Event(action="snap", epoch=5, step=-1, gesture=True))
    move(Event(action="cue", epoch=5))
    assert (fallback.stop, fallback.yaw_deg, fallback.audio_active) == ("permitted", 330, True)
    move(Event(action="blur", epoch=5))
    move(Event(action="teleport", epoch=5, stop="start", gesture=True))
    assert (fallback.phase, fallback.audio_active, fallback.stop) == ("suspended", False, "permitted")
    move(Event(action="resume", epoch=5, gesture=True))
    move(Event(action="disconnect", epoch=5))
    assert (fallback.phase, fallback.stop, fallback.focus, fallback.audio_active, fallback.origin.take_digest) == (
        "desktop",
        "start",
        "enter-vr",
        False,
        ORIGIN.take_digest,
    )
    move(Event(action="enter", epoch=6, gesture=True))
    move(Event(action="started", epoch=7))
    move(Event(action="end", epoch=7))
    assert fallback.focus == "enter-vr" and str(fallback.phase) == "desktop"


def test_stereo_challenges() -> None:
    reference = Stereo(
        left_x=320, right_x=336, marker_metres=1, left_selection="label", right_selection="label", captions_readable=True, detail_retained=True
    )
    assert not stereo_errors(reference, reference, pixel_tolerance=1, scale_tolerance_m=0.01)
    reversed_eyes = replace(reference, left_x=336, right_x=320)
    identical = replace(reference, right_x=320, marker_metres=0.9, right_selection="other", captions_readable=False)
    assert stereo_errors(reference, reversed_eyes, pixel_tolerance=1, scale_tolerance_m=0.01) == ("swapped eyes",)
    assert stereo_errors(reference, identical, pixel_tolerance=1, scale_tolerance_m=0.01) == (
        "identical eye rendering",
        "metric scale",
        "selection disagreement",
        "caption or detail clarity",
    )


def timing() -> tuple[Record, Limits]:
    profile = Profile(
        id="60hz-fixture",
        build="b" * 64,
        take_digest=ORIGIN.take_digest,
        hardware="fixture",
        connection="standalone",
        browser_runtime="fixture-v1",
        space="local-floor",
        posture="standing",
        refresh_hz=60,
        eye_buffer_px=(1440, 1440),
        render_scale=1,
    )
    limits = Limits(profile=profile, declared_ms=0, p95_intervals=1.2, p99_intervals=1.5, missed_max=2, thermal_ratio=1.2)
    record = Record(
        profile=profile,
        evidence="emulated",
        clock_source="application",
        started_ms=10,
        intervals_ms=(1000 / 60,) * 36_001,
        tracking_losses=0,
        operator="fixture-operator",
        comfort="acceptable",
        stereo_issues=(),
    )
    return record, limits


def test_ten_minute_timing_needs_exact_physical_evidence() -> None:
    record, limits = timing()
    synthetic = qualify(record, limits, accepted_digest=record.digest(limits))
    assert not synthetic.qualified and synthetic.duration_ms >= 600_000
    assert (synthetic.p95_ms, synthetic.p99_ms, synthetic.missed, synthetic.last_to_first_p95) == (1000 / 60, 1000 / 60, 0, 1)
    assert synthetic.reasons == ("emulator evidence only", "compositor intervals unknown")
    # These are typed test inputs exercising the physical-evidence gate, not hardware observations.
    labelled = replace(record, evidence="physical", clock_source="compositor")
    assert not qualify(labelled, limits).qualified
    assert qualify(labelled, limits, accepted_digest=labelled.digest(limits)).qualified
    trailing = replace(labelled, intervals_ms=(1000 / 60,) * 32_000 + (2000 / 60,) * 4_000)
    bad = qualify(trailing, limits, accepted_digest=trailing.digest(limits))
    assert not bad.qualified and bad.missed == 4_000 and bad.last_to_first_p95 == 2
    assert "sustained timing degradation" in bad.reasons
    with pytest.raises(Refusal, match="PROFILE"):
        qualify(record, replace(limits, profile=replace(limits.profile, connection="tethered")))
    with pytest.raises(Refusal, match="LIMITS"):
        qualify(record, replace(limits, declared_ms=11))
