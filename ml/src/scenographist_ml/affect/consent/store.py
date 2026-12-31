"""Project-local test store for synthetic feedback and downstream invalidation."""

import re
import secrets
from collections.abc import Callable, Iterable
from dataclasses import dataclass
from fractions import Fraction
from threading import RLock
from typing import Literal

from ...canonical import MAX_SAFE_INTEGER, digest_of, sha256_hex
from ...errors import Refusal, need
from ..schema import EvidenceRef, ExperienceRating, read_record
from ..schema.wire import HEX, token
from .contract import (
    MAX_SESSION_MS,
    MIN_COHORT,
    PURPOSES,
    Audit,
    AuthorizeUse,
    Credentials,
    Deletion,
    FeedbackPacket,
    Purpose,
    Report,
    Submission,
    VerifyPacket,
    read_choices,
)

_SECRET = re.compile(r"[0-9a-f]{64}")
_INVITATION = re.compile(r"[0-9a-f]{32}")
_LIMIT = 10_000


@dataclass(slots=True)
class _Grant:
    participant_id: str
    response_id: str
    packet: FeedbackPacket
    purposes: frozenset[Purpose]
    expires_ms: int
    answer: ExperienceRating | None = None


@dataclass(frozen=True, slots=True)
class _Artifact:
    packet: FeedbackPacket
    purpose: Purpose
    sources: frozenset[str]


class FeedbackStore:
    """One trusted project adapter, with no identity lookup, persistence or raw export port."""

    def __init__(
        self,
        project_id: str,
        *,
        clock_ms: Callable[[], int],
        verify_packet: VerifyPacket,
        authorize_use: AuthorizeUse,
        entropy: Callable[[int], str] = secrets.token_hex,
    ) -> None:
        self._project = token(project_id)
        self._clock = clock_ms
        self._verify = verify_packet
        self._authorize = authorize_use
        self._entropy = entropy
        self._lock = RLock()
        self._last = 0
        self._grants: dict[str, _Grant] = {}
        self._issued: set[str] = set()
        self._invitations: dict[str, int] = {}
        self._packets: dict[str, FeedbackPacket] = {}
        self._packet_ids: dict[str, str] = {}
        self._reported_packets: set[str] = set()
        self._revoked_packets: set[str] = set()
        self._reports: dict[str, Report] = {}
        self._artifacts: dict[str, _Artifact] = {}
        self._used_artifacts: set[str] = set()
        self._deletions: dict[str, Deletion] = {}
        self._audit: list[Audit] = []

    def _time(self) -> int:
        at = self._clock()
        need(type(at) is int and self._last <= at <= MAX_SAFE_INTEGER, "CONSENT_CLOCK", "invalid or regressed clock")
        self._last = at
        return at

    def _record(self, action: str, count: int = 1) -> None:
        if count:
            self._audit.append(Audit(action, count))

    def _scope(self, project_id: str) -> None:
        need(project_id == self._project, "CONSENT_SCOPE", "another project")

    def _packet_current(self, packet: FeedbackPacket, at: int) -> bool:
        if at >= packet.retain_until_ms or packet.digest() in self._revoked_packets:
            return False
        try:
            return self._verify(packet) is True
        except (OSError, Refusal):
            return False

    def _use_current(self, purpose: Purpose) -> bool:
        try:
            return purpose in PURPOSES and self._authorize(self._project, purpose) is True
        except (OSError, Refusal):
            return False

    def _new_id(self, prefix: str) -> str:
        return f"{prefix}-{token(self._entropy(16), _INVITATION)}"

    def opt_in(self, packet: FeedbackPacket, invitation: str, raw_choices: bytes | str) -> Credentials | None:
        """The verified adapter supplies a one-use anonymous invitation. Decline stores nothing."""
        self._scope(packet.project_id)
        purposes = read_choices(raw_choices)
        if not purposes:
            return None
        digest = packet.digest()
        invite = digest_of([digest, token(invitation, _INVITATION)])
        with self._lock:
            at = self._time()
            self._sweep(at)
            need(
                at < packet.collect_until_ms and self._packet_current(packet, at) and self._use_current("evaluation"),
                "CONSENT_PACKET",
                "the packet is not open",
            )
            need(self._packet_ids.get(packet.id, digest) == digest, "CONSENT_PACKET", "a packet ID cannot be rebound")
            need(invite not in self._invitations, "CONSENT_DUPLICATE", "the invitation was already used")
            need(len(self._issued) <= 3 * (_LIMIT - 1), "CONSENT_LIMIT", "the test ledger has reached capacity")
            participant, response = self._new_id("participant"), self._new_id("response")
            secret = token(self._entropy(32), _SECRET)
            key = sha256_hex(secret)
            marks = (sha256_hex(participant), sha256_hex(response), key)
            need(not self._issued.intersection(marks), "CONSENT_DUPLICATE", "credential collision")
            expiry = min(packet.collect_until_ms, at + MAX_SESSION_MS)
            self._issued.update(marks)
            self._grants[key] = _Grant(participant, response, packet, purposes, expiry)
            self._packets[digest] = packet
            self._packet_ids[packet.id] = digest
            self._invitations[invite] = packet.collect_until_ms
            self._record("opt-in")
            return Credentials(participant, response, secret, expiry)

    def _grant_key(self, credentials: Credentials) -> str:
        return sha256_hex(token(credentials.secret, _SECRET))

    def _grant(self, key: str, credentials: Credentials) -> _Grant:
        grant = self._grants.get(key)
        if grant is None or (grant.participant_id, grant.response_id) != (credentials.participant_id, credentials.response_id):
            raise Refusal("CONSENT_ACCESS", "feedback authorization is unavailable")
        return grant

    def submit(self, project_id: str, credentials: Credentials, raw: bytes | str) -> Submission:
        self._scope(project_id)
        with self._lock:
            at = self._time()
            self._sweep(at)
            grant = self._grant(self._grant_key(credentials), credentials)
            need(
                at < grant.expires_ms
                and self._packet_current(grant.packet, at)
                and "evaluation" in grant.purposes
                and self._use_current("evaluation"),
                "CONSENT_ACCESS",
                "feedback authorization is stale",
            )

            def authorize(ref: EvidenceRef, kind: str, digest: str) -> bool:
                source = ref.source
                return (
                    kind == ExperienceRating.kind
                    and ref.kind == "visitor-report"
                    and ref.id == "response"
                    and source.record == "synthetic-feedback"
                    and source.id == grant.response_id
                    and source.digest == digest
                    and source.pointer == ""
                )

            answer = read_record(raw, binding=grant.packet.binding, authorize_evidence=authorize)
            if not isinstance(answer, ExperienceRating) or answer.id != grant.response_id or len(answer.evidence) != 1:
                raise Refusal("CONSENT_FEEDBACK", "expected the allocated structured visitor response")
            locale = grant.packet.locale
            need((answer.locale.original, answer.locale.display) == (locale, locale), "CONSENT_FEEDBACK", "another response locale")
            scales = {prompt.construct: prompt.scale for prompt in grant.packet.prompts}
            present = False
            for reading in answer.readings:
                need(
                    reading.construct in scales and scales[reading.construct] == reading.scale,
                    "CONSENT_FEEDBACK",
                    "another questionnaire prompt or scale",
                )
                need(
                    reading.state == "present" or (reading.state, reading.reason) == ("missing", "opt-out"),
                    "CONSENT_FEEDBACK",
                    "feedback may be answered or skipped",
                )
                need(
                    not isinstance(reading.value, tuple) or not any(value.startswith("custom:") for value in reading.value),
                    "CONSENT_FEEDBACK",
                    "free text and custom terms are disabled",
                )
                present |= reading.state == "present"
            need(present, "CONSENT_FEEDBACK", "a skipped questionnaire creates no response")
            finished_at = self._time()
            need(
                self._grants.get(self._grant_key(credentials)) is grant
                and finished_at < grant.expires_ms
                and self._packet_current(grant.packet, finished_at)
                and self._use_current("evaluation"),
                "CONSENT_ACCESS",
                "feedback authorization changed during submission",
            )
            digest = answer.digest()
            if grant.answer is not None:
                need(grant.answer.digest() == digest, "CONSENT_DUPLICATE", "the allocated response was already used")
                return Submission(grant.response_id, digest)
            grant.answer = answer
            self._record("submitted")
            return Submission(grant.response_id, digest)

    def withdraw(self, project_id: str, credentials: Credentials) -> None:
        """A holder may withdraw after the submission deadline, until retention deletes the grant."""
        self._scope(project_id)
        with self._lock:
            self._sweep(self._time())
            key = self._grant_key(credentials)
            grant = self._grant(key, credentials)
            del self._grants[key]
            self._remove_artifacts(grant.response_id, "withdrawal")
            self._record("withdrawn")

    def revoke_packet(self, project_id: str, packet_digest: str) -> None:
        """The trusted source-revocation adapter stops all uses of the named packet permanently."""
        self._scope(project_id)
        with self._lock:
            digest = token(packet_digest, HEX)
            if digest in self._revoked_packets:
                return
            need(len(self._revoked_packets) < _LIMIT, "CONSENT_LIMIT", "too many packet revocations")
            self._revoked_packets.add(digest)
            retired = [key for key, grant in self._grants.items() if grant.packet.digest() == digest]
            for key in retired:
                self._remove_artifacts(self._grants.pop(key).response_id, "policy")
            self._record("packet-revoked", len(retired))

    def _invalidate(self, artifact_id: str, cause: Deletion) -> None:
        del self._artifacts[artifact_id]
        self._reports.pop(artifact_id, None)
        self._deletions[artifact_id] = cause
        self._record("invalidated")

    def _remove_artifacts(self, response_id: str, cause: Literal["withdrawal", "retention", "policy"]) -> None:
        for key in [key for key, artifact in self._artifacts.items() if response_id in artifact.sources]:
            self._invalidate(key, Deletion(key, cause))

    def _sweep(self, at: int) -> None:
        retired = [key for key, grant in self._grants.items() if at >= grant.packet.retain_until_ms]
        for key in retired:
            self._remove_artifacts(self._grants.pop(key).response_id, "retention")
        self._record("expired", len(retired))
        for invite in [key for key, end in self._invitations.items() if end <= at]:
            del self._invitations[invite]
        for digest in [key for key, packet in self._packets.items() if at >= packet.retain_until_ms]:
            del self._packets[digest]
        for key, artifact in tuple(self._artifacts.items()):
            if not self._packet_current(artifact.packet, at) or not self._use_current(artifact.purpose):
                self._invalidate(key, Deletion(key, "policy"))

    def sweep(self, project_id: str) -> None:
        self._scope(project_id)
        with self._lock:
            self._sweep(self._time())

    def _packet(self, digest: str, at: int, purpose: Purpose) -> FeedbackPacket:
        packet = self._packets.get(token(digest, HEX))
        if packet is None or not self._packet_current(packet, at) or not self._use_current(purpose):
            raise Refusal("CONSENT_USE", "packet or requested use is unavailable")
        return packet

    def _eligible(self, packet: FeedbackPacket, purpose: Purpose) -> dict[str, ExperienceRating]:
        return {
            grant.response_id: grant.answer
            for grant in self._grants.values()
            if grant.packet == packet and purpose in grant.purposes and grant.answer is not None
        }

    def eligible_sources(self, project_id: str, packet_digest: str, purpose: Purpose) -> tuple[str, ...]:
        """Trusted purpose-checked lineage for sessions 06, 09 and 10. Returns no answers."""
        self._scope(project_id)
        with self._lock:
            at = self._time()
            self._sweep(at)
            packet = self._packet(packet_digest, at, purpose)
            sources = tuple(sorted(self._eligible(packet, purpose)))
            self._record(f"lineage-{purpose}", len(sources))
            return sources

    def _register(self, key: str, artifact: _Artifact) -> None:
        token(key, HEX)
        need(key not in self._used_artifacts, "CONSENT_DUPLICATE", "an artifact ID cannot be reused")
        need(len(self._used_artifacts) < _LIMIT, "CONSENT_LIMIT", "too many test artifacts")
        self._used_artifacts.add(key)
        self._artifacts[key] = artifact
        self._record("derived")

    def register_artifact(self, project_id: str, packet_digest: str, purpose: Purpose, artifact_id: str, responses: Iterable[str]) -> None:
        """A trusted downstream adapter registers every input before any derived artifact is served."""
        self._scope(project_id)
        source_ids = frozenset(responses)
        with self._lock:
            at = self._time()
            self._sweep(at)
            packet = self._packet(packet_digest, at, purpose)
            need(source_ids and source_ids <= self._eligible(packet, purpose).keys(), "CONSENT_USE", "one or more sources lack that permission")
            self._register(artifact_id, _Artifact(packet, purpose, source_ids))

    def evaluation_report(self, project_id: str, packet_digest: str) -> Report:
        """One closed-cohort snapshot. A removed snapshot cannot be replaced with a smaller one."""
        self._scope(project_id)
        with self._lock:
            at = self._time()
            self._sweep(at)
            packet = self._packet(packet_digest, at, "evaluation")
            need(at >= packet.collect_until_ms, "CONSENT_COHORT", "collection has not closed")
            key = digest_of([packet_digest, "synthetic-evaluation-report"])
            if key in self._reports:
                return self._reports[key]
            need(packet_digest not in self._reported_packets, "CONSENT_INVALIDATED", "the only packet snapshot was withdrawn")
            eligible = self._eligible(packet, "evaluation")
            need(len(eligible) >= MIN_COHORT, "CONSENT_COHORT", "the cohort is too small")
            values: dict[str, list[Fraction]] = {prompt.construct: [] for prompt in packet.prompts}
            for answer in eligible.values():
                for reading in answer.readings:
                    if isinstance(reading.value, Fraction):
                        values[reading.construct].append(reading.value)
            means = tuple(
                sorted((construct, sum(points, Fraction()) / len(points)) for construct, points in values.items() if len(points) >= MIN_COHORT)
            )
            report = Report(key, packet.binding.context.digest(), len(eligible), 0, means)
            self._register(key, _Artifact(packet, "evaluation", frozenset(eligible)))
            self._reports[key] = report
            self._reported_packets.add(packet_digest)
            return report

    def artifact_live(self, project_id: str, artifact_id: str) -> bool:
        self._scope(project_id)
        with self._lock:
            self._sweep(self._time())
            return artifact_id in self._artifacts

    def pending_deletions(self, project_id: str) -> tuple[Deletion, ...]:
        self._scope(project_id)
        with self._lock:
            self._sweep(self._time())
            return tuple(self._deletions[key] for key in sorted(self._deletions))

    def acknowledge_deletion(self, project_id: str, artifact_id: str) -> None:
        self._scope(project_id)
        with self._lock:
            if self._deletions.pop(artifact_id, None) is not None:
                self._record("deletion-acknowledged")

    def audit(self, project_id: str) -> tuple[Audit, ...]:
        self._scope(project_id)
        with self._lock:
            self._sweep(self._time())
            return tuple(self._audit)
