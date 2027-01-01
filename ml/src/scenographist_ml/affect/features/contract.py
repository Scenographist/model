"""Small, rights-scoped environmental evidence fragments linked to an authorized exposure."""

import math
from collections.abc import Callable
from dataclasses import dataclass
from typing import Any, Literal

from ...canonical import Json, digest_of, parse_json, sha256_hex
from ...errors import Refusal, need
from ..schema import ExposureContext
from ..schema.wire import HEX, choice, fields, items, optional_digest, token

SOURCE_SCHEMA = "scenographist-model.affect-feature-source/v1"
REPORT_SCHEMA = "scenographist-model.affect-features/v1"
MAX_BYTES = 512 * 1024
BASIS = ("authored", "simulated", "physically-measured")
FIDELITY = ("authored", "analytic", "rendered", "device-replay", "physical")
type Value = float | int | tuple[str, ...]
type Unknown = Literal[
    "missing-evidence",
    "rights-withheld",
    "missing-channel",
    "uncalibrated",
    "unsupported",
    "indeterminate",
    "insufficient-samples",
]


@dataclass(frozen=True, slots=True)
class Source:
    """Evidence identity. The caller verifies the exact fragment and the rights to each dependency."""

    artifact_sha256: str
    fragment_sha256: str
    dependencies: tuple[str, ...]
    basis: str
    fidelity: str
    frame: str | None
    calibration_sha256: str | None
    synthetic: bool
    occupancy: str

    def to_json(self) -> dict[str, Json]:
        return {
            "artifactSha256": self.artifact_sha256,
            "fragmentSha256": self.fragment_sha256,
            "dependencies": self.dependencies,
            "basis": self.basis,
            "fidelity": self.fidelity,
            "frame": self.frame,
            "calibrationSha256": self.calibration_sha256,
            "synthetic": self.synthetic,
            "occupancy": self.occupancy,
        }


type Authorize = Callable[[ExposureContext, str, Source], bool]


@dataclass(frozen=True, slots=True)
class Reading:
    value: Value | None
    method: str | None = None
    # Inclusive bounds in the same unit, when supplied or propagated. None means unknown.
    interval: tuple[float, float] | None = None
    reason: Unknown | None = None


def unknown(reason: Unknown) -> Reading:
    return Reading(None, reason=reason)


def observed(value: Value, method: str, interval: tuple[float, float] | None = None) -> Reading:
    if isinstance(value, int | float):
        need(math.isfinite(value), "FEATURE_RANGE", "a derived reading is not finite")
    if interval is not None:
        need(
            isinstance(value, int | float) and interval[0] <= value <= interval[1] and all(map(math.isfinite, interval)),
            "FEATURE_RANGE",
            "a derived interval does not contain its reading",
        )
    return Reading(value, method, interval)


@dataclass(frozen=True, slots=True)
class Feature:
    name: str
    unit: str
    reading: Reading
    source: Source | None

    def to_json(self) -> dict[str, Json]:
        r = self.reading
        return {
            "name": self.name, "unit": self.unit, "status": "unknown" if r.reason is not None else "known",
            "value": r.value, "method": r.method, "interval": r.interval, "reason": r.reason,
            "source": self.source.to_json() if self.source is not None else None,
        }  # fmt: skip


@dataclass(frozen=True, slots=True)
class FeatureReport:
    exposure: ExposureContext
    features: tuple[Feature, ...]

    def to_json(self) -> dict[str, Json]:
        return {"schema": REPORT_SCHEMA, "exposure": self.exposure.to_json(), "features": [f.to_json() for f in self.features]}

    def digest(self) -> str:
        return digest_of(self.to_json())


def read_fragment(raw: bytes, exposure: ExposureContext, family: str) -> tuple[Source, Any]:
    need(isinstance(raw, bytes), "FEATURE_SHAPE", "a fragment is UTF-8 bytes")
    data = fields(
        parse_json(raw, MAX_BYTES),
        "schema exposureSha256 family artifactSha256 dependencies basis fidelity frame calibrationSha256 synthetic occupancy data",
    )
    need(data["schema"] == SOURCE_SCHEMA, "FEATURE_VERSION", "unsupported feature fragment version")
    need(data["exposureSha256"] == exposure.digest() and data["family"] == family, "FEATURE_SCOPE", "another exposure or channel")
    basis, fidelity = choice(data["basis"], BASIS), choice(data["fidelity"], FIDELITY)
    need(
        (basis == "authored" and fidelity == "authored")
        or (basis == "simulated" and fidelity in ("analytic", "rendered", "device-replay"))
        or (basis == "physically-measured" and fidelity == "physical" and exposure.modality == "physical"),
        "FEATURE_BASIS",
        "fidelity and presentation disagree with the basis",
    )
    need(type(data["synthetic"]) is bool, "FEATURE_SHAPE", "synthetic status must be explicit")
    deps = tuple(sorted(token(v, HEX) for v in items(data["dependencies"], 0, 64)))
    need(len(set(deps)) == len(deps), "FEATURE_SHAPE", "duplicate dependency digest")
    occupancy = choice(data["occupancy"], ("unspecified", "empty", "occupied"))
    if exposure.variant_id == "occupancy" and exposure.variant_value in ("empty", "occupied"):
        need(occupancy == exposure.variant_value, "FEATURE_SCOPE", "another occupancy scenario")
    source = Source(
        token(data["artifactSha256"], HEX), sha256_hex(raw), deps, basis, fidelity,
        None if data["frame"] is None else token(data["frame"]),
        optional_digest(data["calibrationSha256"]), data["synthetic"], occupancy,
    )  # fmt: skip
    return source, data["data"]


def scalar(value: object, low: float = -1e9, high: float = 1e9) -> float:
    if not isinstance(value, int | float) or isinstance(value, bool) or not low <= value <= high:
        raise Refusal("FEATURE_RANGE", "expected a finite number inside the supported range")
    return float(value)


def vector(value: object, size: int, low: float = -1e9, high: float = 1e9) -> tuple[float, ...]:
    return tuple(scalar(v, low, high) for v in items(value, size, size))


def point(value: object) -> tuple[float, float, float]:
    x, y, z = vector(value, 3)
    return x, y, z


def error_band(value: float, magnitude: object, *, nonnegative: bool = True) -> tuple[float, float] | None:
    if magnitude is None:
        return None
    half_width = scalar(magnitude, 0)
    return (max(0.0, value - half_width) if nonnegative else value - half_width, value + half_width)
