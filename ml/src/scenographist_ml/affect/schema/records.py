"""The versioned affect records. Call the authorized reader for external bytes."""

import re
from collections.abc import Callable, Mapping
from dataclasses import dataclass
from fractions import Fraction
from typing import Any, ClassVar

from ...canonical import Json, digest_of, parse_json
from ...dimensions.schema.model import Source
from ...dimensions.schema.number import number
from ...errors import Refusal, need
from .exposure import ExposureBinding, ExposureContext, _exposure
from .wire import HEX, LOCALE, MAX_BYTES, choice, fields, fraction_text, integer, items, text, token

SCHEMA = "scenographist-model.affect/v1"
EVIDENCE_SCHEMA = "scenographist-model.affect-evidence-ref/v1"
RATINGS = (
    "valence",
    "arousal",
    "perceived-agency",
    "aesthetic-emotions",
    "awe",
    "curiosity",
    "being-moved",
    "joy",
    "calm",
    "tension",
    "boredom",
    "confusion",
    "comfort",
    "atmosphere",
    "immersion",
    "presence",
    "belonging",
    "soundscape",
    "intent-fit",
    "overall-rating",
)
PHYSICAL_UNITS = {"illuminance": "lx", "sound-level": "dB", "temperature": "degC", "reverberation": "s"}
TERMS = frozenset(
    {"awe", "curiosity", "being-moved", "joy", "calm", "tension", "boredom", "confusion", "wonder", "playfulness", "contemplation", "mixed", "none"}
)
CUSTOM = re.compile(r"custom:[a-z][a-z0-9]*(?:-[a-z0-9]+)*")
POINTER = re.compile(r"(?:/(?:[^~/]|~[01])*)*")
REASONS = {
    "present": (),
    "unknown": ("unmeasured", "unresolved"),
    "withheld": ("access-restricted", "withdrawn"),
    "not-applicable": ("outside-scope",),
    "contradictory": ("conflicting-evidence",),
    "missing": ("not-collected", "opt-out", "unavailable"),
}
REQUIRED_EVIDENCE = {
    "affect-target": "author-intent",
    "affect-observation": "physical-measurement",
    "affect-hypothesis": "hypothesis-basis",
    "experience-rating": "visitor-report",
    "aggregate-estimate": "aggregate-qualification",
}
EVIDENCE_KINDS = (*REQUIRED_EVIDENCE.values(), "research", "translation")


@dataclass(frozen=True, slots=True)
class EvidenceRef:
    id: str
    kind: str
    project_id: str
    exposure_sha256: str
    source: Source

    def to_json(self) -> dict[str, Json]:
        source = self.source
        return {"schema": EVIDENCE_SCHEMA, "id": self.id, "kind": self.kind, "projectId": self.project_id, "exposureSha256": self.exposure_sha256,
                "source": {"record": source.record, "id": source.id, "digest": source.digest, "pointer": source.pointer}}  # fmt: skip

    def digest(self) -> str:
        return digest_of(self.to_json())


@dataclass(frozen=True, slots=True)
class Locale:
    original: str
    display: str
    translation_evidence_id: str | None

    def to_json(self) -> dict[str, Json]:
        return {"original": self.original, "display": self.display, "translationEvidenceId": self.translation_evidence_id}


@dataclass(frozen=True, slots=True)
class Scale:
    kind: str
    unit: str
    lower: Fraction
    upper: Fraction
    step: Fraction | None
    polarity: str

    def to_json(self) -> dict[str, Json]:
        return {"kind": self.kind, "unit": self.unit, "lower": str(self.lower), "upper": str(self.upper),
                "step": fraction_text(self.step), "polarity": self.polarity}  # fmt: skip


type Value = Fraction | tuple[str, ...]


def _wire_value(value: Value | None) -> Json:
    return str(value) if isinstance(value, Fraction) else value


@dataclass(frozen=True, slots=True)
class Alternative:
    value: Value
    evidence_id: str

    def to_json(self) -> dict[str, Json]:
        return {"value": _wire_value(self.value), "evidenceId": self.evidence_id}


@dataclass(frozen=True, slots=True)
class Reading:
    construct: str
    state: str
    scale: Scale | None
    value: Value | None
    reason: str | None
    alternatives: tuple[Alternative, ...]

    def to_json(self) -> dict[str, Json]:
        return {"construct": self.construct, "state": self.state, "scale": self.scale.to_json() if self.scale is not None else None,
                "value": _wire_value(self.value), "reason": self.reason,
                "alternatives": [value.to_json() for value in self.alternatives]}  # fmt: skip


@dataclass(frozen=True, slots=True)
class Interval:
    construct: str
    lower: Fraction
    upper: Fraction
    confidence: Fraction

    def to_json(self) -> dict[str, Json]:
        return {"construct": self.construct, "lower": str(self.lower), "upper": str(self.upper), "confidence": str(self.confidence)}


@dataclass(frozen=True, slots=True)
class _Record:
    id: str
    exposure: ExposureContext
    locale: Locale
    readings: tuple[Reading, ...]
    evidence: tuple[EvidenceRef, ...]
    kind: ClassVar[str]
    state: ClassVar[str]

    def _content(self) -> dict[str, Json]:
        return {"schema": SCHEMA, "kind": self.kind, "state": self.state, "id": self.id, "exposure": self.exposure.to_json(),
                "locale": self.locale.to_json(), "readings": [reading.to_json() for reading in self.readings]}  # fmt: skip

    def to_json(self) -> dict[str, Json]:
        return {**self._content(), "evidence": [ref.to_json() for ref in self.evidence]}

    def digest(self) -> str:
        return digest_of(self.to_json())

    def content_digest(self) -> str:
        """The exact claim an external consent, measurement or qualification decision can bind."""
        return digest_of(self._content())


@dataclass(frozen=True, slots=True)
class AffectTarget(_Record):
    kind: ClassVar[str] = "affect-target"
    state: ClassVar[str] = "authored"


@dataclass(frozen=True, slots=True)
class AffectObservation(_Record):
    kind: ClassVar[str] = "affect-observation"
    state: ClassVar[str] = "measured-physical"


@dataclass(frozen=True, slots=True)
class AffectHypothesis(_Record):
    kind: ClassVar[str] = "affect-hypothesis"
    state: ClassVar[str] = "hypothesis"
    rationale: str

    def _content(self) -> dict[str, Json]:
        return {**_Record._content(self), "rationale": self.rationale}


@dataclass(frozen=True, slots=True)
class ExperienceRating(_Record):
    kind: ClassVar[str] = "experience-rating"
    state: ClassVar[str] = "self-reported"


@dataclass(frozen=True, slots=True)
class AggregateEstimate(_Record):
    kind: ClassVar[str] = "aggregate-estimate"
    state: ClassVar[str] = "aggregate-estimated"
    cohort_id: str
    sample_size: int
    intervals: tuple[Interval, ...]

    def _content(self) -> dict[str, Json]:
        return {
            **_Record._content(self),
            "cohortId": self.cohort_id,
            "sampleSize": self.sample_size,
            "intervals": [i.to_json() for i in self.intervals],
        }


type AffectRecord = AffectTarget | AffectObservation | AffectHypothesis | ExperienceRating | AggregateEstimate
type AuthorizeEvidence = Callable[[EvidenceRef, str, str], bool]


def _check_context(ctx: ExposureContext, expected: ExposureContext) -> None:
    need((ctx.project_id, ctx.scene_id) == (expected.project_id, expected.scene_id), "AFFECT_SCOPE", "another project or scene")
    need(
        (ctx.revision, ctx.take_id, ctx.take_sha256, ctx.graph_sha256)
        == (expected.revision, expected.take_id, expected.take_sha256, expected.graph_sha256),
        "AFFECT_REVISION",
        "another revision, take or graph",
    )
    need(ctx.policy_sha256 == expected.policy_sha256, "AFFECT_POLICY", "another evidence policy")
    need(ctx == expected, "AFFECT_EXPOSURE", "the exposure differs from the authorized presentation")


def _evidence(value: object, context: ExposureContext) -> EvidenceRef:
    data = fields(value, "schema id kind projectId exposureSha256 source")
    need(data["schema"] == EVIDENCE_SCHEMA, "AFFECT_VERSION", "unsupported evidence reference version")
    need(data["projectId"] == context.project_id, "AFFECT_SCOPE", "an evidence reference names another project")
    need(data["exposureSha256"] == context.digest(), "AFFECT_EXPOSURE", "evidence was selected for another exposure")
    source = fields(data["source"], "record id digest pointer")
    pointer = "" if source["pointer"] == "" else text(source["pointer"])
    need(POINTER.fullmatch(pointer) is not None, "AFFECT_EVIDENCE", "invalid source pointer")
    return EvidenceRef(
        token(data["id"]),
        choice(data["kind"], EVIDENCE_KINDS),
        context.project_id,
        data["exposureSha256"],
        Source(token(source["record"]), token(source["id"]), token(source["digest"], HEX), pointer),
    )


def read_evidence_ref(
    raw: bytes | str,
    *,
    binding: ExposureBinding,
    record_kind: str,
    content_sha256: str,
    authorize_evidence: AuthorizeEvidence,
) -> EvidenceRef:
    ref = _evidence(parse_json(raw, MAX_BYTES), binding.context)
    need(
        authorize_evidence(ref, choice(record_kind, tuple(REQUIRED_EVIDENCE)), token(content_sha256, HEX)) is True,
        "AFFECT_EVIDENCE",
        "source or use is unavailable",
    )
    return ref


def _locale(value: object, evidence: Mapping[str, EvidenceRef]) -> Locale:
    data = fields(value, "original display translationEvidenceId")
    original, display = (token(data[key], LOCALE) for key in ("original", "display"))
    translated = original.casefold() != display.casefold()
    if translated:
        ref = evidence.get(token(data["translationEvidenceId"]))
        need(ref is not None and ref.kind == "translation", "AFFECT_EVIDENCE", "a changed locale needs translation provenance")
    else:
        need(data["translationEvidenceId"] is None, "AFFECT_SHAPE", "identical locales need no translation")
    return Locale(original, display, data["translationEvidenceId"])


def _scale(value: object, construct: str) -> Scale | None:
    if construct == "aesthetic-emotions":
        need(value is None, "AFFECT_SCALE", "aesthetic terms have no numeric scale")
        return None
    data = fields(value, "kind unit lower upper step polarity")
    kind = choice(data["kind"], ("continuous", "ordinal"))
    unit = token(data["unit"])
    low, high = number(data["lower"]), number(data["upper"])
    step = None if data["step"] is None else number(data["step"])
    polarity = choice(data["polarity"], ("higher-more", "higher-less"))
    need(unit == PHYSICAL_UNITS.get(construct, "one") and low < high, "AFFECT_SCALE", "bounds or unit do not fit the construct")
    need(
        step is None if kind == "continuous" else step is not None and 0 < step <= high - low and ((high - low) / step).denominator == 1,
        "AFFECT_SCALE",
        "step does not fit the declared scale",
    )
    need(
        construct not in PHYSICAL_UNITS or (kind, polarity) == ("continuous", "higher-more"),
        "AFFECT_SCALE",
        "physical observations have physical units",
    )
    return Scale(kind, unit, low, high, step, polarity)


def _value(value: object, scale: Scale | None, *, aggregate: bool) -> Value:
    if scale is None:
        terms = tuple(token(term) for term in items(value, 1, 16))
        need(len(set(terms)) == len(terms) and all(t in TERMS or CUSTOM.fullmatch(t) for t in terms), "AFFECT_VALUE", "unrecognized or repeated term")
        need(len(terms) == 1 or not {"none", "mixed"}.intersection(terms), "AFFECT_VALUE", "none and unspecified mixed responses stand alone")
        return terms
    point = number(value)
    need(scale.lower <= point <= scale.upper, "AFFECT_VALUE", "outside of declared scale")
    if scale.step is not None and not aggregate:
        need(((point - scale.lower) / scale.step).denominator == 1, "AFFECT_VALUE", "not an original scale point")
    return point


def _reading(value: object, evidence: Mapping[str, EvidenceRef], kind: str) -> Reading:
    data = fields(value, "construct state scale value reason alternatives")
    construct = choice(data["construct"], tuple(PHYSICAL_UNITS) if kind == AffectObservation.kind else RATINGS)
    scale = _scale(data["scale"], construct)
    need(kind != AggregateEstimate.kind or scale is not None, "AFFECT_AGGREGATE", "aggregate estimates need a numeric construct")
    state = choice(data["state"], tuple(REASONS))
    reason = None
    point: Value | None = None
    alternatives = []
    choices = items(data["alternatives"], 0, 8)
    if state == "present":
        need(data["reason"] is None and not choices, "AFFECT_VALUE", "present values have no absence reason or alternatives")
        point = _value(data["value"], scale, aggregate=kind == AggregateEstimate.kind)
    else:
        need(data["value"] is None, "AFFECT_VALUE", "an unavailable value must be null")
        reason = choice(data["reason"], REASONS[state])
        need(state == "contradictory" or not choices, "AFFECT_VALUE", "only a contradiction exposes alternatives")
        if state == "contradictory":
            for choice_raw in choices:
                alternative = fields(choice_raw, "value evidenceId")
                key = token(alternative["evidenceId"])
                need(key in evidence and evidence[key].kind == REQUIRED_EVIDENCE[kind], "AFFECT_EVIDENCE", "a conflicting reading has no source")
                alternatives.append(Alternative(_value(alternative["value"], scale, aggregate=kind == AggregateEstimate.kind), key))
            distinct_values = {frozenset(a.value) if isinstance(a.value, tuple) else a.value for a in alternatives}
            distinct_sources = {evidence[a.evidence_id].source for a in alternatives}
            need(
                len(distinct_values) >= 2 and len(distinct_sources) == len(alternatives),
                "AFFECT_VALUE",
                "contradictions require distinct readings and sources",
            )
    return Reading(construct, state, scale, point, reason, tuple(alternatives))


def _intervals(value: object, readings: tuple[Reading, ...]) -> tuple[Interval, ...]:
    present = {r.construct: r for r in readings if r.state == "present"}
    intervals = []
    for item in items(value, 0, len(readings)):
        data = fields(item, "construct lower upper confidence")
        construct = token(data["construct"])
        reading = present.get(construct)
        low, high, confidence = (number(data[key]) for key in ("lower", "upper", "confidence"))
        if reading is None or reading.scale is None or not isinstance(reading.value, Fraction):
            raise Refusal("AFFECT_AGGREGATE", "an interval needs a present numeric estimate")
        need(
            reading.scale.lower <= low <= reading.value <= high <= reading.scale.upper and 0 < confidence < 1,
            "AFFECT_AGGREGATE",
            "invalid uncertainty interval",
        )
        intervals.append(Interval(construct, low, high, confidence))
    need(
        {i.construct for i in intervals} == present.keys() and len(intervals) == len(present),
        "AFFECT_AGGREGATE",
        "each present estimate needs one interval",
    )
    return tuple(intervals)


def read_record(raw: bytes | str, *, binding: ExposureBinding, authorize_evidence: AuthorizeEvidence) -> AffectRecord:
    """Authorize exact source references and exact measurement content before returning a record.

    `authorize_evidence` belongs to the caller's current policy. For visitor reports it must verify
    opt-in, origin and permitted use for this content digest. For aggregates it must verify the
    current qualification for this cohort, exposure and content digest. Self-asserted JSON does neither.
    """
    value: Any = parse_json(raw, MAX_BYTES)
    kind = choice(value.get("kind") if isinstance(value, dict) else None, tuple(REQUIRED_EVIDENCE))
    extras = {AffectHypothesis.kind: " rationale", AggregateEstimate.kind: " cohortId sampleSize intervals"}.get(kind, "")
    body = fields(value, "schema kind state id exposure locale readings evidence" + extras)
    need(body["schema"] == SCHEMA, "AFFECT_VERSION", "unsupported affect record version")
    context = _exposure(body["exposure"])
    _check_context(context, binding.context)
    refs = tuple(_evidence(item, context) for item in items(body["evidence"], 1, 16))
    evidence = {ref.id: ref for ref in refs}
    need(
        len(evidence) == len(refs) and any(ref.kind == REQUIRED_EVIDENCE[kind] for ref in refs),
        "AFFECT_EVIDENCE",
        "missing or duplicate evidence roles",
    )
    readings = tuple(_reading(item, evidence, kind) for item in items(body["readings"], 1, 24))
    need(len({r.construct for r in readings}) == len(readings), "AFFECT_VALUE", "a construct appears twice")
    args = (token(body["id"]), context, _locale(body["locale"], evidence), readings, refs)
    record: AffectRecord
    match kind:
        case "affect-target":
            record = AffectTarget(*args)
        case "affect-observation":
            record = AffectObservation(*args)
        case "affect-hypothesis":
            record = AffectHypothesis(*args, text(body["rationale"]))
        case "experience-rating":
            record = ExperienceRating(*args)
        case _:
            record = AggregateEstimate(*args, token(body["cohortId"]), integer(body["sampleSize"], 2), _intervals(body["intervals"], readings))
    need(record.state == body["state"], "AFFECT_STATE", "the state cannot be substituted for another record kind")
    content_sha = record.content_digest()
    need(all(authorize_evidence(ref, kind, content_sha) is True for ref in refs), "AFFECT_EVIDENCE", "source or use is unavailable")
    return record
