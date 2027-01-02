"""Orchestrate bounded environmental features for one authenticated exposure."""

import json
from collections import OrderedDict
from collections.abc import Callable, Collection, Mapping
from dataclasses import dataclass
from fractions import Fraction
from threading import Lock

from ...canonical import Json, digest_of, sha256_hex
from ...dimensions.schema.model import Clock, Dimensions
from ...dimensions.schema.number import WHOLE
from ...errors import Refusal, need
from ..schema import ExposureBinding, ExposureContext
from ..schema.wire import HEX, token
from . import route, signals, spatial
from .contract import Authorize, Feature, FeatureReport, Reading, Source, Unknown, read_fragment, unknown

# An omitted channel still gets every registered field, with an explicit reason.
UNITS: dict[str, dict[str, str]] = {
    "space": {"enclosureVolume": "m3", "enclosureProportion": "one", "enclosureWidth": "m", "enclosureHeight": "m", "enclosureDepth": "m"},
    "sight": {"sightlineVisibility": "one", "sightlineEnclosure": "one", "clearSightlineDepth": "m"},
    "materials": {"materialCategories": "category-set", "materialReflectanceContrast": "one", "materialRoughness": "one"},
    "image": {
        "linearRed": "one",
        "linearGreen": "one",
        "linearBlue": "one",
        "relativeImageContrast": "one",
        "visualDepth": "m",
        "projectedHorizon": "image-height",
    },
    "visual-transition": {"registeredImageChange": "one"},
    "lighting": {"illuminance": "lx", "luminance": "cd/m2", "authoredDimmerSetting": "one"},
    "acoustics": {
        "soundscapeSources": "category-set",
        "soundLevel": "dB SPL re 20 uPa",
        "soundPeak": "dB SPL re 20 uPa",
        "soundPeakFrequency": "Hz",
        "soundWindowDuration": "s",
        "soundArrival": "s",
        "soundArrivalSample": "sample",
    },
    "timing": {"cueDensity": "count/s", "avOffset": "s"},
    "motion": {"visualMotion": "px/s"},
    "route": {"routeDistance": "m", "plannedPace": "m/s", "transitionAngle": "deg", "interactionOpportunities": "count"},
}
WORLD = frozenset({"space", "sight", "lighting", "route"})
IMAGE = frozenset({"image", "motion", "visual-transition"})
MAX_CACHE_ENTRIES = 1024
METHOD_VERSION = "environmental-v1"


@dataclass(frozen=True, slots=True)
class _Cached:
    project_id: str
    dependencies: frozenset[str]
    readings: Mapping[str, Reading]


class FeatureCache:
    """Process-local LRU for numerical results. Source rights are checked independently on every extraction."""

    def __init__(self, capacity: int = 256) -> None:
        need(type(capacity) is int and 1 <= capacity <= MAX_CACHE_ENTRIES, "FEATURE_LIMIT", "cache capacity out of bounds")
        self._capacity = capacity
        self._entries: OrderedDict[str, _Cached] = OrderedDict()
        self._lock = Lock()
        self._hits = self._misses = 0

    @property
    def counts(self) -> tuple[int, int]:
        with self._lock:
            return self._hits, self._misses

    def _value(
        self,
        key: str,
        project: str,
        source: Source,
        compute: Callable[[], Mapping[str, Reading]],
    ) -> Mapping[str, Reading]:
        with self._lock:
            if key in self._entries:
                self._entries.move_to_end(key)
                self._hits += 1
                return self._entries[key].readings
            result = compute()
            deps = frozenset(
                (
                    source.artifact_sha256,
                    *source.dependencies,
                    *((source.calibration_sha256,) if source.calibration_sha256 else ()),
                )
            )
            self._entries[key] = _Cached(project, deps, result)
            self._misses += 1
            if len(self._entries) > self._capacity:
                self._entries.popitem(last=False)
            return result

    def invalidate(self, project_id: str, changed: Collection[str]) -> int:
        """Remove components that consumed retired dependency digests from the caller's edit receipt."""
        need(len(changed) <= MAX_CACHE_ENTRIES, "FEATURE_LIMIT", "too many invalidation digests")
        retired = frozenset(token(digest, HEX) for digest in changed)
        with self._lock:
            keys = [key for key, entry in self._entries.items() if entry.project_id == project_id and entry.dependencies & retired]
            for key in keys:
                del self._entries[key]
            return len(keys)


def _clock(dimensions: Dimensions, context: ExposureContext) -> Clock:
    need(
        (dimensions.project, dimensions.scene, dimensions.revision, dimensions.take, dimensions.graph, dimensions.policy)
        == (context.project_id, context.scene_id, context.revision, context.take_id, context.graph_sha256, context.policy_sha256),
        "FEATURE_SCOPE",
        "dimensions belong to another exposure",
    )
    clock = dimensions.clocks.get(context.clock_id)
    if clock is None:
        raise Refusal("FEATURE_SCOPE", "the exposure clock is missing")
    return clock


def _frame(dimensions: Dimensions, context: ExposureContext, family: str, source: Source) -> None:
    if family in WORLD or family in IMAGE:
        frame = dimensions.frames.get(source.frame or "")
        expected = "image" if family in IMAGE else "world"
        need(frame is not None and frame.status == "known" and frame.kind == expected, "FEATURE_FRAME", "unregistered coordinate frame")
    elif family == "timing":
        need(source.frame == context.clock_id, "FEATURE_FRAME", "the timing evidence belongs to another clock")
    else:
        need(source.frame is None, "FEATURE_FRAME", "this channel has no coordinate frame")


def _numerical_key(context: ExposureContext, family: str, source: Source, data: Json, clock: Clock) -> str:
    # Each source is authorized against the complete revised exposure before this key is used.
    # No revision-wide cache flush is needed when the authorized fragment and its prerequisites survive an edit.
    identity = context.to_json()
    coordinates = (
        identity
        if family == "sight"
        else {key: value for key, value in identity.items() if key not in {"revision", "takeId", "takeSha256", "graphSha256"}}
    )
    return digest_of(
        {
            "method": METHOD_VERSION,
            "family": family,
            "coordinates": coordinates,
            "clock": (clock.unit, str(clock.per_second), clock.event),
            "source": {key: value for key, value in source.to_json().items() if key != "fragmentSha256"},
            # Only an internal selector. External reports use the repository's canonical digest,
            # and the trusted authorizer gets the exact source bytes' digest.
            "data": sha256_hex(json.dumps(data, ensure_ascii=True, sort_keys=True, separators=(",", ":"), allow_nan=False)),
        }
    )


def _compute(
    family: str,
    data: Json,
    source: Source,
    context: ExposureContext,
    clock: Clock,
) -> Mapping[str, Reading]:
    speed = clock.per_second or Fraction(1)
    whole = clock.unit in WHOLE
    match family:
        case "space":
            return spatial.space(data, source)
        case "sight":
            need(source.basis == "simulated", "FEATURE_BASIS", "native visibility describes a scene projection")
            return spatial.sight(data, source, context)
        case "materials":
            return spatial.materials(data, source)
        case "image":
            return spatial.image(data, source)
        case "visual-transition":
            return {"registeredImageChange": spatial.transition(data, source, context)}
        case "lighting":
            return signals.lighting(data, source)
        case "acoustics":
            return signals.acoustics(data, source, audio_profile=context.audio_profile)
        case "timing":
            readings = signals.timing(data, start=context.start, end=context.end, per_second=speed, whole=whole, audio_profile=context.audio_profile)
            if source.basis == "physically-measured" and source.calibration_sha256 is None and "avOffset" in readings:
                readings["avOffset"] = unknown("uncalibrated")
            return readings
        case "motion":
            reading = signals.motion(data, start=context.start, end=context.end, per_second=speed, whole=whole)
            if source.basis == "physically-measured" and source.calibration_sha256 is None:
                reading = unknown("uncalibrated")
            return {"visualMotion": reading}
        case "route":
            need(source.basis == "authored", "FEATURE_BASIS", "route features describe the plan")
            duration = float((context.end - context.start) / speed)
            return route.route(data, source, context, duration_s=duration)
    raise AssertionError("unregistered feature family")


def _family(
    family: str,
    raw: bytes | None,
    context: ExposureContext,
    dimensions: Dimensions,
    *,
    authorize: Authorize,
    clock: Clock,
    cache: FeatureCache | None,
) -> tuple[Source | None, Mapping[str, Reading], Unknown]:
    if raw is None:
        missing: Unknown = "missing-evidence"
        if family in IMAGE and context.render_profile is None and context.modality in ("render", "desktop", "VR", "AR"):
            missing = "missing-channel"
        return None, {}, missing
    source, data = read_fragment(raw, context, family)
    if authorize(context, family, source) is not True:
        return None, {}, "rights-withheld"
    _frame(dimensions, context, family, source)
    if family in IMAGE and context.render_profile is None and context.modality != "physical":
        return source, {}, "missing-channel"

    # The native answer contains revision and exact query hashes, all present in the numerical key.
    def compute() -> Mapping[str, Reading]:
        return _compute(family, data, source, context, clock)

    readings = compute() if cache is None else cache._value(_numerical_key(context, family, source, data, clock), context.project_id, source, compute)
    return source, readings, "missing-channel"


def extract_features(
    binding: ExposureBinding,
    dimensions: Dimensions,
    fragments: Mapping[str, bytes],
    *,
    authorize: Authorize,
    cache: FeatureCache | None = None,
) -> FeatureReport:
    """Bind all summaries to a single station, clock interval, scenario, and presentation."""
    context = binding.context
    clock = _clock(dimensions, context)
    need(len(fragments) <= len(UNITS) and fragments.keys() <= UNITS.keys(), "FEATURE_SHAPE", "unexpected feature channel")
    features: list[Feature] = []
    for family, units in UNITS.items():
        source, readings, absent = _family(family, fragments.get(family), context, dimensions, authorize=authorize, clock=clock, cache=cache)
        features.extend(Feature(name, unit, readings.get(name, unknown(absent)), source) for name, unit in units.items())
    return FeatureReport(context, tuple(features))
