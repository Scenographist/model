import json
from concurrent.futures import ThreadPoolExecutor
from dataclasses import dataclass, replace
from fractions import Fraction
from pathlib import Path
from typing import Any

import pytest

from scenographist_ml.affect.consent import MIN_COHORT, Credentials, FeedbackPacket, FeedbackStore, Prompt, Purpose, read_choices
from scenographist_ml.affect.schema import ExperienceRating, bind_exposure, read_exposure, read_record
from scenographist_ml.canonical import digest_of
from scenographist_ml.dimensions.schema.model import read as read_dimensions
from scenographist_ml.errors import Refusal

ROOT = Path(__file__).resolve().parents[4] / "contracts/experience/affect"
PROJECT = "project-1"
PURPOSES: frozenset[Purpose] = frozenset({"evaluation", "research", "training"})


def choices(evaluate: bool = True, research: bool = False, train: bool = False) -> str:
    return json.dumps({"schema": "scenographist-model.affect-consent/v1", "evaluation": evaluate, "research": research, "training": train})


def artifact(label: str) -> str:
    return digest_of(label)


@dataclass
class Harness:
    now: int = 100
    live: bool = True
    uses: frozenset[Purpose] = PURPOSES
    nonce: int = 0

    def bytes_hex(self, size: int) -> str:
        self.nonce += 1
        return f"{self.nonce:0{size * 2}x}"

    def make_store(self, project: str = PROJECT) -> FeedbackStore:
        return FeedbackStore(
            project,
            clock_ms=lambda: self.now,
            verify_packet=lambda _: self.live,
            authorize_use=lambda _project, purpose: purpose in self.uses,
            entropy=self.bytes_hex,
        )


def sample() -> dict[str, Any]:
    cases: list[dict[str, Any]] = json.loads((ROOT / "schema/cases.v1.json").read_text())
    return next(dict(case["record"]) for case in cases if case["record"]["id"] == "physical-report")


@pytest.fixture
def packet() -> FeedbackPacket:
    record = sample()
    graph = json.loads((ROOT / "schema/graph.v1.json").read_text())
    dimensions = read_dimensions(json.loads((ROOT / "schema/dimensions.v1.json").read_text()))
    binding = bind_exposure(
        read_exposure(json.dumps(record["exposure"])), project_id=PROJECT, graph=graph, dimensions=dimensions, clock_end=Fraction(144000)
    )
    parsed = read_record(json.dumps(record), binding=binding, authorize_evidence=lambda *args: True)
    assert isinstance(parsed, ExperienceRating)
    return FeedbackPacket(
        "synthetic-packet",
        binding,
        collect_until_ms=1000,
        retain_until_ms=2000,
        locale="en-GB",
        prompts=tuple(Prompt(reading.construct, reading.scale) for reading in parsed.readings),
    )


def opt_in(store: FeedbackStore, packet: FeedbackPacket, invitation: int, selected: str | None = None) -> Credentials:
    credential = store.opt_in(packet, f"{invitation:032x}", selected or choices())
    assert credential is not None
    return credential


def wire(credential: Credentials, *, change: str | None = None) -> dict[str, Any]:
    record = sample()
    record["id"] = credential.response_id
    old = record.pop("evidence")[0]
    if change is not None:
        record["readings"][0]["value"] = change
    digest = digest_of(record)
    record["evidence"] = [
        {
            **old,
            "id": "response",
            "source": {
                "record": "synthetic-feedback",
                "id": credential.response_id,
                "digest": digest,
                "pointer": "",
            },
        }
    ]
    return record


def submit_many(store: FeedbackStore, packet: FeedbackPacket, count: int) -> list[Credentials]:
    credentials = []
    for index in range(count):
        credential = opt_in(store, packet, index)
        # Independent arithmetic oracle: pair -1/2 and +1/2 for exactly zero.
        store.submit(PROJECT, credential, json.dumps(wire(credential, change="1/2" if index % 2 else "-1/2")))
        credentials.append(credential)
    return credentials


def test_contract_ports_and_defaults() -> None:
    static = json.loads((ROOT / "consent/adapter.v1.json").read_text())
    assert static["minimumCohort"] == MIN_COHORT
    assert static["humanCount"] == 0
    assert static["feedbackAffectsGalleryAccess"] is static["feedbackAffectsPricing"] is False
    assert read_choices(choices()) == {"evaluation"}
    assert read_choices(choices(True, True, False)) == {"evaluation", "research"}
    assert read_choices(choices(True, False, True)) == {"evaluation", "training"}
    assert read_choices(choices(False)) == set()


@pytest.mark.parametrize(
    "bad",
    [
        choices(False, True),
        choices(False, False, True),
        '{"schema":"scenographist-model.affect-consent/v1","evaluation":1,"research":false,"training":false}',
        '{"schema":"scenographist-model.affect-consent/v1","evaluation":true,"research":false}',
        choices().replace('"training": false', '"training": false, "training": true'),
        choices().replace('"training": false', '"training": false, "demographics": true'),
    ],
)
def test_invalid_choice_and_escalation_is_refused(bad: str) -> None:
    with pytest.raises(Refusal):
        read_choices(bad)


def test_opt_out_does_not_consume_invitation_or_mint_identity(packet: FeedbackPacket) -> None:
    h = Harness()
    store = h.make_store()
    assert store.opt_in(packet, "a" * 32, choices(False)) is None
    assert store.audit(PROJECT) == ()
    assert h.nonce == 0
    assert store.opt_in(packet, "a" * 32, choices()) is not None
    with pytest.raises(Refusal, match="CONSENT_DUPLICATE"):
        store.opt_in(packet, "a" * 32, choices(True, True, True))


def test_exact_duplicate_is_idempotent_under_concurrent_retry(packet: FeedbackPacket) -> None:
    store = Harness().make_store()
    credential = opt_in(store, packet, 1)
    original = json.dumps(wire(credential))
    with ThreadPoolExecutor(max_workers=4) as threads:
        receipts = list(threads.map(lambda _: store.submit(PROJECT, credential, original), range(12)))
    assert len(set(receipts)) == 1
    assert [a.action for a in store.audit(PROJECT)].count("submitted") == 1
    with pytest.raises(Refusal, match="CONSENT_DUPLICATE"):
        store.submit(PROJECT, credential, json.dumps(wire(credential, change="1/2")))


def test_tenant_token_expiry_and_tampered_frozen_take(packet: FeedbackPacket) -> None:
    h = Harness()
    store = h.make_store()
    credential = opt_in(store, packet, 1)
    raw = json.dumps(wire(credential))
    with pytest.raises(Refusal, match="CONSENT_SCOPE"):
        store.submit("other-project", credential, raw)
    with pytest.raises(Refusal, match="CONSENT_SCOPE"):
        h.make_store("other-project").opt_in(packet, "f" * 32, choices())
    with pytest.raises(Refusal, match="CONSENT_ACCESS"):
        store.submit(PROJECT, Credentials(credential.participant_id, credential.response_id, "e" * 64, 900), raw)
    bad = wire(credential)
    bad["exposure"]["takeSha256"] = "0" * 64
    with pytest.raises(Refusal, match="AFFECT_REVISION"):
        store.submit(PROJECT, credential, json.dumps(bad))
    h.now = 999
    store.submit(PROJECT, credential, raw)
    h.now = 1000
    with pytest.raises(Refusal, match="CONSENT_ACCESS"):
        store.submit(PROJECT, credential, raw)
    # The same authentic credential can erase a stored response after the submission deadline.
    store.withdraw(PROJECT, credential)
    assert store.eligible_sources(PROJECT, packet.digest(), "evaluation") == ()


@pytest.mark.parametrize("field", ["displayName", "email", "freeText", "camera", "microphone", "gaze", "wearable", "routeHistory", "personality"])
def test_private_fields_are_not_admitted_or_logged(packet: FeedbackPacket, field: str) -> None:
    store = Harness().make_store()
    credential = opt_in(store, packet, 1)
    body = wire(credential)
    body[field] = "synthetic-sensitive-marker"
    with pytest.raises(Refusal, match="AFFECT_SHAPE") as error:
        store.submit(PROJECT, credential, json.dumps(body))
    audit = repr(store.audit(PROJECT)) + repr(credential) + str(error.value)
    assert "synthetic-sensitive-marker" not in audit and credential.secret not in audit and credential.participant_id not in audit
    assert store.eligible_sources(PROJECT, packet.digest(), "evaluation") == ()


def test_separate_purpose_artifacts_and_withdrawal_propagation(packet: FeedbackPacket) -> None:
    h = Harness()
    store = h.make_store()
    plain = opt_in(store, packet, 1)
    research = opt_in(store, packet, 2, choices(True, True, False))
    training = opt_in(store, packet, 3, choices(True, False, True))
    for participant in (plain, research, training):
        store.submit(PROJECT, participant, json.dumps(wire(participant)))
    assert store.eligible_sources(PROJECT, packet.digest(), "research") == (research.response_id,)
    assert store.eligible_sources(PROJECT, packet.digest(), "training") == (training.response_id,)
    with pytest.raises(Refusal, match="CONSENT_USE"):
        store.register_artifact(PROJECT, packet.digest(), "training", artifact("bad"), [research.response_id])
    research_id, training_id = artifact("research"), artifact("training")
    store.register_artifact(PROJECT, packet.digest(), "research", research_id, [research.response_id])
    store.register_artifact(PROJECT, packet.digest(), "training", training_id, [training.response_id])
    store.withdraw(PROJECT, research)
    assert not store.artifact_live(PROJECT, research_id) and store.artifact_live(PROJECT, training_id)
    retry = store.pending_deletions(PROJECT)
    assert retry == store.pending_deletions(PROJECT) and [(entry.artifact_id, entry.cause) for entry in retry] == [(research_id, "withdrawal")]
    store.acknowledge_deletion(PROJECT, research_id)
    store.acknowledge_deletion(PROJECT, research_id)
    assert store.pending_deletions(PROJECT) == () and not store.artifact_live(PROJECT, research_id)
    assert store.eligible_sources(PROJECT, packet.digest(), "research") == ()
    with pytest.raises(Refusal, match="CONSENT_USE"):
        store.register_artifact(PROJECT, packet.digest(), "research", artifact("after"), [research.response_id])


def test_small_cohort_and_no_republication_after_withdrawal(packet: FeedbackPacket) -> None:
    h = Harness()
    few, store = h.make_store(), h.make_store()
    submit_many(few, packet, MIN_COHORT - 1)
    participants = submit_many(store, packet, MIN_COHORT + 2)
    with pytest.raises(Refusal, match="CONSENT_COHORT"):
        store.evaluation_report(PROJECT, packet.digest())
    h.now = packet.collect_until_ms
    with pytest.raises(Refusal, match="CONSENT_COHORT"):
        few.evaluation_report(PROJECT, packet.digest())
    result = store.evaluation_report(PROJECT, packet.digest())
    assert result == store.evaluation_report(PROJECT, packet.digest())
    assert result.human_count == 0 and result.synthetic_count == 12 and dict(result.means)["valence"] == 0
    assert not hasattr(result, "responses")
    store.withdraw(PROJECT, participants[0])
    assert len(store.eligible_sources(PROJECT, packet.digest(), "evaluation")) == MIN_COHORT + 1
    assert not store.artifact_live(PROJECT, result.artifact_id)
    with pytest.raises(Refusal, match="CONSENT_INVALIDATED"):
        store.evaluation_report(PROJECT, packet.digest())


def test_packet_and_retention_invalidation(packet: FeedbackPacket) -> None:
    h = Harness()
    expired, revoked = h.make_store(), h.make_store()
    for store in (expired, revoked):
        participant = opt_in(store, packet, 1)
        store.submit(PROJECT, participant, json.dumps(wire(participant)))
        store.register_artifact(PROJECT, packet.digest(), "evaluation", artifact("artifact"), [participant.response_id])
    revoked.revoke_packet(PROJECT, packet.digest())
    assert revoked.pending_deletions(PROJECT)[0].cause == "policy"
    with pytest.raises(Refusal, match="CONSENT_USE"):
        revoked.eligible_sources(PROJECT, packet.digest(), "evaluation")
    h.now = packet.retain_until_ms
    expired.sweep(PROJECT)
    assert expired.pending_deletions(PROJECT)[0].cause == "retention"
    assert not expired.artifact_live(PROJECT, artifact("artifact"))


def test_current_consumer_decision_blocks_reuse_and_invalidates_artifact(packet: FeedbackPacket) -> None:
    h = Harness()
    store = h.make_store()
    participant = opt_in(store, packet, 1, choices(True, True, True))
    store.submit(PROJECT, participant, json.dumps(wire(participant)))
    store.register_artifact(PROJECT, packet.digest(), "research", artifact("research"), [participant.response_id])
    h.uses = frozenset({"evaluation"})
    with pytest.raises(Refusal, match="CONSENT_USE"):
        store.eligible_sources(PROJECT, packet.digest(), "training")
    assert not store.artifact_live(PROJECT, artifact("research"))
    assert store.pending_deletions(PROJECT)[0].cause == "policy"
    h.uses = PURPOSES
    assert not store.artifact_live(PROJECT, artifact("research"))
    h.live = False
    with pytest.raises(Refusal, match="CONSENT_ACCESS"):
        store.submit(PROJECT, participant, json.dumps(wire(participant)))


def test_a_packet_id_cannot_be_rebound_and_preemptive_revocation_is_final(packet: FeedbackPacket) -> None:
    h = Harness()
    store = h.make_store()
    changed = replace(packet, retain_until_ms=packet.retain_until_ms + 1)
    store.revoke_packet(PROJECT, changed.digest())
    with pytest.raises(Refusal, match="CONSENT_PACKET"):
        opt_in(store, changed, 1)
    opt_in(store, packet, 2)
    with pytest.raises(Refusal, match="CONSENT_PACKET"):
        opt_in(store, replace(packet, retain_until_ms=packet.retain_until_ms + 2), 3)
