import json
from dataclasses import replace
from fractions import Fraction
from pathlib import Path
from typing import Any

import pytest

from scenographist_ml.affect.governance import (
    ClaimDecision,
    ClaimScope,
    Release,
    VerifiedFact,
    check_claim,
    check_design,
    policy_digest,
    validate_commercial_text,
)
from scenographist_ml.canonical import digest_of, sha256_hex
from scenographist_ml.errors import Refusal

ROOT = Path(__file__).resolve().parents[4] / "contracts/experience/affect/governance"
SCOPE = ClaimScope("fixture-project", "a" * 64, "b" * 64)
NOW = 1000


def design() -> dict[str, Any]:
    return {
        "schema": "scenographist-model.affect-design/v1",
        "mode": "offline-fixture",
        "modality": "VR",
        "intentions": ["tension", "unease", "mixed"],
        "activities": ["authored-design", "structured-feedback"],
        "feedbackOptIn": True,
        "feedbackRequired": False,
        "accessConditions": dict.fromkeys(("gallery", "pricing", "navigation"), False),
        "sensory": dict.fromkeys(("audio", "motion", "intense"), True),
        "alternatives": dict.fromkeys(("captions", "reducedIntensity", "quietPath", "pause", "leave", "nonHeadset", "previewLimits"), True),
    }


def claim(kind: str = "authored-intent", subject: str = "design", metric: str = "tension", scope: ClaimScope = SCOPE) -> dict[str, Any]:
    return {
        "schema": "scenographist-model.affect-claim/v1",
        "kind": kind,
        "subject": subject,
        "metric": metric,
        "projectId": scope.project_id,
        "exposureSha256": scope.exposure_sha256,
        "evidencePolicySha256": scope.evidence_policy_sha256,
        "evidenceSha256": "d" * 64,
    }


def fact(body: dict[str, Any], checks: frozenset[str], *, synthetic: bool = True, **more: Any) -> VerifiedFact:
    return VerifiedFact(SCOPE, digest_of(body), 2000, checks, synthetic=synthetic, **more)


def readiness() -> dict[str, Any]:
    # Counterfactual adapter fixture only. It is never a human approval or a published release.
    return {
        "schema": "scenographist-model.commercial-readiness/v1",
        "asOf": "2026-12-31T00:00:00Z",
        "phase": "first-staging",
        "binding": {"product": "1" * 40, "model": "2" * 40, "config": "3" * 64, "migration": "4" * 64, "environment": "isolated-staging"},
        "source": {},
        "decisionOwner": "https://github.com/Scenographist/scenographist/issues/1330",
        "profiles": [
            {
                "profile": "assisted",
                "includedAddOns": ["affect-claims"],
                "status": "ready-for-human-decision",
                "remediation": [],
                "rows": [{"gate": name, "status": "owner-approved"} for name in ("claims", "affect-claims", "release")],
            }
        ],
    }


def review(body: dict[str, Any], supplied: VerifiedFact | None, *, live: bool = True) -> ClaimDecision:
    return check_claim(json.dumps(body), scope=SCOPE, now_ms=NOW, lookup_fact=lambda *_: supplied, artifact_live=lambda *_: live)


def numeric_fact(mode: str = "report") -> tuple[dict[str, Any], VerifiedFact]:
    kind = "voluntary-self-reports" if mode == "report" else "qualified-aggregate-prediction"
    body = claim(kind, "cohort", "comfort")
    checks = {"voluntary-consent", "privacy-review", "source-rights"}
    if mode != "report":
        checks |= {"independent-qualification", "calibrated", "held-out", "scope-applicable"}
    return body, fact(
        body,
        frozenset(checks),
        value=Fraction(3),
        lower=Fraction(2),
        upper=Fraction(4),
        confidence=Fraction(19, 20),
        unit="one",
        cohort_size=12,
        artifact_id="f" * 64,
    )


def reject_fact(scenario: str) -> None:
    body, supplied = numeric_fact("prediction" if scenario in {"no-held-out", "no-qualification"} else "report")
    live = True
    chosen: VerifiedFact | None = supplied
    if scenario == "absent":
        chosen = None
    elif scenario == "wrong-claim":
        chosen = replace(supplied, claim_sha256="e" * 64)
    elif scenario == "foreign-project":
        chosen = replace(supplied, scope=replace(SCOPE, project_id="wrong"))
    elif scenario == "expired":
        chosen = replace(supplied, expires_ms=NOW)
    elif scenario == "research-no-rights":
        body = claim("research-supported-hypothesis")
        chosen = fact(body, frozenset({"research-qualified", "scope-applicable"}))
    elif scenario in {"uncalibrated", "negative-lux"}:
        body = claim("measured-physical", "conditions", "illuminance")
        checks = {"recorded-measurement", "source-rights"}
        if scenario == "negative-lux":
            checks.add("instrument-calibrated")
        chosen = fact(body, frozenset(checks), unit="lx", value=Fraction(-1))
    elif scenario in {"no-held-out", "no-qualification", "no-consent"}:
        absent = {"no-held-out": "held-out", "no-qualification": "independent-qualification", "no-consent": "voluntary-consent"}[scenario]
        chosen = replace(supplied, checks=supplied.checks - {absent})
    elif scenario == "small":
        chosen = replace(supplied, cohort_size=9)
    elif scenario == "withdrawn":
        live = False
    elif scenario == "no-interval":
        chosen = replace(supplied, lower=None)
    elif scenario == "broken-interval":
        chosen = replace(supplied, lower=Fraction(4))
    elif scenario == "certainty":
        chosen = replace(supplied, confidence=Fraction(1))
    else:
        pytest.fail(f"unknown scenario {scenario}")
    review(body, chosen, live=live)


def commercial(scenario: str = "approved") -> str:
    body, report = claim(), readiness()
    supplied = fact(body, frozenset({"author-intent"}), synthetic=scenario == "synthetic")
    proposed = "The design aims to evoke tension."
    approved = True
    if scenario == "addon-excluded":
        report["profiles"][0]["includedAddOns"] = []
    if scenario == "release-blocked":
        report["profiles"][0]["rows"][2]["status"] = "blocked"
    if scenario == "offer-unapproved":
        approved = False
    additions = {
        "medical-copy": " It cures anxiety.",
        "safety-copy": " This venue is certified safe.",
        "individual-copy": " Your visitor will feel relaxed.",
    }
    proposed += additions.get(scenario, "")
    release = Release(SCOPE, "assisted", digest_of(report), "c" * 64, policy_digest(), 2000)
    if scenario == "expired":
        release = replace(release, expires_ms=NOW)
    if scenario == "stale-readiness":
        report["asOf"] = "2026-12-30T00:00:00Z"
    if scenario == "policy-stale":
        release = replace(release, claims_policy_sha256="c" * 64)
    available = True

    def approve(current: Release, claim_digest: str, text_digest: str) -> bool:
        nonlocal available
        if scenario == "changed-during-approval":
            available = False
        return approved and current.offer_sha256 == "c" * 64 and claim_digest == digest_of(body) and text_digest == sha256_hex(proposed)

    return validate_commercial_text(
        json.dumps(body),
        proposed,
        release=release,
        readiness_report=json.dumps(report),
        now_ms=NOW,
        lookup_fact=lambda *_: supplied if available else None,
        artifact_live=lambda *_: False,
        approve_copy=approve,
    ).text


CASES: list[dict[str, Any]] = json.loads((ROOT / "adversarial.v1.json").read_text())


@pytest.mark.parametrize("case", CASES, ids=lambda c: c["id"])
def test_adversarial_policy(case: dict[str, Any]) -> None:
    with pytest.raises(Refusal, match=case["refusal"]):
        match case["family"]:
            case "design":
                candidate = design()
                for key, value in case["patch"].items():
                    if isinstance(value, dict):
                        candidate[key].update(value)
                    else:
                        candidate[key] = value
                check_design(json.dumps(candidate))
            case "claim":
                review(claim() | case["patch"], None)
            case "fact":
                reject_fact(case["scenario"])
            case "commercial":
                commercial(case["scenario"])
            case _:
                pytest.fail("unknown adversarial fixture family")


def test_creative_tension_mixed_intent_and_accessible_nonimmersive_path() -> None:
    baseline = design()
    assert check_design(json.dumps(baseline)).intentions == ("tension", "unease", "mixed")
    baseline["modality"] = "desktop"
    baseline["sensory"] = dict.fromkeys(("audio", "motion", "intense"), False)
    baseline["alternatives"] = {key: key in {"pause", "leave"} for key in baseline["alternatives"]}
    result = check_design(json.dumps(baseline))
    assert result.required_accessibility == ("leave", "pause")
    assert result.policy_sha256 == policy_digest()


def test_only_controlled_copy_can_be_approved() -> None:
    assert commercial() == "The design aims to evoke tension."
    body = claim("research-supported-hypothesis")
    result = review(body, fact(body, frozenset({"research-qualified", "scope-applicable", "source-rights"})))
    assert result.text == "Synthetic review only. Reviewed research supports testing for tension in this presentation."
    for key in ("report", "prediction"):
        body, receipt = numeric_fact(key)
        result = review(body, receipt)
        assert result.text.startswith("Synthetic review only. The fixture cohort summary for comfort")
        assert "95% interval from 2 to 4" in result.text


def test_json_version_duplicate_fields_and_payload_bounds() -> None:
    body = json.dumps(claim())
    for raw, expected in (
        (body.replace("scenographist-model.affect-claim/v1", "scenographist-model.affect-claim/v2"), "GOV_VERSION"),
        (body.replace("{", '{"kind":"medical",', 1), "JSON_REFUSED"),
        (body + " " * 8192, "JSON_REFUSED"),
    ):
        with pytest.raises(Refusal, match=expected):
            check_claim(raw, scope=SCOPE, now_ms=NOW, lookup_fact=lambda *_: None, artifact_live=lambda *_: False)
