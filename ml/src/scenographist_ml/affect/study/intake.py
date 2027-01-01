"""Voluntary synthetic intake. Keep this ledger and its closed cohort inside the trusted analyst."""

import re
import secrets
from collections.abc import Callable, Sequence
from dataclasses import dataclass, field
from threading import RLock

from ...canonical import MAX_SAFE_INTEGER, canonical, digest_of
from ...dimensions.schema.model import Source
from ...errors import Refusal, need
from ..consent import Credentials, FeedbackPacket, FeedbackStore, read_choices
from ..consent.contract import SCHEMA as CONSENT_SCHEMA
from ..schema import EvidenceRef, ExperienceRating, ExposureBinding, Reading
from ..schema.records import Locale
from ..schema.wire import HEX, token
from .packets import Assignment, Study, Visit
from .protocol import AuthorizeProtocol

_SUBJECT = re.compile(r"synthetic-[a-z0-9]{8,40}")
type Eligibility = Callable[[Assignment, str, str, int], bool]


@dataclass(frozen=True, slots=True)
class Result:
    """One position and occasion in the originally assigned sequence."""

    subject: str = field(repr=False)
    assignment: Assignment = field(repr=False)
    position: int
    visit: Visit
    occasion: str
    locale: str
    status: str
    answer: ExperienceRating | None = field(repr=False)


@dataclass(frozen=True, slots=True)
class Cohort:
    """Internal snapshot. Never serialize this or its response digests."""

    rows: tuple[Result, ...] = field(repr=False)
    withdrawn: int
    unallocated: int
    lease: object = field(default_factory=object, repr=False, compare=False)


@dataclass(frozen=True, slots=True)
class _Recorded:
    packet: FeedbackPacket
    credentials: Credentials = field(repr=False)
    rating: ExperienceRating = field(repr=False)


@dataclass(slots=True)
class _Session:
    assignment: Assignment
    subject: str
    locale: str
    choices: str = field(repr=False)
    answers: list[_Recorded | None] = field(default_factory=list, repr=False)
    break_until: int = 0
    stopped: bool = False


def _schedule(assignment: Assignment) -> tuple[tuple[int, Visit, str, ExposureBinding], ...]:
    return tuple(
        (position, visit, occasion, binding) for position, visit in enumerate(assignment.visits, 1) for occasion, binding in visit.arm.exposures
    )


class StudyLedger:
    """One project, one frozen synthetic cohort, and a single closed snapshot."""

    def __init__(
        self,
        study: Study,
        *,
        clock_ms: Callable[[], int],
        authorize: AuthorizeProtocol,
        eligible: Eligibility,
    ) -> None:
        self.study = study
        self._clock = clock_ms
        self._authorize = authorize
        self._eligible = eligible
        self._lock = RLock()
        self._last = 0
        self._sessions: dict[str, _Session] = {}
        self._subjects: set[str] = set()
        self._allocated: set[str] = set()
        self._withdrawn = 0
        self._snapshot: Cohort | None = None
        self._invalidated = False
        p = self.study.protocol
        self._require_authority()
        protocol_digest = p.digest()
        presentations = {
            (binding.context.digest(), occasion): binding for block in p.blocks for arm in block.arms for occasion, binding in arm.exposures
        }
        self._packets = {
            (digest, occasion, locale): FeedbackPacket(
                digest_of([protocol_digest, digest, occasion, locale]),
                binding,
                p.collect_until_ms,
                p.retain_until_ms,
                locale,
                p.prompts,
            )
            for (digest, occasion), binding in presentations.items()
            for locale in p.locales
        }
        self._packet_digests = frozenset(packet.digest() for packet in self._packets.values())
        self._store = FeedbackStore(
            p.project_id,
            clock_ms=self._time,
            verify_packet=lambda packet: self._active_authority() and packet.digest() in self._packet_digests,
            authorize_use=lambda _project, purpose: purpose == "evaluation" and self._active_authority(),
        )

    def _active_authority(self) -> bool:
        try:
            return self._authorize(self.study.protocol) is True
        except (OSError, Refusal):
            return False

    def _require_authority(self) -> None:
        need(self._active_authority(), "STUDY_AUTHORITY", "the synthetic protocol is no longer authorized")

    def _time(self) -> int:
        now = self._clock()
        need(type(now) is int and self._last <= now <= MAX_SAFE_INTEGER, "STUDY_CLOCK", "clock regressed or is invalid")
        self._last = now
        return now

    def enroll(
        self,
        assignment_id: str,
        packet: bytes | str,
        *,
        subject: str,
        locale: str,
        choices: bytes | str,
    ) -> bool:
        """A trusted eligibility callback vouches for one adult synthetic subject and permitted locale."""
        assignment = self.study.assignment(assignment_id)
        self.study.verify_packet(assignment.id, packet)
        opts = read_choices(choices)
        if "evaluation" not in opts:
            return False
        subject = token(subject, _SUBJECT)
        mark = digest_of([self.study.protocol.digest(), subject])
        with self._lock:
            self._require_authority()
            p = self.study.protocol
            need(
                self._time() < p.collect_until_ms and locale in p.locales and self._eligible(assignment, subject, locale, p.min_age) is True,
                "STUDY_ELIGIBILITY",
                "the invitation or locale is unavailable",
            )
            need(mark not in self._subjects and assignment.id not in self._allocated, "STUDY_DUPLICATE", "subject or assignment already allocated")
            self._subjects.add(mark)
            self._allocated.add(assignment.id)
            self._sessions[assignment.id] = _Session(
                assignment, mark, locale, canonical({"schema": CONSENT_SCHEMA, "evaluation": True, "research": False, "training": False})
            )
            return True

    def _session(self, id: str) -> _Session:
        session = self._sessions.get(token(id, HEX))
        if session is None:
            raise Refusal("STUDY_ASSIGNMENT", "no active enrollment")
        return session

    def record(
        self,
        assignment_id: str,
        visit_id: str,
        occasion: str,
        *,
        actual: ExposureBinding,
        readings: Sequence[Reading] | None,
    ) -> None:
        """Admit an exact exposure through the existing consent store, or record a voluntary skip."""
        with self._lock:
            self._require_authority()
            at = self._time()
            p = self.study.protocol
            session = self._session(assignment_id)
            steps = _schedule(session.assignment)
            i = len(session.answers)
            need(not session.stopped and i < len(steps) and at < p.collect_until_ms, "STUDY_SEQUENCE", "the visit is stopped, finished or closed")
            position, visit, expected_occasion, expected = steps[i]
            need((visit_id, occasion) == (visit.id, expected_occasion), "STUDY_SEQUENCE", "unexpected visit order or occasion")
            need(actual == expected, "STUDY_EXPOSURE", "the presentation does not match the frozen occasion")
            need(at >= session.break_until, "STUDY_BREAK", "the washout has not elapsed")
            session.answers.append(None if readings is None else self._submit(session, expected, occasion, readings))
            if i + 1 < len(steps) and steps[i + 1][0] != position:
                session.break_until = at + p.break_ms

    def _submit(self, session: _Session, binding: ExposureBinding, occasion: str, readings: Sequence[Reading]) -> _Recorded:
        need(1 <= len(readings) <= len(self.study.protocol.prompts), "STUDY_FEEDBACK", "supply bounded structured readings or skip")
        packet = self._packets[(binding.context.digest(), occasion, session.locale)]
        credentials = self._store.opt_in(packet, secrets.token_hex(16), session.choices)
        if credentials is None:
            raise Refusal("STUDY_FEEDBACK", "voluntary evaluation authorization is unavailable")
        answer = ExperienceRating(credentials.response_id, binding.context, Locale(session.locale, session.locale, None), tuple(readings), ())
        response = ExperienceRating(
            answer.id, answer.exposure, answer.locale, answer.readings,
            (EvidenceRef("response", "visitor-report", packet.project_id, binding.context.digest(),
                         Source("synthetic-feedback", answer.id, answer.content_digest(), "")),),
        )  # fmt: skip
        try:
            admitted = self._store.submit(packet.project_id, credentials, canonical(response.to_json()))
            need(admitted.digest == response.digest(), "STUDY_FEEDBACK", "the canonical submission changed")
        except Refusal:
            self._store.withdraw(packet.project_id, credentials)
            raise
        return _Recorded(packet, credentials, response)

    def stop(self, assignment_id: str) -> None:
        """Stopping preserves earlier voluntary answers. Withdrawal deletes them."""
        with self._lock:
            self._session(assignment_id).stopped = True

    def withdraw(self, assignment_id: str) -> None:
        with self._lock:
            session = self._session(assignment_id)
            del self._sessions[session.assignment.id]
            self._withdrawn += 1
            if self._snapshot is not None:
                self._snapshot = None
                self._invalidated = True
            for result in session.answers:
                if result is None:
                    continue
                try:
                    self._store.withdraw(result.packet.project_id, result.credentials)
                except Refusal as fault:
                    if fault.code != "CONSENT_ACCESS":
                        raise

    def _require_closed(self) -> None:
        p = self.study.protocol
        at = self._time()
        if at >= p.retain_until_ms:
            self._snapshot = None
            self._invalidated = True
            self._sessions.clear()
            self._store.sweep(p.project_id)
        self._require_authority()
        need(p.collect_until_ms <= at < p.retain_until_ms, "STUDY_COHORT", "collection must be closed and retention live")
        need(not self._invalidated, "STUDY_INVALIDATED", "the closed cohort is no longer available")

    def snapshot(self) -> Cohort:
        """Freeze authorized source rows once. Return only to the scoped in-process analyst."""
        with self._lock:
            self._require_closed()
            if self._snapshot is not None:
                return self._snapshot
            authority: dict[str, frozenset[str]] = {}
            rows = []
            for id in sorted(self._sessions):
                session = self._sessions[id]
                for i, (position, visit, occasion, _) in enumerate(_schedule(session.assignment)):
                    saved = session.answers[i] if i < len(session.answers) else None
                    status = "skipped" if i < len(session.answers) else ("stopped" if session.stopped else "unavailable")
                    answer = None
                    if saved is not None:
                        packet = saved.packet
                        digest = packet.digest()
                        if digest not in authority:
                            authority[digest] = frozenset(self._store.eligible_sources(packet.project_id, digest, "evaluation"))
                        need(saved.rating.id in authority[digest], "STUDY_AUTHORITY", "a voluntary submission is no longer authorized")
                        answer = saved.rating
                        status = "answered"
                    rows.append(Result(session.subject, session.assignment, position, visit, occasion, session.locale, status, answer))
            self._require_closed()
            snapshot = Cohort(tuple(rows), self._withdrawn, len(self.study.assignments) - len(self._allocated))
            self._snapshot = snapshot
            return snapshot

    def require_current(self, lease: object) -> None:
        """Recheck rights and withdrawal against the same snapshot at derived report release."""
        with self._lock:
            self._require_closed()
            need(self._snapshot is not None and self._snapshot.lease is lease, "STUDY_INVALIDATED", "the cohort is unavailable")
