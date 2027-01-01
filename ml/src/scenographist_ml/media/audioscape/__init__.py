"""Editable, offline stereo recipes with externally authorized non-musical stems."""

from dataclasses import dataclass
from fractions import Fraction
from hashlib import sha256
from itertools import pairwise
from math import isfinite

import numpy as np
from numpy.typing import NDArray
from scipy.signal import resample_poly

from scenographist_ml.scientific import audio, sound

RATE = 48_000
MAX_SAMPLES = RATE * 10
STEM_LIMIT = 32
INPUT_RATES = frozenset({16_000, 24_000, 32_000, 44_100, RATE, 88_200, 96_000})
Vec = tuple[float, float, float]
Array = NDArray[np.float64]


@dataclass(frozen=True, kw_only=True)
class Mark:
    sample: int
    position_m: Vec
    zone: str


@dataclass(frozen=True, kw_only=True)
class Listener:
    id: str
    marks: tuple[Mark, ...]
    right: Vec = (1, 0, 0)


@dataclass(frozen=True, kw_only=True)
class Portal:
    zones: tuple[str, str]
    # Changes are (sample, authored level loss in dB). None represents a closed path.
    changes: tuple[tuple[int, float | None], ...]
    fade_samples: int


@dataclass(frozen=True, kw_only=True)
class Stem:
    asset_id: str
    version: int
    digest: str
    duration: int | None
    authorized: bool
    description: str
    mono: Array
    rate_hz: int = RATE

    @property
    def key(self) -> tuple[str, int]:
        return self.asset_id, self.version


@dataclass(frozen=True, kw_only=True)
class Source:
    id: str
    stem: tuple[str, int]
    marks: tuple[Mark, ...]
    start: int
    stop: int
    role: str
    gain_db: float = 0
    occlusion_db: float = 0
    fade_samples: int = 0
    loop: bool = False
    muted: bool = False
    essential: bool = False
    alternative: str | None = None  # Approved caption or equivalent visual cue.


@dataclass(frozen=True, kw_only=True)
class Plan:
    samples: int
    zones: tuple[str, ...]
    portals: tuple[Portal, ...]
    sources: tuple[Source, ...]


@dataclass(frozen=True, kw_only=True)
class StemConversion:
    source_rate_hz: int
    source_samples: int
    output_samples: int
    # Extra time between the end of the source and the end of the discrete review buffer.
    end_residual_s: Fraction
    method: str
    output_digest: str


@dataclass(frozen=True, kw_only=True)
class Cue:
    source: str
    stem: tuple[str, int]
    digest: str | None
    interval: tuple[int, int]
    status: str
    alternative: str | None
    conversion: StemConversion | None = None


@dataclass(frozen=True, kw_only=True)
class Preview:
    stereo: Array
    cues: tuple[Cue, ...]
    peak_dbfs: float | None
    rms_dbfs: float | None
    clipped_samples: int
    # A numerical preview has no device callback or loudness calibration.
    callback_underruns: int | None = None
    loudness_lufs: float | None = None


def _validate(plan: Plan, listener: Listener, stems: tuple[Stem, ...]) -> None:
    if type(plan.samples) is not int or not 1 <= plan.samples <= MAX_SAMPLES or not 1 <= len(plan.zones) <= 64:
        raise ValueError("preview duration or zone budget")
    if len(plan.sources) > STEM_LIMIT or len(stems) > STEM_LIMIT or len(plan.portals) > 64:
        raise ValueError("preview input budget")
    zones = set(plan.zones)
    if len(zones) != len(plan.zones) or "" in zones:
        raise ValueError("zone identities")
    if len({s.id for s in plan.sources}) != len(plan.sources) or len({s.key for s in stems}) != len(stems):
        raise ValueError("ambiguous source or stem identity")
    if len(listener.right) != 3 or not all(isfinite(x) for x in listener.right) or not np.isclose(np.linalg.norm(listener.right), 1):
        raise ValueError("listener right must be a unit vector")
    paths = (listener.marks, *(s.marks for s in plan.sources))
    for marks in paths:
        if not 1 <= len(marks) <= 512 or marks[0].sample != 0:
            raise ValueError("missing route origin or route budget")
        if any(m.zone not in zones or type(m.sample) is not int or not 0 <= m.sample < plan.samples for m in marks):
            raise ValueError("route outside preview")
        if any(len(m.position_m) != 3 or any(not isfinite(x) or abs(x) > 10_000 for x in m.position_m) for m in marks):
            raise ValueError("invalid route position")
        if any(a.sample >= b.sample for a, b in pairwise(marks)):
            raise ValueError("unordered route marks")
    portal_keys = [frozenset(p.zones) for p in plan.portals]
    if len(set(portal_keys)) != len(portal_keys):
        raise ValueError("ambiguous direct portal")
    for portal, key in zip(plan.portals, portal_keys, strict=True):
        if len(key) != 2 or not key <= zones or type(portal.fade_samples) is not int or not 1 <= portal.fade_samples <= plan.samples:
            raise ValueError("invalid portal endpoints or fade")
        changes = portal.changes
        if not 1 <= len(changes) <= 512 or changes[0][0] != 0:
            raise ValueError("missing portal initial state or state budget")
        if any(type(at) is not int or not 0 <= at < plan.samples or (loss is not None and not 0 <= loss <= 120) for at, loss in changes):
            raise ValueError("invalid portal state")
        if any(b[0] - a[0] < portal.fade_samples for a, b in pairwise(changes)):
            raise ValueError("overlapping portal transitions")
    for source in plan.sources:
        if (
            any(type(n) is not int for n in (source.start, source.stop, source.fade_samples))
            or not 0 <= source.start < source.stop <= plan.samples
            or not 0 <= source.fade_samples <= (source.stop - source.start) // 2
        ):
            raise ValueError("invalid cue interval or fade")
        if not -120 <= source.gain_db <= 24 or not 0 <= source.occlusion_db <= 120:
            raise ValueError("invalid source level")
        if source.role not in {"bed", "object", "one-shot"} or (source.loop and source.role == "one-shot"):
            raise ValueError("invalid source role or loop")


def _route(marks: tuple[Mark, ...], timeline: NDArray[np.int64], zones: tuple[str, ...]) -> tuple[Array, NDArray[np.int64]]:
    times = [m.sample for m in marks]
    points = np.asarray([m.position_m for m in marks])
    indices = np.searchsorted(times, timeline, side="right") - 1
    zone_ids = np.asarray([zones.index(m.zone) for m in marks], dtype=np.int64)
    return np.column_stack([np.interp(timeline, times, points[:, axis]) for axis in range(3)]), zone_ids[indices]


def _portal_gain(portal: Portal, timeline: NDArray[np.int64]) -> Array:
    at = [sample for sample, _ in portal.changes]
    levels = np.asarray([0.0 if db is None else 10 ** (-db / 20) for _, db in portal.changes])
    current = np.searchsorted(at, timeline, side="right") - 1
    fraction = np.minimum((timeline - np.asarray(at)[current]) / portal.fade_samples, 1)
    previous = levels[np.maximum(current - 1, 0)]
    return previous + (levels[current] - previous) * fraction


def _stem_status(source: Source, stem: Stem | None, *, quiet: bool) -> str:
    if source.muted or quiet:
        return "muted"
    if stem is None or stem.authorized is not True:
        return "rights unavailable"
    if stem.duration is None:
        return "duration unavailable"
    if type(stem.rate_hz) is not int or stem.rate_hz not in INPUT_RATES:
        return "unsupported stem sample rate"
    if type(stem.duration) is not int or not 0 < stem.duration * RATE <= MAX_SAMPLES * stem.rate_hz:
        return "invalid stem format"
    mono = stem.mono
    if mono.dtype != np.dtype("<f8") or mono.shape != (stem.duration,):
        return "invalid stem format"
    if not np.isfinite(mono).all() or np.max(np.abs(mono)) > 1:
        return "samples outside full scale"
    if sha256(mono.tobytes()).hexdigest() != stem.digest:
        return "stem bytes differ"
    if source.loop and abs(float(mono[0] - mono[-1])) > 1e-6:
        return "loop seam"
    return "playing"


def _converted(stem: Stem, *, loop: bool) -> tuple[Array | None, StemConversion | None]:
    assert stem.duration is not None  # noqa: S101  validated by _stem_status
    ratio = Fraction(RATE, stem.rate_hz)
    exact_count = stem.duration * ratio
    if loop and exact_count.denominator != 1:
        return None, None  # repeating a rounded period would drift on every repetition
    if stem.rate_hz == RATE:
        mono = stem.mono
        method = "identity"
    else:
        mono = np.asarray(
            resample_poly(stem.mono, ratio.numerator, ratio.denominator, window=("kaiser", 5.0), padtype="wrap" if loop else "constant"),
            dtype="<f8",
        )
        method = "polyphase-periodic" if loop else "polyphase-zero-padded"
    return mono, StemConversion(
        source_rate_hz=stem.rate_hz,
        source_samples=stem.duration,
        output_samples=len(mono),
        end_residual_s=(len(mono) - exact_count) / RATE,
        method=method,
        output_digest=stem.digest if method == "identity" else sha256(mono.tobytes()).hexdigest(),
    )


def _mix(
    plan: Plan,
    listener: Listener,
    source: Source,
    mono: Array,
    output: Array,
) -> None:
    timeline = np.arange(source.start, source.stop, dtype=np.int64)
    listener_m, listener_zones = _route(listener.marks, timeline, plan.zones)
    emitter_m, emitter_zones = _route(source.marks, timeline, plan.zones)
    delta = emitter_m - listener_m
    distance = np.linalg.norm(delta, axis=1)
    reference = np.maximum(distance, 1)
    db = sound.level(source.gain_db - source.occlusion_db, 1, reference).value
    portal_gain = np.asarray(emitter_zones == listener_zones, dtype=np.float64)
    for portal in plan.portals:
        a, b = (plan.zones.index(zone) for zone in portal.zones)
        across = ((emitter_zones == a) & (listener_zones == b)) | ((emitter_zones == b) & (listener_zones == a))
        portal_gain[across] = _portal_gain(portal, timeline[across])
    age = timeline - source.start
    signal = mono[age % len(mono)] if source.loop else np.pad(mono[: len(age)], (0, max(0, len(age) - len(mono))))
    if source.fade_samples:
        signal = signal * np.minimum(1, np.minimum(age, len(age) - 1 - age) / source.fade_samples)
    balance = np.clip((delta @ np.asarray(listener.right)) / reference, -1, 1)
    amplitudes = signal * portal_gain * (10 ** (db / 20))
    output[source.start : source.stop] += amplitudes[:, None] * np.sqrt(np.column_stack((1 - balance, 1 + balance)) / 2)


def preview(plan: Plan, listener: Listener, stems: tuple[Stem, ...], *, quiet: bool = False) -> Preview:
    """Reference direct-level preview at exactly 48 kHz; no reverb or acoustic propagation."""
    _validate(plan, listener, stems)
    by_key = {stem.key: stem for stem in stems}
    output = np.zeros((plan.samples, 2), dtype=np.float64)
    cues = []
    conversions: dict[tuple[tuple[str, int], bool], tuple[Array | None, StemConversion | None]] = {}
    for source in plan.sources:
        stem = by_key.get(source.stem)
        status = _stem_status(source, stem, quiet=quiet)
        conversion = None
        if status == "playing" and stem is not None:
            key = stem.key, source.loop
            if key not in conversions:
                conversions[key] = _converted(stem, loop=source.loop)
            mono, conversion = conversions[key]
            if mono is None:
                status = "converted loop is not sample-aligned"
            else:
                _mix(plan, listener, source, mono, output)
        if status != "playing" and source.essential and not source.alternative:
            status += "; essential alternative missing"
        cues.append(
            Cue(
                source=source.id,
                stem=source.stem,
                digest=stem.digest if stem else None,
                interval=(source.start, source.stop),
                status=status,
                alternative=source.alternative,
                conversion=conversion,
            )
        )
    peak, rms = audio.level(output)
    return Preview(stereo=output, cues=tuple(cues), peak_dbfs=peak, rms_dbfs=rms, clipped_samples=int(np.count_nonzero(np.abs(output) > 1)))
