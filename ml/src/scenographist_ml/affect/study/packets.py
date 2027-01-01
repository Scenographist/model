"""Counterbalanced schedules and a private key compatible with blind preference custody."""

import hmac
from collections.abc import Mapping, Sequence
from dataclasses import dataclass, field
from pathlib import Path
from types import MappingProxyType

from ...canonical import Json, canonical, digest_of, parse_json
from ...errors import Refusal, need
from ...evaluation.preferences import new_secret
from ...evaluation.preferences import write as write_blind_artifacts
from ..schema.wire import HEX, token
from .protocol import Arm, Block, Protocol

PACKET = "scenographist-model.affect-study-packet/v1"
KEY = "scenographist-model.affect-study-key/v1"


def _blind(secret: bytes, purpose: str, *parts: str) -> str:
    return hmac.digest(secret, canonical([purpose, *parts]).encode(), "sha256").hex()


def williams(n: int) -> tuple[tuple[int, ...], ...]:
    """Full Williams cycle. Odd arm counts include the reversed cycle."""
    need(type(n) is int and 3 <= n <= 6, "STUDY_DESIGN", "the cycle supports three to six arms")
    base = tuple(i // 2 + 1 if i % 2 else (-i // 2) % n for i in range(n))
    rows = tuple(tuple((arm + i) % n for arm in base) for i in range(n))
    return rows if n % 2 == 0 else (*rows, *(tuple(reversed(row)) for row in rows))


@dataclass(frozen=True, slots=True)
class Visit:
    id: str
    arm: Arm


@dataclass(frozen=True, slots=True)
class Assignment:
    id: str
    block: Block
    visits: tuple[Visit, ...]

    def packet(self, protocol: Protocol) -> dict[str, Json]:
        return {
            "schema": PACKET, "synthetic": True, "assignment": self.id, "instrument": protocol.instrument.to_json(),
            "locales": protocol.locales, "breakMs": protocol.break_ms, "canSkip": True, "canStop": True,
            "prompts": [p.to_json() for p in protocol.prompts],
            "accessibility": {"modality": self.block.modality, "desktopAlternativeAvailable": any(
                block.fallback_for == self.block.id for block in protocol.blocks
            )},
            "visits": [{"id": visit.id, "occasions": [name for name, _ in visit.arm.exposures]} for visit in self.visits],
        }  # fmt: skip


@dataclass(frozen=True, slots=True)
class Study:
    protocol: Protocol
    assignments: tuple[Assignment, ...]
    _assignment_by_id: Mapping[str, Assignment] = field(repr=False)

    def assignment(self, id: str) -> Assignment:
        result = self._assignment_by_id.get(token(id, HEX))
        if result is None:
            raise Refusal("STUDY_ASSIGNMENT", "unknown study assignment")
        return result

    def packet(self, id: str) -> dict[str, Json]:
        public = self.assignment(id).packet(self.protocol)
        return {**public, "sha256": digest_of(public)}

    def key(self) -> dict[str, Json]:
        body: dict[str, Json] = {
            "schema": KEY, "protocolSha256": self.protocol.digest(), "synthetic": True,
            "assignments": [
                {"id": a.id, "block": a.block.id, "family": a.block.family, "packetSha256": self.packet(a.id)["sha256"], "visits": [
                    {"id": v.id, **v.arm.wire()} for v in a.visits
                ]}
                for a in self.assignments
            ],
        }  # fmt: skip
        return {**body, "sha256": digest_of(body)}

    def verify_packet(self, id: str, raw: bytes | str) -> None:
        need(canonical(parse_json(raw, 32 * 1024)) == canonical(self.packet(id)), "STUDY_TAMPER", "the packet differs from the frozen assignment")

    def verify_key(self, raw: bytes | str) -> None:
        need(canonical(parse_json(raw, 8 * 1024 * 1024)) == canonical(self.key()), "STUDY_TAMPER", "the key differs from the frozen allocation")


def build(protocol: Protocol, *, secret: str) -> Study:
    """Deterministic block randomization. Keep the seed with the private key custodian."""
    key = bytes.fromhex(token(secret, HEX))
    protocol_id = protocol.digest()
    assignments = []
    for block in protocol.blocks:
        cycle = williams(len(block.arms))
        for start in range(0, block.planned, len(cycle)):
            label = str(start // len(cycle))
            arms = sorted(block.arms, key=lambda arm: _blind(key, "arm", protocol_id, block.id, label, arm.condition))
            rows = [
                row
                for offset in range(0, len(cycle), len(arms))
                for row in sorted(range(offset, offset + len(arms)), key=lambda r: _blind(key, "row", protocol_id, block.id, label, str(r)))
            ]
            for slot, row in enumerate(rows[: block.planned - start], start):
                id = _blind(key, "assignment", protocol_id, block.id, str(slot))
                visits = tuple(Visit(_blind(key, "visit", id, str(position)), arms[index]) for position, index in enumerate(cycle[row]))
                assignments.append(Assignment(id, block, visits))
    result = tuple(assignments)
    return Study(protocol, result, MappingProxyType({a.id: a for a in result}))


def write_packet(study: Study, assignment: str, packets: Path, keys: Path) -> None:
    """Reuse the existing split custody writer. The full key belongs only to the custodian."""
    write_blind_artifacts(study.packet(assignment), study.key(), packets, keys)


def verify_custody(study: Study, packets: Sequence[tuple[str, bytes | str]], key: bytes | str) -> None:
    """Verify a complete exported allocation against its independent frozen source."""
    need(len(packets) == len(study.assignments) and len({id for id, _ in packets}) == len(packets), "STUDY_TAMPER", "packets are missing or repeated")
    study.verify_key(key)
    for id, packet in packets:
        study.verify_packet(id, packet)


__all__ = ["Study", "build", "new_secret", "verify_custody", "williams", "write_packet"]
