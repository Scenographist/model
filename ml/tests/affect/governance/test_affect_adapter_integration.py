import json
import shutil
import subprocess
from fractions import Fraction
from pathlib import Path

import pytest

from scenographist_ml.affect.consent import MIN_COHORT, FeedbackPacket, FeedbackStore, Prompt
from scenographist_ml.affect.governance import ClaimDecision, ClaimScope, Release, VerifiedFact, check_claim, policy_digest, validate_commercial_text
from scenographist_ml.affect.schema import ExperienceRating, bind_exposure, read_exposure, read_record
from scenographist_ml.canonical import digest_of
from scenographist_ml.dimensions.schema.model import read as read_dimensions
from scenographist_ml.errors import Refusal

ROOT = Path(__file__).resolve().parents[4]
SCHEMA = ROOT / "contracts/experience/affect/schema"


def test_consent_withdrawal_refuses_a_previously_reviewable_synthetic_claim() -> None:
    cases = json.loads((SCHEMA / "cases.v1.json").read_text())
    body = next(case["record"] for case in cases if case["record"]["id"] == "physical-report")
    binding = bind_exposure(
        read_exposure(json.dumps(body["exposure"])),
        project_id="project-1",
        dimensions=read_dimensions(json.loads((SCHEMA / "dimensions.v1.json").read_text())),
        graph=json.loads((SCHEMA / "graph.v1.json").read_text()),
        clock_end=Fraction(144000),
    )
    parsed = read_record(json.dumps(body), binding=binding, authorize_evidence=lambda *args: True)
    assert isinstance(parsed, ExperienceRating)
    packet = FeedbackPacket(
        "synthetic-aggregate",
        binding,
        collect_until_ms=1000,
        retain_until_ms=2000,
        locale="en-GB",
        prompts=tuple(Prompt(reading.construct, reading.scale) for reading in parsed.readings),
    )
    time = 0
    nonce = 0

    def entropy(length: int) -> str:
        nonlocal nonce
        nonce += 1
        return f"{nonce:0{length * 2}x}"

    store = FeedbackStore(
        "project-1",
        clock_ms=lambda: time,
        verify_packet=lambda p: p == packet,
        authorize_use=lambda _project, purpose: purpose == "evaluation",
        entropy=entropy,
    )
    raw_choices = '{"schema":"scenographist-model.affect-consent/v1","evaluation":true,"research":false,"training":false}'
    consented = []
    for index in range(MIN_COHORT):
        credential = store.opt_in(packet, f"{index:032x}", raw_choices)
        assert credential is not None
        response = {**body, "id": credential.response_id}
        source = response.pop("evidence")[0]
        content_sha = digest_of(response)
        response["evidence"] = [
            {
                **source,
                "id": "response",
                "source": {
                    "record": "synthetic-feedback",
                    "id": credential.response_id,
                    "digest": content_sha,
                    "pointer": "",
                },
            }
        ]
        store.submit("project-1", credential, json.dumps(response))
        consented.append(credential)
    time = 1000
    report = store.evaluation_report("project-1", packet.digest())
    assert report.human_count == 0 and report.synthetic_count == MIN_COHORT
    scope = ClaimScope.from_binding(binding)
    claim = {
        "schema": "scenographist-model.affect-claim/v1",
        "kind": "voluntary-self-reports",
        "subject": "cohort",
        "metric": "valence",
        "projectId": scope.project_id,
        "exposureSha256": scope.exposure_sha256,
        "evidencePolicySha256": scope.evidence_policy_sha256,
        "evidenceSha256": digest_of(report.artifact_id),
    }
    review = VerifiedFact(
        scope,
        digest_of(claim),
        2000,
        frozenset({"voluntary-consent", "privacy-review", "source-rights"}),
        True,
        value=dict(report.means)["valence"],
        unit="one",
        lower=Fraction(-1),
        upper=Fraction(0),
        confidence=Fraction(19, 20),
        cohort_size=report.synthetic_count,
        artifact_id=report.artifact_id,
    )

    def examine() -> ClaimDecision:
        return check_claim(json.dumps(claim), scope=scope, now_ms=time, lookup_fact=lambda *_: review, artifact_live=store.artifact_live)

    decision = examine()
    assert "Synthetic review only" in decision.text and "-1/2" in decision.text
    store.withdraw("project-1", consented[0])
    with pytest.raises(Refusal, match="GOV_WITHDRAWN"):
        examine()
    assert store.pending_deletions("project-1")[0].artifact_id == report.artifact_id


def test_checked_in_commercial_readiness_report_cannot_approve_copy() -> None:
    node = shutil.which("node")
    if node is None:
        pytest.skip("Node 22 is required for the existing #431 report producer")
    run = subprocess.run(
        [node, "scripts/commercial-readiness.mjs", "--offline", "--profile", "all", "--verify"],
        cwd=ROOT,
        check=False,
        capture_output=True,
        timeout=15,
    )
    assert run.returncode == 0, run.stderr.decode()
    readiness = json.loads(run.stdout)
    scope = ClaimScope("fixture-project", "a" * 64, "b" * 64)
    claim = {
        "schema": "scenographist-model.affect-claim/v1",
        "kind": "authored-intent",
        "subject": "design",
        "metric": "tension",
        "projectId": scope.project_id,
        "exposureSha256": scope.exposure_sha256,
        "evidencePolicySha256": scope.evidence_policy_sha256,
        "evidenceSha256": "c" * 64,
    }
    release = Release(scope, "assisted", digest_of(readiness), "d" * 64, policy_digest(), 2000)

    def not_called(*args: object) -> bool:
        pytest.fail("a no-go report cannot dispatch for owner approval")

    with pytest.raises(Refusal, match="GOV_RELEASE"):
        validate_commercial_text(
            json.dumps(claim),
            "The design aims to evoke tension.",
            release=release,
            readiness_report=run.stdout,
            now_ms=1000,
            lookup_fact=lambda *_: None,
            artifact_live=lambda *_: False,
            approve_copy=not_called,
        )
