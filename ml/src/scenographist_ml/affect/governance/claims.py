"""Render exact scoped affect copy. Unstructured statements are never licensed by this gate."""

from collections.abc import Callable
from dataclasses import dataclass
from fractions import Fraction
from typing import Self

from ...canonical import MAX_SAFE_INTEGER, digest_of, parse_json, sha256_hex
from ...dimensions.schema.number import written
from ...errors import Refusal, need
from ..consent import MIN_COHORT
from ..schema import ExposureBinding
from ..schema.records import PHYSICAL_UNITS, RATINGS
from ..schema.wire import HEX, choice, fields, token
from .design import _POLICY, CLAIM_SCHEMA, policy_digest

_READINESS = "scenographist-model.commercial-readiness/v1"
_DECISION_OWNER = "https://github.com/Scenographist/scenographist/issues/1330"


@dataclass(frozen=True, slots=True)
class ClaimScope:
    project_id: str
    exposure_sha256: str
    evidence_policy_sha256: str

    @classmethod
    def from_binding(cls, binding: ExposureBinding) -> Self:
        context = binding.context
        return cls(context.project_id, context.digest(), context.policy_sha256)


@dataclass(frozen=True, slots=True)
class VerifiedFact:
    """An independently checked input from the caller's authorized evidence lookup."""

    scope: ClaimScope
    claim_sha256: str
    expires_ms: int
    checks: frozenset[str]
    synthetic: bool
    value: Fraction | None = None
    unit: str | None = None
    lower: Fraction | None = None
    upper: Fraction | None = None
    confidence: Fraction | None = None
    cohort_size: int | None = None
    artifact_id: str | None = None


@dataclass(frozen=True, slots=True)
class Release:
    """Exact Product readiness, offer and policy context supplied by a trusted adapter."""

    scope: ClaimScope
    profile: str
    readiness_sha256: str
    offer_sha256: str
    claims_policy_sha256: str
    expires_ms: int


@dataclass(frozen=True, slots=True)
class ClaimDecision:
    kind: str
    claim_sha256: str
    evidence_sha256: str
    text: str
    synthetic: bool


type LookupFact = Callable[[ClaimScope, str], VerifiedFact | None]
type ArtifactLive = Callable[[str, str], bool]
type ApproveCopy = Callable[[Release, str, str], bool]


def _latest(expiry: int, now: int) -> bool:
    return type(now) is type(expiry) is int and 0 <= now < expiry <= MAX_SAFE_INTEGER


def _physical(metric: str, fact: VerifiedFact) -> str:
    unit = PHYSICAL_UNITS[metric]
    if fact.unit != unit or not isinstance(fact.value, Fraction):
        raise Refusal("GOV_EVIDENCE", "no measurement in the declared unit")
    need(metric not in {"illuminance", "reverberation"} or fact.value >= 0, "GOV_EVIDENCE", "impossible physical value")
    return f"Measured {metric.replace('-', ' ')} for this presentation was {written(fact.value)} {unit}."


def _cohort(kind: str, metric: str, fact: VerifiedFact, artifact_live: ArtifactLive) -> str:
    count, value, low, high, confidence = fact.cohort_size, fact.value, fact.lower, fact.upper, fact.confidence
    if count is None or type(count) is not int or not MIN_COHORT <= count <= MAX_SAFE_INTEGER:
        raise Refusal("GOV_COHORT", "the eligible cohort is too small or unverified")
    need(
        fact.artifact_id is not None and artifact_live(fact.scope.project_id, token(fact.artifact_id, HEX)) is True,
        "GOV_WITHDRAWN",
        "the cohort artifact is not current",
    )
    if not isinstance(value, Fraction) or not isinstance(low, Fraction) or not isinstance(high, Fraction) or not isinstance(confidence, Fraction):
        raise Refusal("GOV_UNCERTAINTY", "the estimate has no complete interval")
    need(fact.unit == "one" and low <= value <= high and low < high and 0 < confidence < 1, "GOV_UNCERTAINTY", "invalid interval or scale")
    detail = f"{written(value)} on the recorded scale, with a {written(confidence * 100)}% interval from {written(low)} to {written(high)}"
    label = metric.replace("-", " ")
    if fact.synthetic:
        return f"Synthetic review only. The fixture cohort summary for {label} is {detail}."
    if kind == "voluntary-self-reports":
        return f"For this presentation, {count} voluntary respondents reported aggregate {label} of {detail}."
    return f"For this presentation, the qualified cohort model estimated aggregate {label} of {detail}."


def check_claim(
    raw: bytes | str,
    *,
    scope: ClaimScope,
    now_ms: int,
    lookup_fact: LookupFact,
    artifact_live: ArtifactLive,
) -> ClaimDecision:
    """Prepare controlled copy for review. The return value has no commercial authority."""
    data = fields(parse_json(raw, 8 * 1024), "schema kind subject metric projectId exposureSha256 evidencePolicySha256 evidenceSha256")
    need(data["schema"] == CLAIM_SCHEMA, "GOV_VERSION", "unknown affect claim version")
    need(
        (data["projectId"], data["exposureSha256"], data["evidencePolicySha256"])
        == (scope.project_id, scope.exposure_sha256, scope.evidence_policy_sha256),
        "GOV_SCOPE",
        "the claim belongs to another project, presentation or evidence policy",
    )
    matrix = _POLICY["claims"]
    kind = token(data["kind"])
    need(kind in matrix and data["subject"] == matrix[kind]["subject"], "GOV_CLAIM", "unsupported assertion or subject")
    if kind in ("authored-intent", "research-supported-hypothesis"):
        labels = tuple(_POLICY["intentions"])
    elif kind == "measured-physical":
        labels = tuple(PHYSICAL_UNITS)
    else:
        labels = tuple(metric for metric in RATINGS if metric != "aesthetic-emotions")
    metric = choice(data["metric"], labels)
    evidence = token(data["evidenceSha256"], HEX)
    claim_sha = digest_of(data)
    fact = lookup_fact(scope, evidence)
    if fact is None or fact.scope != scope or fact.claim_sha256 != claim_sha:
        raise Refusal("GOV_EVIDENCE", "no verified evidence for this exact claim")
    need(_latest(fact.expires_ms, now_ms) and set(matrix[kind]["checks"]).issubset(fact.checks), "GOV_EVIDENCE", "evidence is incomplete or expired")

    match kind:
        case "authored-intent":
            copy = f"The design aims to evoke {metric}."
        case "research-supported-hypothesis":
            copy = f"Reviewed research supports testing for {metric} in this presentation."
        case "measured-physical":
            copy = _physical(metric, fact)
        case _:
            copy = _cohort(kind, metric, fact, artifact_live)
    reviewer_copy = f"Synthetic review only. {copy}" if fact.synthetic and not copy.startswith("Synthetic review only. ") else copy
    return ClaimDecision(kind, claim_sha, evidence, reviewer_copy, fact.synthetic)


def _check_readiness(raw: bytes | str, release: Release) -> None:
    report = fields(parse_json(raw, 256 * 1024), "schema asOf phase binding source decisionOwner profiles")
    need(
        report["schema"] == _READINESS and report["decisionOwner"] == _DECISION_OWNER and digest_of(report) == release.readiness_sha256,
        "GOV_RELEASE",
        "the readiness report is not the approved copy",
    )
    profiles = report["profiles"]
    need(isinstance(profiles, list), "GOV_RELEASE", "missing release profiles")
    matches = [p for p in profiles if isinstance(p, dict) and p.get("profile") == release.profile]
    need(len(matches) == 1, "GOV_RELEASE", "the release profile is absent or ambiguous")
    profile = fields(matches[0], "profile includedAddOns status rows remediation")
    addons, rows = profile["includedAddOns"], profile["rows"]
    need(
        profile["status"] == "ready-for-human-decision"
        and profile["remediation"] == []
        and isinstance(addons, list)
        and "affect-claims" in addons
        and isinstance(rows, list),
        "GOV_RELEASE",
        "the affect release profile is not ready",
    )
    for name in _POLICY["commercialReadinessRows"]:
        matched = [r for r in rows if isinstance(r, dict) and r.get("gate") == name]
        need(len(matched) == 1 and matched[0].get("status") == "owner-approved", "GOV_RELEASE", "an owner gate is unavailable")


def validate_commercial_text(
    raw: bytes | str,
    proposed_text: str,
    *,
    release: Release,
    readiness_report: bytes | str,
    now_ms: int,
    lookup_fact: LookupFact,
    artifact_live: ArtifactLive,
    approve_copy: ApproveCopy,
) -> ClaimDecision:
    """Require exact controlled language plus current Product offer and human release approval."""
    need(
        _latest(release.expires_ms, now_ms) and release.claims_policy_sha256 == policy_digest(), "GOV_RELEASE", "release is expired or policy changed"
    )
    token(release.offer_sha256, HEX)
    _check_readiness(readiness_report, release)
    decision = check_claim(raw, scope=release.scope, now_ms=now_ms, lookup_fact=lookup_fact, artifact_live=artifact_live)
    need(not decision.synthetic, "GOV_SYNTHETIC", "synthetic evidence has no commercial use")
    need(
        isinstance(proposed_text, str) and len(proposed_text) <= 512 and proposed_text == decision.text,
        "GOV_COPY",
        "only the exact scoped statement can be checked",
    )
    need(
        approve_copy(release, decision.claim_sha256, sha256_hex(decision.text)) is True,
        "GOV_APPROVAL",
        "owner approval of this exact copy is unavailable",
    )
    need(
        check_claim(raw, scope=release.scope, now_ms=now_ms, lookup_fact=lookup_fact, artifact_live=artifact_live) == decision,
        "GOV_EVIDENCE",
        "the evidence changed before this copy could be delivered",
    )
    return decision
