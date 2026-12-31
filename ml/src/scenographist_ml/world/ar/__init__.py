"""Metric AR fit, independent survey checks and a read-only plan fallback."""

from dataclasses import asdict, dataclass, replace
from hashlib import sha256
from json import dumps
from math import acos, asin, atan2, cos, degrees, isfinite, pi, sin
from re import fullmatch
from statistics import median
from typing import Literal

import numpy as np
from numpy.typing import NDArray

from scenographist_ml.errors import need

type Point = tuple[float, float, float]
type Vector = NDArray[np.float64]
type Verdict = Literal["pass", "fail", "unknown"]
MAX_COORDINATE_M = 10_000
MIN_BASELINE_M = 0.5
MAX_TILT_DEG = 10
UNITS = {"m": 1.0, "cm": 0.01, "mm": 0.001, "ft": 0.3048, "in": 0.0254}
SURVEY = frozenset({"total-station", "laser-measure", "tape"})


@dataclass(frozen=True, kw_only=True)
class Target:
    take_digest: str
    object_id: str
    dimensions_m: Point
    intended_use: str


@dataclass(frozen=True, kw_only=True)
class SurveyPoint:
    id: str
    take_m: Point
    surveyed: Point
    unit: str
    uncertainty_m: float
    method: str


@dataclass(frozen=True, kw_only=True)
class Fit:
    target: Target
    anchors: tuple[SurveyPoint, SurveyPoint]
    raw_to_level: tuple[Point, Point, Point]
    yaw_rad: float
    offset_m: Point
    observed_ms: int
    expires_ms: int
    baseline_error_m: float


@dataclass(frozen=True, kw_only=True)
class Limits:
    intended_use: str
    reference: str
    preregistered_ms: int
    position_m: float
    scale_ratio: float
    heading_deg: float
    drift_m: float


@dataclass(frozen=True, kw_only=True)
class Assessment:
    fit: Fit
    verdict: Verdict
    limits: Limits | None
    checkpoints: tuple[SurveyPoint, ...]
    drift_checkpoints: tuple[SurveyPoint, ...]
    drift_observed_ms: int | None
    median_m: float
    worst_m: float
    scale_ratio: float | None
    heading_error_deg: float | None
    worst_drift_m: float | None
    reasons: tuple[str, ...]


def _xyz(value: NDArray[np.float64]) -> Point:
    return float(value[0]), float(value[1]), float(value[2])


def _finite(point: Point) -> bool:
    return len(point) == 3 and all(isfinite(x) for x in point)


def _metres(p: SurveyPoint) -> Vector:
    need(
        p.id and p.method in SURVEY and p.unit in UNITS and _finite(p.surveyed) and _finite(p.take_m) and 0 <= p.uncertainty_m <= 5,
        "SURVEY",
        "use bounded surveyed points and known units",
    )
    metres = np.asarray(p.surveyed, dtype=np.float64) * UNITS[p.unit]
    need(
        np.max(np.abs(metres)) <= MAX_COORDINATE_M and max(map(abs, p.take_m)) <= MAX_COORDINATE_M,
        "SURVEY",
        "survey coordinates exceed the local frame",
    )
    return metres


def _level(normal: Point) -> NDArray[np.float64]:
    need(_finite(normal) and 1e-9 < max(map(abs, normal)) <= 10_000, "FLOOR", "invalid floor normal")
    n = np.asarray(normal) / np.linalg.norm(normal)
    c = float(n[1])
    need(c > 0 and degrees(acos(min(1.0, c))) <= MAX_TILT_DEG, "FLOOR", "floor normal faces down or exceeds tilt limit")
    x, _, z = _xyz(n)
    cross = np.array([[0, -x, 0], [x, 0, z], [0, -z, 0]])
    # Rodrigues rotation taking the measured floor normal onto +Y.
    return np.asarray(np.eye(3) + cross + (cross @ cross) / (1 + c), dtype=np.float64)


def _yaw(p: Vector) -> float:
    return atan2(-float(p[0]), -float(p[2]))


def _turn(p: Point, angle: float) -> Vector:
    x, y, z = p
    c, s = cos(angle), sin(angle)
    return np.asarray([c * x + s * z, y, -s * x + c * z])


def _horizontal(p: Vector) -> float:
    return float(np.hypot(p[0], p[2]))


def fit_floor(
    target: Target,
    anchors: tuple[SurveyPoint, SurveyPoint],
    normal: Point,
    *,
    observed_ms: int,
    expires_ms: int,
) -> Fit:
    need(
        fullmatch(r"[a-f0-9]{64}", target.take_digest)
        and target.object_id
        and target.intended_use
        and len(target.dimensions_m) == 3
        and all(0 < x <= 100 for x in target.dimensions_m),
        "TARGET",
        "identify the frozen object and exact dimensions",
    )
    need(0 <= observed_ms < expires_ms and len(anchors) == 2, "OBSERVATION", "scope two anchors and a validity window")
    level = _level(normal)
    a, b = anchors
    local_a, local_b = level @ _metres(a), level @ _metres(b)
    take_delta, site_delta = np.asarray(b.take_m) - a.take_m, local_b - local_a
    take_run, site_run = _horizontal(take_delta), _horizontal(site_delta)
    need(
        a.id != b.id and min(take_run, site_run) >= MIN_BASELINE_M and all(abs(d[1]) <= _horizontal(d) * (3**-0.5) for d in (take_delta, site_delta)),
        "BASELINE",
        "anchors must have a nonvertical metric baseline of at least half a metre",
    )
    yaw = (_yaw(site_delta) - _yaw(take_delta) + pi) % (2 * pi) - pi
    translation = _xyz(local_a - _turn(a.take_m, yaw))
    return Fit(
        target=target,
        anchors=anchors,
        raw_to_level=(_xyz(level[0]), _xyz(level[1]), _xyz(level[2])),
        yaw_rad=yaw,
        offset_m=translation,
        observed_ms=observed_ms,
        expires_ms=expires_ms,
        baseline_error_m=abs(site_run - take_run),
    )


def place(fit: Fit, point: Point) -> Point:
    need(_finite(point), "POINT", "placement requires a finite take point")
    return _xyz(_turn(point, fit.yaw_rad) + fit.offset_m)


def _verdict(value: float, uncertainty: float, limit: float) -> Verdict:
    if value + uncertainty <= limit:
        return "pass"
    return "fail" if value - uncertainty > limit else "unknown"


def _checks(fit: Fit, checks: tuple[SurveyPoint, ...]) -> dict[str, Vector]:
    anchor_ids = {a.id for a in fit.anchors}
    anchor_points = {a.take_m for a in fit.anchors}
    need(
        1 <= len(checks) <= 64
        and len({c.id for c in checks}) == len({c.take_m for c in checks}) == len(checks)
        and not any(c.id in anchor_ids or c.take_m in anchor_points for c in checks),
        "INDEPENDENCE",
        "each check must identify a distinct point withheld from fit",
    )
    level = np.array(fit.raw_to_level)
    return {c.id: level @ _metres(c) for c in checks}


def _span(a: SurveyPoint, b: SurveyPoint, fit: Fit, measured: dict[str, Vector]) -> tuple[float, float | None, float]:
    expected = np.asarray(place(fit, b.take_m)) - place(fit, a.take_m)
    observed = measured[b.id] - measured[a.id]
    length = float(np.linalg.norm(expected))
    need(length >= MIN_BASELINE_M, "SPAN", "independent metric span is too short")
    scale = abs(float(np.linalg.norm(observed)) / length - 1)
    heading = (
        abs(degrees((_yaw(observed) - _yaw(expected) + pi) % (2 * pi) - pi))
        if min(_horizontal(observed), _horizontal(expected)) >= MIN_BASELINE_M
        else None
    )
    return scale, heading, length


def assess(
    fit: Fit,
    checks: tuple[SurveyPoint, ...],
    limits: Limits | None,
    *,
    repeated: tuple[SurveyPoint, ...] = (),
    repeated_ms: int | None = None,
) -> Assessment:
    measured = _checks(fit, checks)
    errors = tuple(float(np.linalg.norm(measured[c.id] - place(fit, c.take_m))) for c in checks)
    reasons = []
    statuses: list[Verdict] = []
    scale, heading, drift = None, None, None
    if limits is None:
        reasons.append("independent use-specific tolerance unavailable")
    else:
        need(
            limits.intended_use == fit.target.intended_use
            and limits.reference
            and 0 <= limits.preregistered_ms < fit.observed_ms
            and 0 < limits.position_m <= 1
            and 0 < limits.scale_ratio <= 1
            and 0 < limits.heading_deg <= 45
            and 0 < limits.drift_m <= 1,
            "TOLERANCE",
            "register limits before observations",
        )
        anchor_uncertainty = sum(a.uncertainty_m for a in fit.anchors)
        anchor_span = _horizontal(np.asarray(fit.anchors[1].take_m) - fit.anchors[0].take_m)
        statuses.append(_verdict(fit.baseline_error_m / anchor_span, anchor_uncertainty / anchor_span, limits.scale_ratio))
        statuses.extend(_verdict(e, anchor_uncertainty + c.uncertainty_m, limits.position_m) for c, e in zip(checks, errors, strict=True))
        if statuses[0] != "pass":
            reasons.append("anchor baseline disagrees with metric scale")
        if any(s != "pass" for s in statuses[1:]):
            reasons.append("withheld position residual")
        if len(checks) >= 2:
            a, b = checks[:2]
            scale, heading, length = _span(a, b, fit, measured)
            uncertainty = a.uncertainty_m + b.uncertainty_m
            scale_status = _verdict(scale, uncertainty / length, limits.scale_ratio)
            heading_status: Verdict = "unknown"
            if heading is not None:
                horizontal = min(_horizontal(measured[b.id] - measured[a.id]), _horizontal(np.asarray(b.take_m) - a.take_m))
                heading_status = _verdict(heading, degrees(asin(min(1, uncertainty / horizontal))), limits.heading_deg)
            statuses.extend((scale_status, heading_status))
            if scale_status != "pass" or heading_status != "pass":
                reasons.append("withheld span scale or orientation")
        else:
            statuses.append("unknown")
            reasons.append("held-out scale and heading need a second point")
        if repeated:
            need(
                repeated_ms is not None
                and fit.observed_ms < repeated_ms < fit.expires_ms
                and {p.id: p.take_m for p in repeated} == {p.id: p.take_m for p in checks},
                "DRIFT",
                "repeat the same checkpoints later in the same live calibration window",
            )
            later = _checks(fit, repeated)
            uncertainty_at = {p.id: p.uncertainty_m for p in repeated}
            deltas = tuple(float(np.linalg.norm(later[p.id] - measured[p.id])) for p in checks)
            drift = max(deltas)
            drift_status = [_verdict(e, uncertainty_at[p.id] + p.uncertainty_m, limits.drift_m) for p, e in zip(checks, deltas, strict=True)]
            statuses.extend(drift_status)
            if any(s != "pass" for s in drift_status):
                reasons.append("tracking drift exceeds or overlaps tolerance")
        else:
            reasons.append("tracking drift unmeasured")
    verdict: Verdict = "fail" if "fail" in statuses else "pass" if statuses and all(s == "pass" for s in statuses) else "unknown"
    return Assessment(
        fit=fit,
        verdict=verdict,
        limits=limits,
        checkpoints=checks,
        drift_checkpoints=repeated,
        drift_observed_ms=repeated_ms,
        median_m=median(errors),
        worst_m=max(errors),
        scale_ratio=scale,
        heading_error_deg=heading,
        worst_drift_m=drift,
        reasons=tuple(reasons),
    )


@dataclass(frozen=True, kw_only=True)
class Preview:
    target: Target
    view: Literal["plan", "requesting", "aligning", "overlay"] = "plan"
    epoch: int = 0
    alignment: Fit | None = None
    started_ms: int | None = None
    reason: str | None = None


def start(preview: Preview, *, user_gesture: bool, supported: bool, now_ms: int) -> Preview:
    if preview.view != "plan" or not user_gesture:
        return preview
    return (
        replace(preview, view="requesting", epoch=preview.epoch + 1, started_ms=now_ms, reason=None)
        if supported
        else replace(preview, reason="hardware or browser unavailable")
    )


def observation(preview: Preview, epoch: int, proof: Assessment, *, now_ms: int) -> Preview:
    fit = proof.fit
    if preview.view != "aligning" or epoch != preview.epoch:
        return preview
    if (
        fit.target != preview.target
        or preview.started_ms is None
        or not 0 <= preview.started_ms <= fit.observed_ms <= now_ms < fit.expires_ms
        or proof.verdict != "pass"
    ):
        return replace(preview, reason="alignment stale, out of scope or insufficient")
    return replace(preview, view="overlay", alignment=fit, reason=None)


def lifecycle(preview: Preview, event: str, *, epoch: int, now_ms: int) -> Preview:
    """Only explicit permission and a new fit enable a live overlay."""
    if epoch != preview.epoch:
        return preview
    if event == "granted" and preview.view == "requesting":
        return replace(preview, view="aligning")
    if event in {"denied", "cancelled", "lost", "origin moved", "take changed", "hidden", "ended", "reload"}:
        return Preview(target=preview.target, epoch=epoch + 1, reason=event)
    if preview.alignment is not None and not preview.alignment.observed_ms <= now_ms < preview.alignment.expires_ms:
        return Preview(target=preview.target, epoch=epoch + 1, reason="alignment expired")
    return preview


@dataclass(frozen=True, kw_only=True)
class FieldProfile:
    id: str
    hardware: str
    runtime: str
    build: str


@dataclass(frozen=True, kw_only=True)
class FieldReceipt:
    profile: FieldProfile
    evidence: Literal["browser-double", "physical"]
    assessment: Assessment
    tracking_lost_ms: int
    plan_restored_ms: int
    realigned_ms: int
    operator: str

    def digest(self) -> str:
        data = dumps(asdict(self), sort_keys=True, separators=(",", ":"), allow_nan=False).encode()
        return sha256(data).hexdigest()


def field_status(receipt: FieldReceipt, profile: FieldProfile, target: Target, *, accepted_digest: str | None = None) -> tuple[str, ...]:
    """Report blockers for one observed handset or passthrough profile."""
    result = receipt.assessment
    need(
        receipt.profile == profile and result.fit.target == target and all((profile.id, profile.hardware, profile.runtime, profile.build)),
        "PROFILE",
        "field receipt must match the exact build, hardware and frozen object",
    )
    reasons = []
    if receipt.evidence != "physical":
        reasons.append("physical device evidence unavailable")
    if result.verdict != "pass" or result.worst_drift_m is None or result.drift_observed_ms is None:
        reasons.append("independent position, scale, heading and drift must pass")
    if not result.fit.observed_ms <= receipt.tracking_lost_ms <= receipt.plan_restored_ms < receipt.realigned_ms < result.fit.expires_ms:
        reasons.append("tracking recovery timing unavailable")
    if not receipt.operator or accepted_digest != receipt.digest():
        reasons.append("independently accepted operator receipt unavailable")
    return tuple(reasons)
