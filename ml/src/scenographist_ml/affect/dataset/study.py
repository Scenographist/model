"""Read metadata only from closed, purpose-checked #545 synthetic study cohorts."""

from collections.abc import Callable, Mapping
from dataclasses import dataclass, field

from ...canonical import digest_of
from ...errors import need
from ..schema.wire import HEX, token
from ..study import StudyLedger
from .catalogue import Entry
from .split import Trace

# One custodian mapping across studies, rather than comparing independent study-local pseudonyms.
type ParticipantGrouping = Callable[[str, str], str]


@dataclass(frozen=True, slots=True)
class StudySource:
    ledger: StudyLedger = field(repr=False)
    participant_group: ParticipantGrouping = field(repr=False)


@dataclass(frozen=True, slots=True)
class ConsentLease:
    ledger: StudyLedger = field(repr=False)
    lease: object = field(repr=False)

    def check(self) -> None:
        self.ledger.require_current(self.lease)


def admit_feedback(
    source: StudySource,
    approved: Mapping[str, Entry],
    *,
    project: str,
    purpose: str,
) -> tuple[tuple[Trace, ...], ConsentLease]:
    ledger = source.ledger
    protocol = ledger.study.protocol
    need(purpose == "evaluation" and protocol.project_id == project, "DATASET_CONSENT", "this study only serves evaluation in its own project")
    cohort = ledger.snapshot()
    protocol_digest = protocol.digest()
    grouped: dict[str, str] = {}
    traces = []
    for row in cohort.rows:
        answer = row.answer
        if row.status != "answered" or answer is None:
            continue
        binding = row.visit.arm.binding(row.occasion)
        e = approved.get(binding.context.digest())
        if e is None:
            # The catalogue has no active rights over this exposure.
            continue
        need(
            answer.exposure == e.exposure and answer.locale.original == row.locale and row.locale in protocol.locales,
            "DATASET_POISON",
            "feedback was rebound to a different study exposure or locale",
        )
        if row.subject not in grouped:
            grouped[row.subject] = token(source.participant_group(protocol_digest, row.subject), HEX)
        subject = grouped[row.subject]
        trace_id = digest_of([protocol_digest, subject, e.id, row.occasion, row.position])
        traces.append(Trace(trace_id, e.id, subject, row.locale, protocol_digest, row.occasion))
    guard = ConsentLease(ledger, cohort.lease)
    guard.check()
    return tuple(traces), guard
