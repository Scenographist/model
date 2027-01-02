"""Minimal projections from current, digest-bound sibling provider reports."""

from collections.abc import Callable, Mapping
from dataclasses import dataclass, field
from fractions import Fraction
from math import isfinite
from typing import Any, Protocol

from ...canonical import Json, canonical, digest_of, parse_json
from ...dimensions.schema.number import number
from ...errors import Refusal, need
from ..schema import ExposureContext, read_exposure
from ..schema.records import RATINGS, TERMS
from ..schema.wire import HEX, choice, fields, integer, items, text, token
from .contract import Live, Request

FEATURES = "scenographist-model.affect-features/v1"
CONCEPTS = "scenographist-model.affect-concepts/v1"
RATINGS_SCHEMA = "scenographist-model.affect-study-ratings/v1"
HYPOTHESIS = "scenographist-model.affect-design-hypothesis/v1"
DIRECTIONS = ("positive", "negative", "no-effect-detected", "inconclusive")
EVIDENCE_CLASSES = ("causal", "correlational", "expert-opinion", "untested-hypothesis")
# Match the published AFF05 quantities and keep independent units visible to the client.
UNITS = {
    "enclosureVolume": "m3", "enclosureWidth": "m", "enclosureHeight": "m", "clearSightlineDepth": "m",
    "sightlineVisibility": "one", "materialRoughness": "one", "materialReflectanceContrast": "one",
    "relativeImageContrast": "one", "illuminance": "lx", "luminance": "cd/m2", "authoredDimmerSetting": "one",
    "soundLevel": "dB SPL re 20 uPa", "soundWindowDuration": "s", "cueDensity": "count/s", "avOffset": "s",
    "routeDistance": "m", "plannedPace": "m/s", "interactionOpportunities": "count", "visualMotion": "px/s",
}  # fmt: skip
APPROACHES = (
    "open-sightline",
    "lower-contrast",
    "raise-contrast",
    "quiet-layer",
    "staged-reveal",
    "visitor-choice",
    "slow-dwell",
    "threshold",
    "texture",
    "small-discovery",
    "non-headset",
)
CHANNELS = ("architecture", "geometry", "material", "light", "color", "sound", "narrative", "movement", "interaction")
INTENTIONS = ("calm", "wonder", "awe", "playfulness", "tension", "curiosity")


class FeatureReport(Protocol):
    def to_json(self) -> dict[str, Json]: ...
    def digest(self) -> str: ...


class RatingsReport(Protocol):
    def json(self) -> dict[str, Json]: ...


@dataclass(frozen=True, slots=True)
class Sources:
    features: Callable[[ExposureContext], FeatureReport | None] = field(default=lambda _: None, repr=False)
    concepts: Callable[[ExposureContext], dict[str, Json] | None] = field(default=lambda _: None, repr=False)
    ratings: Callable[[ExposureContext], RatingsReport | None] = field(default=lambda _: None, repr=False)
    hypotheses: Callable[[ExposureContext], tuple[dict[str, Json], ...]] = field(default=lambda _: (), repr=False)


def checked(value: Mapping[str, Json], schema: str, *, external: str | None = None) -> str:
    sha = token(external if external is not None else value.get("sha256"), HEX)
    body = dict(value) if external is not None else {key: member for key, member in value.items() if key != "sha256"}
    need(
        value.get("schema") == schema and digest_of(body) == sha and len(canonical(value).encode()) <= 512 * 1024,
        "HANDOFF_EVIDENCE",
        "source schema, size or content digest differs",
    )
    return sha


def _quantity(value: object) -> float:
    return float(_number(value))


def _number(value: object) -> int | float:
    if type(value) not in (int, float) or not isinstance(value, int | float) or not -1e9 <= value <= 1e9 or not isfinite(value):
        raise Refusal("HANDOFF_EVIDENCE", "feature value out of bounds")
    return value


def feature_rows(raw: dict[str, Json], context: ExposureContext, live: Live) -> list[Json]:
    v = fields(parse_json(canonical(raw), 512 * 1024), "schema exposure features")
    need(read_exposure(canonical(v["exposure"])) == context, "HANDOFF_EXPOSURE", "feature report is for another exact exposure")
    released: list[Json] = []
    seen: set[str] = set()
    for data in items(v["features"], 0, 64):
        item = fields(data, "name unit status value method interval reason source")
        name = token(item["name"])
        if name not in UNITS:
            continue
        need(name not in seen and item["unit"] == UNITS[name], "HANDOFF_EVIDENCE", "unexpected or repeated feature quantity")
        seen.add(name)
        state = choice(item["status"], ("known", "unknown"))
        output: dict[str, Json] = {"name": name, "unit": UNITS[name], "status": state}
        if state == "known":
            proof = fields(item["source"], "artifactSha256 fragmentSha256 dependencies basis fidelity frame calibrationSha256 synthetic occupancy")
            need(proof["synthetic"] is live.synthetic and item["reason"] is None, "HANDOFF_EVIDENCE", "feature provenance or evidence class differs")
            value = _number(item["value"])
            band = None
            if item["interval"] is not None:
                low, high = map(_quantity, items(item["interval"], 2, 2))
                need(low <= value <= high, "HANDOFF_EVIDENCE", "feature interval excludes the value")
                band = [low, high]
            output.update(
                value=value,
                interval=band,
                basis=choice(proof["basis"], ("authored", "simulated", "physically-measured")),
                frameId=None if proof["frame"] is None else token(proof["frame"]),
                method=token(item["method"]),
                calibrationSha256=None if proof["calibrationSha256"] is None else token(proof["calibrationSha256"], HEX),
                evidenceSha256=token(proof["fragmentSha256"], HEX),
            )
        else:
            need(item["value"] is None and item["interval"] is None, "HANDOFF_EVIDENCE", "an unknown feature has a measurement")
        released.append(output)
    return released


def _citation(raw: object) -> dict[str, Json]:
    v = fields(raw, "item reference revision location evidenceClass reportedDirection")
    return {
        "item": token(v["item"]), "reference": text(v["reference"], 512), "revision": text(v["revision"], 160),
        "location": text(v["location"], 256), "evidenceClass": choice(v["evidenceClass"], EVIDENCE_CLASSES),
        "reportedDirection": None if v["reportedDirection"] is None else choice(v["reportedDirection"], DIRECTIONS),
    }  # fmt: skip


def hypothesis(raw: dict[str, Json], context: ExposureContext, live: Live) -> dict[str, Json]:
    v = fields(raw, "schema exposureSha256 synthetic id intention channel applicability status citations sha256")
    need(
        v["exposureSha256"] == context.digest() and v["synthetic"] is live.synthetic,
        "HANDOFF_EXPOSURE",
        "hypothesis evidence is for a different exposure",
    )
    status = choice(v["status"], ("qualified-reference", "conflicting-evidence", "untested-hypothesis"))
    citations = [_citation(row) for row in items(v["citations"], 0, 4)]
    need(status != "qualified-reference" or bool(citations), "HANDOFF_EVIDENCE", "research-supported design requires a citation")
    return {
        "hypothesisId": token(v["id"]), "intention": choice(v["intention"], INTENTIONS), "channel": choice(v["channel"], CHANNELS),
        "applicability": choice(v["applicability"], ("matched-population-and-exposure", "limited-transfer", "unknown")),
        "status": status, "citations": citations, "sourceSha256": token(v["sha256"], HEX), "visitorOutcome": "unmeasured",
    }  # fmt: skip


def concept_rows(raw: dict[str, Json], context: ExposureContext, live: Live) -> list[Json]:
    v = fields(
        parse_json(canonical(raw), 512 * 1024),
        "schema status reason proposalOnly briefSha256 fixture questions unchanged alternatives routing excluded sha256",
    )
    need(v["proposalOnly"] is True and v["fixture"] is live.synthetic, "HANDOFF_EVIDENCE", "expected a proposal-only report of this evidence class")
    if v["status"] != "preview":
        return []
    unchanged = v["unchanged"]
    need(isinstance(unchanged, dict) and unchanged.get("exposureSha256") == context.digest(),
         "HANDOFF_EXPOSURE", "concept comparator is not the selected exposure")  # fmt: skip
    output: list[Json] = []
    for idea in items(v["alternatives"], 2, 4):
        row = fields(
            idea,
            "id channel approach authoredIntentions designAlignment preview research environmentalDeltas "
            "uncertainty alternativeInterpretation accessOptions engineering",
        )
        preview = fields(row["preview"], "kind targetRefs beforeSha256 afterSha256 forward inverse application exposureSha256")
        need(
            preview["application"] == "review-preview" and isinstance(preview["forward"], dict) and isinstance(preview["inverse"], dict),
            "HANDOFF_EVIDENCE",
            "proposal has no reversible preview",
        )
        output.append(
            {"conceptId": token(row["id"]), "channel": choice(row["channel"], CHANNELS), "approach": choice(row["approach"], APPROACHES),
             "intentions": [choice(x, INTENTIONS) for x in items(row["authoredIntentions"], 1, 6)],
             "kind": choice(preview["kind"], ("planner-edit", "presentation-preview", "journey-edit")),
             "targetRefs": [text(ref, 480) for ref in items(preview["targetRefs"], 1, 2)],
             "previewSha256": digest_of(row["preview"]), "sourceSha256": v["sha256"],
             "candidateExposureSha256": token(preview["exposureSha256"], HEX), "visitorOutcome": "unmeasured",
             "beforeSha256": token(preview["beforeSha256"], HEX), "afterSha256": token(preview["afterSha256"], HEX),
             "reversible": True}
        )  # fmt: skip
    return output


def _ordinal(scale: Any, entries: Any, minimum: int, n: int) -> list[Json]:
    s = fields(scale, "kind unit lower upper step polarity")
    need(s["kind"] == "ordinal", "HANDOFF_RATINGS", "only ordinal distributions are supported")
    lower, upper, step = (number(s[k]) for k in ("lower", "upper", "step"))
    need(step > 0 and lower < upper and (upper - lower) / step <= 63, "HANDOFF_RATINGS", "unexpected distribution scale")
    used: set[Fraction] = set()
    value_count = 0
    output: list[Json] = []
    for element in items(entries, 1, 64):
        row = fields(element, "value participants")
        value, count = number(row["value"]), integer(row["participants"])
        need(value not in used and lower <= value <= upper and ((value - lower) / step).denominator == 1 and (count == 0 or count >= minimum),
             "HANDOFF_RATINGS", "suppressed bin or out-of-scale rating")  # fmt: skip
        used.add(value)
        value_count += count
        output.append({"value": str(value), "participants": count})
    need(value_count == n, "HANDOFF_RATINGS", "distribution is not the stated cohort size")
    return output


def rating_rows(raw: dict[str, Json], context: ExposureContext, live: Live, request: Request) -> list[Json]:
    v = fields(raw, "schema protocolSha256 instrument synthetic humanCount primaryConstruct minCohort withdrawn cells paired sha256")
    need(
        v["synthetic"] is live.synthetic and v["instrument"] == context.instrument.to_json(), "HANDOFF_RATINGS", "rating class or instrument differs"
    )
    need(v["humanCount"] == 0 if live.synthetic else integer(v["humanCount"], 1) > 0, "HANDOFF_RATINGS", "unexpected human evidence class")
    minimum = max(5, integer(v["minCohort"], 1))
    output: list[Json] = []
    seen: set[str] = set()
    for item in items(v["cells"], 0, 2048):
        cell = fields(
            item,
            "exposure occasion locale construct scale status independentParticipants missingness "
            "distribution median iqr uncertainty uncertaintyStatus",
        )
        if cell["exposure"] != context.to_json() or (cell["locale"], cell["occasion"]) != (request.locale, request.occasion):
            continue
        construct = choice(cell["construct"], RATINGS)
        need(construct not in seen, "HANDOFF_RATINGS", "doubled rating cohort")
        seen.add(construct)
        if cell["status"] != "available" or cell["distribution"] is None:
            output.append({"construct": construct, "status": "suppressed"})
            continue
        n = integer(cell["independentParticipants"], minimum)
        if cell["scale"] is None:
            used_terms: set[str] = set()
            dist: list[Json] = []
            for bin_ in items(cell["distribution"], 1, len(TERMS)):
                label = fields(bin_, "value participants")
                term, count = token(label["value"]), integer(label["participants"])
                need(term in TERMS and term not in used_terms and (count == 0 or minimum <= count <= n),
                     "HANDOFF_RATINGS", "invalid or suppressed categorical bin")  # fmt: skip
                used_terms.add(term)
                dist.append({"value": term, "participants": count})
            uncertainty = None
        else:
            dist = _ordinal(cell["scale"], cell["distribution"], minimum, n)
            uncertainty = _interval(cell["scale"], cell["uncertainty"], cell["uncertaintyStatus"])
        output.append(
            {"construct": construct, "status": "reported", "sourceSha256": token(v["sha256"], HEX), "cohortSize": n,
             "distribution": dist, "scale": cell["scale"], "interval": uncertainty, "modality": context.modality}
        )  # fmt: skip
    return output


def _interval(scale: Any, raw: Any, state: Any) -> dict[str, Json] | None:
    if raw is None:
        return None
    v = fields(raw, "method coverage low high rounds")
    low, high, confidence = (number(v[key]) for key in ("low", "high", "coverage"))
    need(state == "estimated" and number(scale["lower"]) <= low <= high <= number(scale["upper"]) and 0 < confidence < 1,
         "HANDOFF_RATINGS", "uncertainty interval lies outside the instrument")  # fmt: skip
    return {"lower": str(low), "upper": str(high), "confidence": str(confidence), "method": token(v["method"])}
