"""Existing scientific solvers and contextual audio, lighting and timing summaries."""

import math
from fractions import Fraction
from itertools import pairwise

import numpy as np

from ...canonical import Json
from ...dimensions.schema.model import Clock
from ...dimensions.schema.number import number
from ...dimensions.timeline.clock import TICKS
from ...dimensions.timeline.show import Show
from ...errors import Refusal, need
from ...scientific import audio as signal
from ...scientific import light, sound
from ...scientific.checked import Refused
from ..schema.wire import choice, fields, integer, items, token
from .contract import Reading, Source, Unknown, error_band, observed, point, scalar, unknown, vector

MAX_SAMPLES = 48_000
MAX_MARKS = 2_000


def _reading(value: object, error: object, method: str, *, nonnegative: bool = True) -> Reading:
    if value is None:
        need(error is None, "FEATURE_SHAPE", "an absent value has no error bound")
        return unknown("missing-channel")
    n = scalar(value, low=0 if nonnegative else -300)
    return observed(n, method, error_band(n, error, nonnegative=nonnegative))


def lighting(raw: object, source: Source) -> dict[str, Reading]:
    data = fields(raw, "kind input")
    kind = choice(data["kind"], ("target", "meter", "point-source"))
    if kind == "target":
        need(source.basis == "authored", "FEATURE_BASIS", "a setting is authored")
        setting = fields(data["input"], "dimmerFraction")
        return {"authoredDimmerSetting": observed(scalar(setting["dimmerFraction"], 0, 1), "authored-dimmer-setting")}
    if kind == "meter":
        need(source.basis == "physically-measured", "FEATURE_BASIS", "only a physical meter yields measured light")
        meter = fields(data["input"], "lux luxError luminanceCdM2 luminanceError")
        if source.calibration_sha256 is None:
            return {"illuminance": unknown("uncalibrated"), "luminance": unknown("uncalibrated")}
        return {
            "illuminance": _reading(meter["lux"], meter["luxError"], "calibrated-illuminance-meter"),
            "luminance": _reading(meter["luminanceCdM2"], meter["luminanceError"], "calibrated-luminance-meter"),
        }
    need(source.basis == "simulated", "FEATURE_BASIS", "the direct light solver yields an estimate")
    model = fields(data["input"], "pointM normal lamps occluders errorLx")
    at, facing = point(model["pointM"]), vector(model["normal"], 3, -1, 1)
    need(abs(math.hypot(*facing) - 1) <= 1e-6, "FEATURE_RANGE", "a surface normal must be a unit vector")
    lamps = [vector(row, 4) for row in items(model["lamps"], 0, 64)]
    intensities = [scalar(row[3], 0, 1e7) for row in lamps]
    triangles = [tuple(point(p) for p in items(t, 3, 3)) for t in items(model["occluders"], 0, 512)]
    if source.calibration_sha256 is None:
        return {"illuminance": unknown("uncalibrated")}
    try:
        result = light.illuminance(
            [at],
            [facing],
            np.asarray([row[:3] for row in lamps]).reshape((-1, 3)),
            intensities,
            np.asarray(triangles).reshape((-1, 3, 3)),
        )
    except Refused as error:
        raise Refusal("FEATURE_SOLVER", error.code) from None
    lux = float(result.value.sum())
    return {"illuminance": observed(lux, "direct-point-lights-with-binary-shadow", error_band(lux, model["errorLx"]))}


def acoustics(raw: object, source: Source, *, audio_profile: str | None) -> dict[str, Reading]:
    data = fields(raw, "kind categories input")
    kind = choice(data["kind"], ("categories", "mono-pcm", "free-field"))
    categories = {choice(row, ("human-activity", "natural", "mechanical", "media", "other")) for row in items(data["categories"], 0, 5)}
    out = {"soundscapeSources": observed(tuple(sorted(categories)), "declared-source-categories")}
    if kind == "categories":
        need(data["input"] is None, "FEATURE_SHAPE", "categories alone carry no waveform")
        return out
    calibrated = audio_profile is not None and source.calibration_sha256 is not None
    unavailable: Unknown = "missing-channel" if audio_profile is None else "uncalibrated"
    if kind == "free-field":
        need(source.basis == "simulated", "FEATURE_BASIS", "free-field sound is a simulation")
        params = fields(data["input"], "referenceDbSpl referenceDistanceM distanceM speedMps sampleRateHz levelErrorDb arrivalErrorS")
        reference = scalar(params["referenceDistanceM"], 0.001, 1e6)
        distance = scalar(params["distanceM"], reference, 1e6)
        speed = scalar(params["speedMps"], 250, 400)
        sample_rate = integer(params["sampleRateHz"], 8_000)
        need(sample_rate <= 192_000, "FEATURE_RANGE", "unsupported sample rate")
        db_ref = scalar(params["referenceDbSpl"], 0, 180)
        if not calibrated:
            return {**out, **dict.fromkeys(("soundLevel", "soundArrival", "soundArrivalSample"), unknown(unavailable))}
        level = float(sound.level(db_ref, reference, distance).value)
        arrival_sample, residual = sound.arrival(distance, speed, sample_rate)
        arrival = distance / speed
        quantization = abs(float(residual)) / sample_rate
        timing_error = params["arrivalErrorS"]
        bound = None if timing_error is None else scalar(timing_error, 0) + quantization
        return {
            **out,
            "soundLevel": observed(level, "free-field-20log-distance-loss", error_band(level, params["levelErrorDb"], nonnegative=False)),
            "soundArrival": observed(arrival, "free-field-propagation-time", error_band(arrival, bound)),
            "soundArrivalSample": observed(arrival_sample, "nearest-sample-free-field-half-up"),
        }
    need(source.basis != "authored", "FEATURE_BASIS", "authored sound levels are not acoustic observations")
    params = fields(data["input"], "samples sampleRateHz pascalPerFullScale levelErrorDb")
    rate = integer(params["sampleRateHz"], 8_000)
    need(rate <= 192_000, "FEATURE_RANGE", "unsupported sample rate")
    values = np.asarray([scalar(v, -1, 1) for v in items(params["samples"], 1, MAX_SAMPLES)])
    names = ("soundLevel", "soundPeak", "soundPeakFrequency", "soundWindowDuration")
    factor = params["pascalPerFullScale"]
    if not calibrated or factor is None:
        return {**out, **dict.fromkeys(names, unknown(unavailable))}
    factor = scalar(factor, 1e-9, 1_000)
    max_sample = float(np.abs(values).max())
    out["soundWindowDuration"] = observed(len(values) / rate, "pcm-count-over-calibrated-sample-rate")
    if max_sample:
        _, rms = signal.level(values / max_sample)
        if rms is None:
            raise Refusal("FEATURE_RANGE", "normalized waveform has no signal")
        peak_spl = 20 * (math.log10(max_sample) + math.log10(factor / 2e-5))
        out["soundLevel"] = observed(
            peak_spl + rms, "unweighted-window-rms-re-20-micropascals", error_band(peak_spl + rms, params["levelErrorDb"], nonnegative=False)
        )
        out["soundPeak"] = observed(
            peak_spl, "unweighted-window-peak-re-20-micropascals", error_band(peak_spl, params["levelErrorDb"], nonnegative=False)
        )
    else:
        out["soundLevel"] = out["soundPeak"] = unknown("insufficient-samples")
    if len(values) >= 8 and max_sample and np.ptp(values) > 0:
        bin_hz = rate / len(values)
        normalized = values / max_sample
        strongest = 1 + int(np.argmax(np.abs(np.fft.rfft(normalized - normalized.mean()))[1:]))
        frequency = strongest * bin_hz
        out["soundPeakFrequency"] = observed(frequency, "dominant-non-dc-dft-bin")
    else:
        out["soundPeakFrequency"] = unknown("insufficient-samples")
    return out


def _mark(raw: object, low: Fraction, high: Fraction, *, whole: bool, endpoint: bool = False) -> Fraction:
    mark = number(raw)
    need(not whole or mark.denominator == 1, "FEATURE_SCOPE", "a sample or tick must be whole")
    need(low <= mark and (mark < high or (endpoint and mark == high)), "FEATURE_SCOPE", "mark is outside the exposure interval")
    return mark


def timing(
    raw: object,
    *,
    start: Fraction,
    end: Fraction,
    per_second: Fraction,
    whole: bool,
    audio_profile: str | None,
) -> dict[str, Reading]:
    data = fields(raw, "cueMarks avPairs")
    out: dict[str, Reading] = {}
    if data["cueMarks"] is not None:
        stamps = set()
        for event in items(data["cueMarks"], 0, MAX_MARKS):
            occurrence, at = items(event, 2, 2)
            item = token(occurrence)
            need(item not in stamps, "FEATURE_SHAPE", "a cue occurrence was counted twice")
            stamps.add(item)
            _mark(at, start, end, whole=whole)
        out["cueDensity"] = observed(float(len(stamps) * per_second / (end - start)), "cue-occurrences-per-exposure-second")
    if data["avPairs"] is not None:
        pairs = [tuple(_mark(t, start, end, whole=whole) for t in items(pair, 2, 2)) for pair in items(data["avPairs"], 0, MAX_MARKS)]
        if audio_profile is None:
            out["avOffset"] = unknown("missing-channel")
        elif pairs:
            worst = max(abs(a - v) for v, a in pairs)
            out["avOffset"] = observed(float(worst / per_second), "max-absolute-audio-visual-marker-offset")
        else:
            out["avOffset"] = unknown("insufficient-samples")
    return out


def motion(raw: object, *, start: Fraction, end: Fraction, per_second: Fraction, whole: bool) -> Reading:
    data = fields(raw, "samples errorPx")
    marks = []
    for sample in items(data["samples"], 2, MAX_MARKS):
        mark, coordinates = items(sample, 2, 2)
        marks.append((_mark(mark, start, end, whole=whole, endpoint=True), vector(coordinates, 2, 0, 16384)))
    need(all(a[0] < b[0] for a, b in pairwise(marks)), "FEATURE_SHAPE", "motion marks must strictly increase")
    duration = float((marks[-1][0] - marks[0][0]) / per_second)
    travelled = math.fsum(math.dist(a[1], b[1]) for a, b in pairwise(marks))
    error = data["errorPx"]
    bound = None if error is None else 2 * scalar(error, 0, 16384) * (len(marks) - 1) / duration
    speed = travelled / duration
    return observed(speed, "registered-target-path-pixels-per-second", error_band(speed, bound))


def sent_cues(show: Show, start: Fraction, end: Fraction, *, clock: Clock) -> list[Json]:
    """The actual emitted replay ledger, on its wall clock. Chased cues never enter this ledger."""
    rows: list[Json] = []
    need(start >= 0 and start < end <= show.wall, "FEATURE_SCOPE", "wall-clock interval has not been replayed")
    need(
        clock.unit == "tick" and clock.per_second == TICKS and start.denominator == end.denominator == 1,
        "FEATURE_SCOPE",
        "sent cues use the replay wall-clock tick rate",
    )
    for event in show.sent:
        if start <= event.wall < end:
            need(len(rows) < MAX_MARKS, "FEATURE_LIMIT", "too many cue occurrences in the exposure")
            rows.append([f"fire-{len(rows)}", str(event.wall)])
    return rows
