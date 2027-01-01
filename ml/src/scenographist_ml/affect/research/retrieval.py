"""The caller owns policy, the review register and the handoff back to the project."""

from collections import Counter
from collections.abc import Callable
from dataclasses import dataclass
from typing import Literal

from ...canonical import MAX_SAFE_INTEGER
from ...errors import Refusal, need
from ...ingest.projection import Item, read_projection
from .records import Evidence, Interval, Scope, read_record


@dataclass(frozen=True, slots=True)
class Review:
    """Current full-text and rights decision from a trusted source, separate from the claim body.

    Keys for looking it up are the project and the projection item's subject. A review of a
    different row, citation, or digest cannot be used. `rights_decision` names the operator's
    rights record for this exact claim. A withdrawal removes this review from the lookup.
    """

    claim_sha256: str
    source_sha256: str
    reviewer: str
    rights_decision: str
    reviewed_at_ms: int
    expires_at_ms: int


@dataclass(frozen=True, slots=True)
class Citation:
    """Private project result. Source documents, notes and raw projection text stay behind."""

    item_id: str
    reference: str
    revision: str
    methods_location: str | None
    result_location: str
    evidence_class: str
    design: str
    instrument: str | None
    sample_size: int | None
    sample_unit: str | None
    direction: str | None
    interval: Interval | None


@dataclass(frozen=True, slots=True)
class ResearchResult:
    status: Literal["available", "conflict", "no-applicable-evidence"]
    fixture: bool
    scope: Scope
    matches: tuple[Citation, ...]
    background: tuple[Citation, ...]
    conflicts: tuple[Citation, ...]
    counts: tuple[tuple[str, int], ...]


def _checked_review(item: Item, evidence: Evidence, review: Review | None, now: int) -> Review:
    if review is None:
        raise Refusal("REVIEW_MISSING", "no current review of this claim")
    need(
        review.claim_sha256 == item.text_sha256 and review.source_sha256 == evidence.source_sha256,
        "CITATION_MISMATCH",
        "the reviewed bytes do not match the claim or the source",
    )
    need(review.reviewer.strip() and review.rights_decision.strip(), "REVIEW_MISSING", "reviewer and recorded rights decision are required")
    need(
        type(review.reviewed_at_ms) is int
        and type(review.expires_at_ms) is int
        and 0 <= review.reviewed_at_ms <= now < review.expires_at_ms <= MAX_SAFE_INTEGER,
        "REVIEW_EXPIRED",
        "the review is not valid at this time",
    )
    return review


def _citation(item: Item, evidence: Evidence) -> Citation:
    study = evidence.study
    return Citation(
        item.id,
        evidence.reference,
        evidence.revision,
        evidence.methods_location,
        evidence.result_location,
        evidence.evidence_class,
        study.design,
        study.instrument,
        study.sample_size,
        study.sample_unit,
        evidence.direction,
        evidence.interval,
    )


def _conflicts(citations: list[Citation], disputed: set[str]) -> tuple[Citation, ...]:
    directions: dict[str, set[str]] = {}
    for citation in citations:
        if citation.instrument is not None and citation.direction in {"positive", "negative"}:
            directions.setdefault(citation.instrument, set()).add(citation.direction)
    opposed = {instrument for instrument, signs in directions.items() if len(signs) == 2}
    return tuple(c for c in citations if c.item_id in disputed or (c.instrument in opposed and c.direction in {"positive", "negative"}))


def retrieve(
    raw: bytes,
    question: Scope,
    *,
    project: str,
    clock_ms: Callable[[], int],
    is_live: Callable[[str, str], bool],
    review_for: Callable[[str, str], Review | None],
    fixture: bool = False,
) -> ResearchResult:
    """Retrieve for one exact population, context and comparator, under the `cite` grant only.

    `is_live(project, digest)` must consult the existing projection gate, not trust a digest from
    a request. `review_for(project, subject)` reads current vetted records. Both ports fail closed.
    This call stores no projection or derived results, and no content is dispatched to a model.
    The transport must recheck the projection gate at delivery, as it would for any worker result.
    """
    projection = read_projection(raw, project=project, use="cite", now_ms=clock_ms())
    need(projection.fixture == fixture, "PROJECTION_SCOPE", "fixture and real research must be kept separate")

    def check_live() -> int:
        now = clock_ms()
        need(projection.issued_at <= now < projection.expires_at, "RIGHTS_EXPIRED", "the projection is no longer current")
        # A digest checks integrity. Only the trusted gate can say whether these bytes may still be used.
        need(is_live(project, projection.digest) is True, "ACCESS_WITHDRAWN", "the projection gate did not authorize this request")
        return now

    now = check_live()
    counts: Counter[str] = Counter()
    matches: list[Citation] = []
    background: list[Citation] = []
    disputed: set[str] = set()
    reviews: list[tuple[Item, Evidence, Review]] = []
    for item in projection.items:
        if item.kind != "claim":
            counts["NOT_A_CLAIM"] += 1
            continue
        try:
            evidence = read_record(item.text, fixture=fixture)
            need(item.license and evidence.rights.permits_retrieval, "RIGHTS_UNRESOLVED", "a required rights decision is absent, denied or withdrawn")
            review = _checked_review(item, evidence, review_for(project, item.subject), now)
        except Refusal as error:
            counts[error.code] += 1
            continue
        reviews.append((item, evidence, review))
        if evidence.scope != question:
            counts["OUT_OF_SCOPE"] += 1
            continue
        citation = _citation(item, evidence)
        if item.conflict_group is not None:
            disputed.add(item.id)
        if evidence.evidence_class in {"causal", "correlational"} or item.id in disputed:
            matches.append(citation)
        else:
            background.append(citation)
    matches.sort(key=lambda citation: (citation.reference, citation.item_id))
    background.sort(key=lambda citation: (citation.reference, citation.item_id))
    conflicts = _conflicts(matches, disputed)
    # Recheck reviews as well as policy, including those used only to count out-of-scope records.
    for item, evidence, review in reviews:
        current = review_for(project, item.subject)
        need(current == review, "ACCESS_WITHDRAWN", "a review changed during retrieval")
        _checked_review(item, evidence, current, clock_ms())
    check_live()
    if conflicts:
        return ResearchResult("conflict", fixture, question, (), tuple(background), conflicts, tuple(sorted(counts.items())))
    return ResearchResult(
        "available" if matches else "no-applicable-evidence", fixture, question, tuple(matches), tuple(background), (), tuple(sorted(counts.items()))
    )
