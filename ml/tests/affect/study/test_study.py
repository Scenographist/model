import hashlib
import hmac
import json
from collections import Counter
from dataclasses import replace
from itertools import permutations
from typing import Any

import pytest

from scenographist_ml.affect.schema import ExposureBinding
from scenographist_ml.affect.study import build, read_protocol, verify_custody
from scenographist_ml.affect.study.packets import williams
from scenographist_ml.canonical import canonical
from scenographist_ml.errors import Refusal

from .helpers import SECRET, FixtureClock, choices, enroll, fixture, input_data, load, reading


def independent_json(value: Any) -> bytes:
    return json.dumps(value, ensure_ascii=False, sort_keys=True, separators=(",", ":")).encode()


@pytest.mark.parametrize("size", (3, 4, 5, 6))
def test_williams_cycle_against_positional_and_first_order_oracles(size: int) -> None:
    orders = williams(size)
    multiplicity = 1 if size % 2 == 0 else 2
    assert len(set(orders)) == size * multiplicity
    for order in orders:
        assert sorted(order) == list(range(size))
    for position in range(size):
        assert Counter(o[position] for o in orders) == dict.fromkeys(range(size), multiplicity)
    assert Counter((a, b) for order in orders for a, b in zip(order, order[1:], strict=False)) == dict.fromkeys(
        permutations(range(size), 2), multiplicity
    )


def test_packet_keys_replay_and_match_independent_digest_and_assignment_oracle() -> None:
    raw = load("study", "example")
    protocol = fixture()
    for key, digest in (("rights", protocol.rights_sha256), ("evidence", protocol.evidence_sha256), ("instrument", protocol.instrument.sha256)):
        assert hashlib.sha256(independent_json(raw[key])).hexdigest() == digest
    study = build(protocol, secret=SECRET)
    assert study == build(protocol, secret=SECRET)
    assert study != build(protocol, secret="02" * 32)
    assert len(study.assignments) == 32
    first = study.assignments[0]
    assertion = independent_json(["assignment", protocol.digest(), first.block.id, "0"])
    assert first.id == hmac.new(bytes.fromhex(SECRET), assertion, hashlib.sha256).hexdigest()
    packet = study.packet(first.id)
    packet_body = {key: value for key, value in packet.items() if key != "sha256"}
    assert packet["sha256"] == hashlib.sha256(independent_json(packet_body)).hexdigest()
    assert all(needle not in canonical(packet) for needle in ("studio-a", "reference", "scenario", "exposure", first.block.id))
    assert "studio-a" in canonical(study.key())
    assert verify_custody(study, [(a.id, canonical(study.packet(a.id))) for a in study.assignments], canonical(study.key())) is None


@pytest.mark.parametrize("planned", (1, 3, 4, 7, 9, 15, 16))
def test_complete_and_partial_blocks_balance_positions(planned: int) -> None:
    study = build(fixture(planned), secret=SECRET)
    for block in study.protocol.blocks:
        assigned = [a for a in study.assignments if a.block == block]
        assert len(assigned) == planned
        for position in range(4):
            counts = Counter(item.visits[position].arm.condition for item in assigned)
            numbers = [counts[arm.condition] for arm in block.arms]
            assert max(numbers) - min(numbers) <= 1
        complete = assigned[: planned - planned % 4]
        assert set(
            Counter((a.arm.condition, b.arm.condition) for item in complete for a, b in zip(item.visits, item.visits[1:], strict=False)).values()
        ) <= {len(complete) // 4}


def test_rehashed_alterations_and_wrong_keys_are_rejected() -> None:
    study = build(fixture(), secret=SECRET)
    item = study.assignments[0].id
    body = study.packet(item)
    body["locales"] = ["xx-XX"]
    body["sha256"] = hashlib.sha256(independent_json({k: v for k, v in body.items() if k != "sha256"})).hexdigest()
    with pytest.raises(Refusal, match="STUDY_TAMPER"):
        study.verify_packet(item, canonical(body))
    wrong = build(study.protocol, secret="03" * 32)
    with pytest.raises(Refusal, match="STUDY_TAMPER"):
        study.verify_key(canonical(wrong.key()))
    with pytest.raises(Refusal, match="STUDY_TAMPER"):
        verify_custody(study, [], canonical(study.key()))


def test_protocol_refusals() -> None:
    data, bindings = input_data()
    with pytest.raises(Refusal, match="STUDY_AUTHORITY"):
        read_protocol(canonical(data), accepted=bindings, authorize=lambda _: False)
    with pytest.raises(Refusal, match="STUDY_LIVE_BLOCKED"):
        read_protocol(canonical({**data, "synthetic": False}), accepted=bindings, authorize=lambda _: True)
    with pytest.raises(Refusal, match="STUDY_DESIGN"):
        read_protocol(canonical({**data, "blocks": [data["blocks"][1]]}), accepted=bindings, authorize=lambda _: True)
    with pytest.raises(Refusal, match="STUDY_EXPOSURE"):
        read_protocol(canonical(data), accepted={}, authorize=lambda _: True)
    arm = data["blocks"][0]["arms"][0]
    original = bindings[arm["exposures"]["segment"]]
    other = ExposureBinding(replace(original.context, end=original.context.end - 1, device_profile="a" * 64))
    arm["exposures"]["segment"] = other.context.digest()
    with pytest.raises(Refusal, match=r"STUDY_EXPOSURE|STUDY_CONFOUND"):
        read_protocol(canonical(data), accepted={**bindings, other.context.digest(): other}, authorize=lambda _: True)


def test_consent_exact_order_incomplete_and_withdrawal() -> None:
    clock = FixtureClock()
    ledger = clock.make()
    first = enroll(ledger, 0)
    second = enroll(ledger, 1, evaluate=False)
    assert second == enroll(ledger, 1)
    with pytest.raises(Refusal, match="STUDY_DUPLICATE"):
        ledger.enroll(second, canonical(ledger.study.packet(second)), subject="synthetic-00000000", locale="en-GB", choices=choices())
    third = ledger.study.assignments[2].id
    with pytest.raises(Refusal, match="STUDY_ELIGIBILITY"):
        ledger.enroll(third, canonical(ledger.study.packet(third)), subject="synthetic-ineligible", locale="en-GB", choices=choices())
    a, b = ledger.study.assignment(first).visits[:2]
    base = a.arm.binding("baseline")
    with pytest.raises(Refusal, match="STUDY_SEQUENCE"):
        ledger.record(first, a.id, "segment", actual=a.arm.binding("segment"), readings=None)
    with pytest.raises(Refusal, match="STUDY_EXPOSURE"):
        ledger.record(first, a.id, "baseline", actual=ExposureBinding(replace(base.context, device_profile="a" * 64)), readings=None)
    ledger.record(first, a.id, "baseline", actual=base, readings=None)
    with pytest.raises(Refusal, match="AFFECT_VALUE"):
        ledger.record(first, a.id, "segment", actual=a.arm.binding("segment"), readings=[reading(ledger.study.protocol, 6)])
    ledger.record(first, a.id, "segment", actual=a.arm.binding("segment"), readings=[reading(ledger.study.protocol, 5)])
    ledger.record(first, a.id, "end", actual=a.arm.binding("end"), readings=[reading(ledger.study.protocol, 1)])
    with pytest.raises(Refusal, match="STUDY_BREAK"):
        ledger.record(first, b.id, "baseline", actual=b.arm.binding("baseline"), readings=None)
    ledger.stop(first)
    with pytest.raises(Refusal, match="STUDY_COHORT"):
        ledger.snapshot()
    clock.now = ledger.study.protocol.collect_until_ms
    cohort = ledger.snapshot()
    own = [row for row in cohort.rows if row.assignment.id == first]
    assert [row.status for row in own] == ["skipped", "answered", "answered", *(["stopped"] * 9)]
    assert {row.status for row in cohort.rows if row.assignment.id == second} == {"unavailable"}
    assert ledger.snapshot() is cohort
    ledger.withdraw(first)
    with pytest.raises(Refusal, match="STUDY_INVALIDATED"):
        ledger.require_current(cohort.lease)
    with pytest.raises(Refusal, match="STUDY_INVALIDATED"):
        ledger.snapshot()


def test_preseal_withdrawal_and_authority_revocation() -> None:
    clock = FixtureClock()
    ledger = clock.make()
    first = enroll(ledger, 0)
    enroll(ledger, 1)
    a = ledger.study.assignment(first).visits[0]
    ledger.record(first, a.id, "baseline", actual=a.arm.binding("baseline"), readings=[reading(ledger.study.protocol, 3)])
    ledger.withdraw(first)
    clock.now = ledger.study.protocol.collect_until_ms
    assert ledger.snapshot().withdrawn == 1
    assert len(ledger.snapshot().rows) == 12
    clock.authorized = False
    with pytest.raises(Refusal, match="STUDY_AUTHORITY"):
        ledger.snapshot()
