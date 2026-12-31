"""Offline VR capability reasoning and independent headset evidence checks."""

from dataclasses import asdict, dataclass, replace
from hashlib import sha256
from json import dumps
from math import ceil, floor, fsum, isfinite
from typing import Literal

from scenographist_ml.errors import need

type Posture = Literal["seated", "standing"]
type Space = Literal["viewer", "local", "local-floor"]
type Phase = Literal["desktop", "requesting", "immersive", "suspended"]
type Status = Literal["unknown", "unavailable", "degraded", "supported"]
type Action = Literal["enter", "started", "deny", "cancel", "blur", "resume", "end", "disconnect", "teleport", "snap", "cue"]
MAX_SAMPLES = 160_000


@dataclass(frozen=True, kw_only=True)
class Capability:
    secure: bool
    runtime: bool | None
    permission: bool | None
    spaces: tuple[Space, ...]
    inputs: frozenset[str]


@dataclass(frozen=True, kw_only=True)
class Readiness:
    status: Status
    reason: str
    space: Space | None = None


def readiness(caps: Capability, posture: Posture, *, input_kind: str) -> Readiness:
    if not caps.secure or caps.runtime is False or caps.permission is False:
        return Readiness(status="unavailable", reason="runtime, permission or secure context unavailable")
    if caps.runtime is None or caps.permission is None:
        return Readiness(status="unknown", reason="current browser probe or permission unknown")
    preferred: tuple[Space, ...] = ("local-floor", "local") if posture == "standing" else ("local", "local-floor")
    space = next((s for s in preferred if s in caps.spaces), None)
    if space is None or input_kind not in caps.inputs:
        return Readiness(status="unavailable", reason="reference space or selected input unavailable")
    if posture == "standing" and space == "local":
        return Readiness(status="degraded", reason="floor height is estimated", space=space)
    return Readiness(status="supported", reason="runtime capability observed", space=space)


@dataclass(frozen=True, kw_only=True)
class Origin:
    take_digest: str
    stop: str
    focus: str
    quiet: bool = True
    captions: bool = True


@dataclass(frozen=True, kw_only=True)
class Visit:
    origin: Origin
    stop: str
    phase: Phase = "desktop"
    epoch: int = 0
    pending_space: Space | None = None
    yaw_deg: int = 0
    audio_active: bool = False
    focus: str | None = None
    reason: str | None = None


@dataclass(frozen=True, kw_only=True)
class Event:
    action: Action
    epoch: int
    gesture: bool = False
    stop: str | None = None
    step: int = 0


def desktop(origin: Origin) -> Visit:
    return Visit(origin=origin, stop=origin.stop, focus=origin.focus)


def transition(visit: Visit, event: Event, probe: Readiness, *, walkable: frozenset[str]) -> Visit:
    """Replay events against an externally checked stop set. Device control stays in Product."""
    if visit.epoch != event.epoch:
        return visit
    action = event.action
    if action == "enter" and visit.phase == "desktop" and event.gesture:
        if probe.space is None or probe.status not in {"supported", "degraded"} or visit.stop not in walkable:
            return replace(visit, reason="desktop review remains available")
        return replace(visit, phase="requesting", epoch=visit.epoch + 1, pending_space=probe.space, reason=None)
    if action in {"deny", "cancel", "end", "disconnect"} and visit.phase != "desktop":
        return replace(desktop(visit.origin), epoch=visit.epoch + 1, reason=action)
    if action == "started" and visit.phase == "requesting" and visit.pending_space is not None:
        return replace(visit, phase="immersive", focus=None)
    if action == "blur" and visit.phase == "immersive":
        return replace(visit, phase="suspended", audio_active=False)
    if action == "resume" and visit.phase == "suspended" and event.gesture:
        return replace(visit, phase="immersive")
    if visit.phase != "immersive":
        return visit
    if action == "teleport" and event.gesture:
        if event.stop is None or event.stop not in walkable:
            return replace(visit, reason="destination lacks verified clearance")
        return replace(visit, stop=event.stop, audio_active=False, reason=None)
    if action == "snap" and event.gesture and event.step in {-1, 1}:
        return replace(visit, yaw_deg=(visit.yaw_deg + event.step * 30) % 360)
    if action == "cue":
        return replace(visit, audio_active=not visit.origin.quiet)
    return visit


@dataclass(frozen=True, kw_only=True)
class Stereo:
    left_x: float
    right_x: float
    marker_metres: float
    left_selection: str
    right_selection: str
    captions_readable: bool
    detail_retained: bool


def stereo_errors(expected: Stereo, observed: Stereo, *, pixel_tolerance: float, scale_tolerance_m: float) -> tuple[str, ...]:
    geometry = (expected.left_x, expected.right_x, observed.left_x, observed.right_x, expected.marker_metres, observed.marker_metres)
    need(
        all(isfinite(x) for x in geometry) and 0 < pixel_tolerance < 100 and 0 < scale_tolerance_m < 1,
        "STEREO",
        "finite landmarks and independent tolerances are required",
    )
    need(
        abs(expected.left_x - expected.right_x) > 2 * pixel_tolerance
        and expected.marker_metres == 1
        and expected.left_selection == expected.right_selection
        and expected.left_selection,
        "STEREO",
        "the reference must resolve two different eye positions and a one-metre marker",
    )
    errors = []
    observed_disparity = observed.left_x - observed.right_x
    if abs(observed_disparity) <= pixel_tolerance:
        errors.append("identical eye rendering")
    elif observed_disparity * (expected.left_x - expected.right_x) < 0:
        errors.append("swapped eyes")
    elif max(abs(observed.left_x - expected.left_x), abs(observed.right_x - expected.right_x)) > pixel_tolerance:
        errors.append("stereo registration")
    if abs(observed.marker_metres - expected.marker_metres) > scale_tolerance_m:
        errors.append("metric scale")
    if (observed.left_selection, observed.right_selection) != (expected.left_selection, expected.right_selection):
        errors.append("selection disagreement")
    if not observed.captions_readable or not observed.detail_retained:
        errors.append("caption or detail clarity")
    return tuple(errors)


@dataclass(frozen=True, kw_only=True)
class Profile:
    id: str
    build: str
    take_digest: str
    hardware: str
    connection: Literal["standalone", "tethered"]
    browser_runtime: str
    space: Space
    posture: Posture
    refresh_hz: int
    eye_buffer_px: tuple[int, int]
    render_scale: float


@dataclass(frozen=True, kw_only=True)
class Limits:
    profile: Profile
    declared_ms: int
    p95_intervals: float
    p99_intervals: float
    missed_max: int
    thermal_ratio: float


@dataclass(frozen=True, kw_only=True)
class Record:
    profile: Profile
    evidence: Literal["emulated", "physical"]
    clock_source: Literal["application", "compositor"]
    started_ms: int
    intervals_ms: tuple[float, ...]
    tracking_losses: int
    operator: str
    comfort: Literal["acceptable", "stopped", "unknown"]
    stereo_issues: tuple[str, ...]

    def digest(self, limits: Limits) -> str:
        # Approval binds this frozen receipt including every timing measurement.
        encoded = dumps({"record": asdict(self), "limits": asdict(limits)}, sort_keys=True, separators=(",", ":"), allow_nan=False).encode()
        return sha256(encoded).hexdigest()


@dataclass(frozen=True, kw_only=True)
class Qualification:
    qualified: bool
    duration_ms: float
    refresh_interval_ms: float
    p95_ms: float
    p99_ms: float
    missed: int
    last_to_first_p95: float
    reasons: tuple[str, ...]


def _p(values: tuple[float, ...], fraction: float) -> float:
    return sorted(values)[ceil(len(values) * fraction) - 1]


def qualify(record: Record, limits: Limits, *, accepted_digest: str | None = None) -> Qualification:
    """Interpret evidence for precisely one profile; the authority supplies its accepted digest."""
    profile = record.profile
    need(
        limits.profile == profile
        and 30 <= profile.refresh_hz <= 240
        and len(profile.eye_buffer_px) == 2
        and all(0 < x <= 16_384 for x in profile.eye_buffer_px)
        and all((profile.id, profile.build, profile.take_digest, profile.hardware, profile.browser_runtime))
        and profile.space != "viewer"
        and 0 < profile.render_scale <= 4,
        "PROFILE",
        "evidence and profile must match",
    )
    need(
        0 <= limits.declared_ms < record.started_ms
        and 1 <= limits.p95_intervals <= limits.p99_intervals <= 4
        and 0 <= limits.missed_max <= MAX_SAMPLES
        and 1 <= limits.thermal_ratio <= 4,
        "LIMITS",
        "limits must be bounded and registered before collection",
    )
    intervals = record.intervals_ms
    need(
        1 <= len(intervals) <= MAX_SAMPLES and all(0 < ms <= 1000 for ms in intervals) and 0 <= record.tracking_losses <= MAX_SAMPLES,
        "TIMING",
        "bounded positive frame intervals are needed",
    )
    period = 1000 / profile.refresh_hz
    duration, p95, p99 = fsum(intervals), _p(intervals, 0.95), _p(intervals, 0.99)
    missed = sum(max(0, floor(ms / period + 0.5) - 1) for ms in intervals)
    window = max(1, len(intervals) // 10)
    ratio = _p(intervals[-window:], 0.95) / _p(intervals[:window], 0.95)
    reasons = []
    if record.evidence != "physical":
        reasons.append("emulator evidence only")
    if record.clock_source != "compositor":
        reasons.append("compositor intervals unknown")
    if not record.operator or accepted_digest != record.digest(limits):
        reasons.append("independent operator approval unavailable")
    if duration < 600_000:
        reasons.append("shorter than ten minutes")
    if p95 > period * limits.p95_intervals or p99 > period * limits.p99_intervals or missed > limits.missed_max:
        reasons.append("frame interval or missed frame budget")
    if ratio > limits.thermal_ratio:
        reasons.append("sustained timing degradation")
    if record.tracking_losses or record.comfort != "acceptable" or record.stereo_issues:
        reasons.append("tracking, comfort or stereo evidence did not pass")
    return Qualification(
        qualified=not reasons,
        duration_ms=duration,
        refresh_interval_ms=period,
        p95_ms=p95,
        p99_ms=p99,
        missed=missed,
        last_to_first_p95=ratio,
        reasons=tuple(reasons),
    )
