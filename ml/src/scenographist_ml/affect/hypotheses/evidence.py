"""Typed interfaces for admitted citations and checked environmental feature reports."""

import math
from collections.abc import Callable, Sequence
from dataclasses import dataclass
from typing import Protocol

from ...canonical import Json, canonical, digest_of, parse_json
from ...errors import Refusal, need
from ..schema import ExposureContext, read_exposure
from ..schema.wire import HEX, choice, fields, items, text, token

FEATURE_SCHEMA = "scenographist-model.affect-features/v1"
_DOMAINS = {
    "architecture": "architectural-perception", "geometry": "spatial-proportions", "material": "materials",
    "color": "color", "light": "light", "sound": "soundscape", "narrative": "aesthetic-emotions",
    "movement": "immersion", "interaction": "visitor-agency",
}  # fmt: skip
_METRICS: dict[str, dict[str, str]] = {
    "architecture": {"enclosureWidth": "m", "enclosureHeight": "m", "clearSightlineDepth": "m", "sightlineVisibility": "one"},
    "geometry": {"enclosureVolume": "m3", "sightlineEnclosure": "one", "clearSightlineDepth": "m"},
    "material": {"materialRoughness": "one", "materialReflectanceContrast": "one"},
    "color": {"linearRed": "one", "linearGreen": "one", "linearBlue": "one", "relativeImageContrast": "one"},
    "light": {"illuminance": "lx", "luminance": "cd/m2", "authoredDimmerSetting": "one"},
    "sound": {"soundLevel": "dB SPL re 20 uPa", "soundWindowDuration": "s"},
    "narrative": {"cueDensity": "count/s", "avOffset": "s"},
    "movement": {"routeDistance": "m", "plannedPace": "m/s", "visualMotion": "px/s"},
    "interaction": {"interactionOpportunities": "count"},
}


@dataclass(frozen=True, slots=True)
class Query:
    domain: str
    population: str
    context: str
    medium: str
    exposure: str
    comparator: str
    construct: str

    def to_json(self) -> dict[str, Json]:
        return {
            "domain": self.domain, "population": self.population, "context": self.context, "medium": self.medium,
            "exposure": self.exposure, "comparator": self.comparator, "construct": self.construct,
        }  # fmt: skip


class Citation(Protocol):
    @property
    def item_id(self) -> str: ...
    @property
    def reference(self) -> str: ...
    @property
    def revision(self) -> str: ...
    @property
    def result_location(self) -> str: ...
    @property
    def evidence_class(self) -> str: ...
    @property
    def direction(self) -> str | None: ...


class ScopeView(Protocol):
    @property
    def domain(self) -> str: ...
    @property
    def population(self) -> str: ...
    @property
    def context(self) -> str: ...
    @property
    def medium(self) -> str: ...
    @property
    def exposure(self) -> str: ...
    @property
    def comparator(self) -> str: ...
    @property
    def construct(self) -> str: ...


class ResearchResult(Protocol):
    @property
    def status(self) -> str: ...
    @property
    def fixture(self) -> bool: ...
    @property
    def scope(self) -> ScopeView: ...
    @property
    def matches(self) -> Sequence[Citation]: ...
    @property
    def conflicts(self) -> Sequence[Citation]: ...


type Retrieve = Callable[[Query], ResearchResult]


def evidence_for(
    retrieve: Retrieve | None,
    *,
    channel: str,
    population: str,
    context: str,
    medium: str,
    exposure: str,
    comparator: str,
    intention: str,
    fixture: bool,
) -> dict[str, Json]:
    if retrieve is None:
        return {"status": "untested-hypothesis", "scope": None, "citations": []}
    query = Query(_DOMAINS[channel], population, context, medium, exposure, comparator, intention)
    try:
        result = retrieve(query)
    except Refusal:
        return {"status": "untested-hypothesis", "scope": query.to_json(), "citations": []}
    scope = result.scope
    actual = Query(scope.domain, scope.population, scope.context, scope.medium, scope.exposure, scope.comparator, scope.construct)
    need(actual == query and result.fixture is fixture, "CONCEPT_EVIDENCE", "research is for another question or evidence class")
    marks = result.conflicts if result.status == "conflict" else result.matches if result.status == "available" else ()
    need(len(marks) <= 64, "CONCEPT_BUDGET", "too many citations to compare")
    classes = ("causal", "correlational", "expert-opinion", "untested-hypothesis")
    directions = ("positive", "negative", "no-effect-detected", "inconclusive")
    citations = [
        {
            "item": token(mark.item_id),
            "reference": text(mark.reference, 512),
            "revision": text(mark.revision, 160),
            "location": text(mark.result_location, 256),
            "evidenceClass": choice(mark.evidence_class, classes),
            "reportedDirection": None if mark.direction is None else choice(mark.direction, directions),
        }
        for mark in marks[:4]
    ]
    status = "conflicting-evidence" if result.status == "conflict" else ("qualified-reference" if citations else "untested-hypothesis")
    return {"status": status, "scope": query.to_json(), "citations": citations}


class FeatureReport(Protocol):
    @property
    def exposure(self) -> ExposureContext: ...
    def digest(self) -> str: ...
    def to_json(self) -> dict[str, Json]: ...


type FeatureCheck = Callable[[ExposureContext, str | None, str], bool]
type Features = Callable[[ExposureContext, str | None], FeatureReport | None]


@dataclass(frozen=True, slots=True)
class _Point:
    value: float
    unit: str
    method: str
    basis: str
    bounds: tuple[float, float] | None
    source: str
    fidelity: str
    frame: str | None
    calibration: str | None
    occupancy: str

    def comparison_basis(self) -> tuple[str | None, ...]:
        return self.unit, self.method, self.basis, self.fidelity, self.frame, self.calibration, self.occupancy


def _scalar(value: object) -> float:
    if not isinstance(value, int | float) or isinstance(value, bool) or not math.isfinite(value) or abs(value) > 1e9:
        raise Refusal("CONCEPT_FEATURE", "a verified feature is not finite and bounded")
    return float(value)


def readings(
    feature: Features | None,
    approved: FeatureCheck,
    *,
    scope: ExposureContext,
    preview: str | None,
    channel: str,
    fixture: bool,
) -> dict[str, _Point]:
    if feature is None or (report := feature(scope, preview)) is None:
        return {}
    sha = token(report.digest(), HEX)
    body = report.to_json()
    need(
        report.exposure == scope and digest_of(body) == sha and approved(scope, preview, sha) is True,
        "CONCEPT_FEATURE",
        "report is out of scope or no longer verified",
    )
    v = fields(parse_json(canonical(body), 256 * 1024), "schema exposure features")
    need(
        v["schema"] == FEATURE_SCHEMA and read_exposure(canonical(v["exposure"])) == scope,
        "CONCEPT_FEATURE",
        "feature wire exposure or schema differs",
    )
    result = {}
    seen = set()
    for raw in items(v["features"], 0, 64):
        row = fields(raw, "name unit status value method interval reason source")
        name = token(row["name"])
        if name not in _METRICS[channel]:
            continue
        need(name not in seen and row["unit"] == _METRICS[channel][name], "CONCEPT_FEATURE", "the report contains an incompatible or repeated metric")
        seen.add(name)
        if choice(row["status"], ("known", "unknown")) == "unknown":
            continue
        source = fields(row["source"], "artifactSha256 fragmentSha256 dependencies basis fidelity frame calibrationSha256 synthetic occupancy")
        need(
            source["synthetic"] is fixture and row["reason"] is None,
            "CONCEPT_FEATURE",
            "the verified feature belongs to another evidence class",
        )
        basis = choice(source["basis"], ("authored", "simulated", "physically-measured"))
        value = _scalar(row["value"])
        bounds = None
        if row["interval"] is not None:
            low, high = map(_scalar, items(row["interval"], 2, 2))
            need(low <= value <= high, "CONCEPT_FEATURE", "feature interval excludes the verified estimate")
            bounds = (low, high)
        result[name] = _Point(
            value,
            row["unit"],
            token(row["method"]),
            basis,
            bounds,
            token(source["fragmentSha256"], HEX),
            token(source["fidelity"]),
            None if source["frame"] is None else token(source["frame"]),
            None if source["calibrationSha256"] is None else token(source["calibrationSha256"], HEX),
            token(source["occupancy"]),
        )
    return result


def compare_features(before: dict[str, _Point], after: dict[str, _Point], channel: str) -> list[Json]:
    impacts: list[Json] = []
    for name in sorted(_METRICS[channel]):
        first, second = before.get(name), after.get(name)
        if first is None or second is None or first.comparison_basis() != second.comparison_basis():
            impacts.append(
                {"metric": name, "unit": _METRICS[channel][name], "status": "unknown", "reason": "missing-or-incompatible-verified-feature"}
            )
            continue
        band = None
        if first.bounds is not None and second.bounds is not None:
            band = [round(second.bounds[0] - first.bounds[1], 9), round(second.bounds[1] - first.bounds[0], 9)]
        impacts.append(
            {
                "metric": name,
                "unit": first.unit,
                "status": "compared",
                "before": first.value,
                "after": second.value,
                "delta": round(second.value - first.value, 9),
                "deltaInterval": band,
                "basis": first.basis,
                "method": first.method,
                "frame": first.frame,
                "calibrationSha256": first.calibration,
                "sourceFragments": [first.source, second.source],
            }
        )
    return impacts
