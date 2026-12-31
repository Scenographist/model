"""Strict metadata for a research claim. It cannot grant access to itself."""

import re
from collections.abc import Mapping
from dataclasses import dataclass
from typing import Any, Final
from urllib.parse import urlsplit

from ...canonical import MAX_SAFE_INTEGER, parse_json
from ...errors import Refusal, need

SCHEMA: Final = "sceno.model.affect-research-evidence/v1"
DOMAINS: Final = frozenset(
    {
        "environmental-psychology",
        "architectural-perception",
        "neuroarchitecture",
        "aesthetic-emotions",
        "soundscape",
        "light",
        "color",
        "spatial-proportions",
        "materials",
        "immersion",
        "visitor-agency",
    }
)
TAG: Final = re.compile(r"[a-z][a-z0-9]*(?:-[a-z0-9]+)*")
HEX: Final = re.compile(r"[0-9a-f]{64}")
DOI: Final = re.compile(r"10\.[0-9]{4,9}/[a-z0-9._;()/:+-]+")
RIGHTS: Final = frozenset({"allowed", "denied", "unknown", "revoked"})
STUDY_TYPES: Final = {
    "randomized-experiment": ("primary", "causal"),
    "quasi-experiment": ("primary", "correlational"),
    "observational": ("primary", "correlational"),
    "systematic-review": ("review", "correlational"),
    "expert-opinion": ("expert", "expert-opinion"),
    "design-hypothesis": ("hypothesis", "untested-hypothesis"),
}
PRIVATE_HOSTS: Final = ("google.com", "googleusercontent.com", "sharepoint.com", "dropbox.com", "1drv.ms")
DIRECTIONS: Final = frozenset({"positive", "negative", "no-effect-detected", "inconclusive"})


def _object(value: object, fields: str) -> Mapping[str, Any]:
    if not isinstance(value, dict) or value.keys() != set(fields.split()):
        raise Refusal("EVIDENCE_SHAPE", "unexpected or missing fields")
    return value


def _text(value: object, limit: int = 1024) -> str:
    if not isinstance(value, str) or not 1 <= len(value) <= limit or value != value.strip() or not value.isprintable():
        raise Refusal("EVIDENCE_SHAPE", "text is blank, too long or contains control characters")
    return value


def _tag(value: object) -> str:
    tag = _text(value, 80)
    need(TAG.fullmatch(tag) is not None and tag not in {"unknown", "any", "unspecified"}, "EVIDENCE_SHAPE", "invalid applicability term")
    return tag


def _one_of(value: object, choices: frozenset[str]) -> str:
    value = _text(value, 80)
    need(value in choices, "EVIDENCE_SHAPE", "unrecognized entry")
    return value


def _source_reference(value: object, *, fixture: bool) -> str:
    ref = _text(value, 512)
    if ref.startswith("fixture:"):
        need(fixture and TAG.fullmatch(ref.removeprefix("fixture:")) is not None, "CITATION_REFUSED", "invalid fixture reference")
        return ref
    if ref.startswith("10."):
        ref = ref.lower()
        need(DOI.fullmatch(ref) is not None, "CITATION_REFUSED", "malformed DOI")
        return ref
    try:
        url = urlsplit(ref)
        host = url.hostname or ""
    except ValueError:
        raise Refusal("CITATION_REFUSED", "malformed source URL") from None
    if host == "doi.org" and url.scheme == "https" and url.netloc == host and not (url.query or url.fragment):
        need(url.path.startswith("/10."), "CITATION_REFUSED", "malformed DOI")
        return _source_reference(url.path[1:], fixture=fixture)
    # Only reviewed HTTPS publication links are accepted. Private resource links have no place in this record.
    need(
        url.scheme == "https"
        and url.netloc == host
        and re.fullmatch(r"(?:[a-z0-9-]+\.)+[a-z]{2,}", host) is not None
        and host.rsplit(".", 1)[-1] not in {"internal", "local", "localhost", "test", "invalid"}
        and not any(host == domain or host.endswith(f".{domain}") for domain in PRIVATE_HOSTS)
        and re.fullmatch(r"/[A-Za-z0-9._~+()/;-]+", url.path) is not None
        and ".." not in url.path.split("/")
        and not (url.query or url.fragment),
        "CITATION_REFUSED",
        "source URL must be a reviewed publication permalink",
    )
    return ref


@dataclass(frozen=True, slots=True)
class Scope:
    """Curated terms. Use the same exposure and comparator order as the reported result."""

    domain: str
    population: str
    context: str
    medium: str
    exposure: str
    comparator: str
    construct: str

    def __post_init__(self) -> None:
        _one_of(self.domain, DOMAINS)
        for term in (self.population, self.context, self.medium, self.exposure, self.comparator, self.construct):
            _tag(term)
        need(self.exposure != self.comparator, "EVIDENCE_SHAPE", "the exposure and comparator are identical")


@dataclass(frozen=True, slots=True)
class Rights:
    reading: str
    citation: str
    reproduction: str
    training: str

    @property
    def permits_retrieval(self) -> bool:
        """Permission to cite metadata requires a recorded decision for every use."""
        return (self.reading, self.citation) == ("allowed", "allowed") and {self.reproduction, self.training} <= {"allowed", "denied"}


@dataclass(frozen=True, slots=True)
class Interval:
    estimate: float
    lower: float
    upper: float
    confidence: float
    measure: str


def _location(value: object) -> str:
    location = _text(value, 256)
    need(re.fullmatch(r"[\w .,():#\u2013-]+", location) is not None, "CITATION_REFUSED", "location must be a section, page, figure or table")
    return location


@dataclass(frozen=True, slots=True)
class Study:
    design: str
    methods: str | None
    instrument: str | None
    sample_size: int | None
    sample_unit: str | None
    confounds: tuple[str, ...]


@dataclass(frozen=True, slots=True)
class Evidence:
    reference: str
    revision: str
    source_sha256: str
    source_kind: str
    methods_location: str | None
    result_location: str
    scope: Scope
    study: Study
    evidence_class: str
    direction: str | None
    interval: Interval | None
    uncertainty: str
    limitations: tuple[str, ...]
    rights: Rights


def _nullable_text(value: object) -> str | None:
    return None if value is None else _text(value)


def _notes(value: object, *, empty: bool = False) -> tuple[str, ...]:
    if not isinstance(value, list) or not (0 if empty else 1) <= len(value) <= 16:
        raise Refusal("EVIDENCE_SHAPE", "invalid list of notes")
    return tuple(_text(note) for note in value)


def _number(value: object) -> float:
    if type(value) not in (int, float) or not isinstance(value, int | float) or abs(value) > MAX_SAFE_INTEGER:
        raise Refusal("EVIDENCE_SHAPE", "invalid effect interval number")
    return float(value)


def _interval(value: object) -> Interval | None:
    if value is None:
        return None
    data = _object(value, "estimate lower upper confidence measure")
    estimate, lower, upper, confidence = (_number(data[key]) for key in ("estimate", "lower", "upper", "confidence"))
    need(lower <= estimate <= upper and lower < upper and 0 < confidence < 1, "EVIDENCE_SHAPE", "invalid effect interval")
    return Interval(estimate, lower, upper, confidence, _tag(data["measure"]))


def read_record(raw: str, *, fixture: bool) -> Evidence:
    """Decode the claim body of a currently authorized #218 projection item."""
    record = _object(parse_json(raw, 16 * 1024), "schema citation sourceKind scope study evidenceClass result limitations rights")
    need(record["schema"] == SCHEMA, "EVIDENCE_SHAPE", "unknown evidence schema")
    citation = _object(record["citation"], "reference revision sourceSha256 methodsLocation resultLocation")
    source_digest = _text(citation["sourceSha256"], 64)
    need(HEX.fullmatch(source_digest) is not None, "CITATION_REFUSED", "missing original source digest")
    revision = _text(citation["revision"], 128)
    need(re.fullmatch(r"[A-Za-z0-9][A-Za-z0-9 ._+-]*", revision) is not None, "CITATION_REFUSED", "invalid publication revision")
    scope = _object(record["scope"], "domain population context medium exposure comparator construct")
    study = _object(record["study"], "design methods instrument sampleSize sampleUnit confounds")
    result = _object(record["result"], "direction interval uncertainty")
    rights = _object(record["rights"], "reading citation reproduction training")
    source_kind = _tag(record["sourceKind"])
    need(source_kind not in {"instrument", "dataset", "standard"}, "MATERIAL_REFUSED", "only research claim metadata is served")
    design, evidence_class = _tag(study["design"]), _tag(record["evidenceClass"])
    need(STUDY_TYPES.get(design) == (source_kind, evidence_class), "UNQUALIFIED_METHODS", "the design does not support this evidence class")
    sample = study["sampleSize"]
    need(sample is None or (type(sample) is int and 0 < sample <= MAX_SAFE_INTEGER), "EVIDENCE_SHAPE", "invalid sample size")
    unit = None if study["sampleUnit"] is None else _one_of(study["sampleUnit"], frozenset({"participants", "studies", "sites"}))
    methods_location = None if citation["methodsLocation"] is None else _location(citation["methodsLocation"])
    methods, instrument = _nullable_text(study["methods"]), None if study["instrument"] is None else _tag(study["instrument"])
    direction = None if result["direction"] is None else _one_of(result["direction"], DIRECTIONS)
    interval = _interval(result["interval"])
    if source_kind in {"primary", "review"}:
        need(
            methods_location and methods and instrument and sample and unit and direction and (unit == "studies") == (source_kind == "review"),
            "UNQUALIFIED_METHODS",
            "empirical evidence needs located methods, a measurement and a reported result",
        )
    else:
        need(
            direction is None and interval is None and sample is None and unit is None,
            "UNQUALIFIED_METHODS",
            "nonempirical records cannot report effects",
        )
    return Evidence(
        _source_reference(citation["reference"], fixture=fixture),
        revision,
        source_digest,
        source_kind,
        methods_location,
        _location(citation["resultLocation"]),
        Scope(**scope),
        Study(design, methods, instrument, sample, unit, _notes(study["confounds"], empty=True)),
        evidence_class,
        direction,
        interval,
        _text(result["uncertainty"]),
        _notes(record["limitations"]),
        Rights(*(_one_of(rights[purpose], RIGHTS) for purpose in ("reading", "citation", "reproduction", "training"))),
    )
