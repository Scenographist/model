"""From a frozen task to an ordered list of proposals, or to a reason for having none.

The gate comes first and the scorer second. A scorer, hand-written or learned,
only sees candidates that passed every hard check, so no score can bring back one
that failed. The answer is a proposal: it names operations that somebody else may
apply, and says so in every response.
"""

from collections.abc import Callable, Mapping, Sequence
from dataclasses import dataclass, field
from typing import Literal

from ..canonical import Json, digest_of
from ..data.candidates import Candidate, conflicts
from ..data.features import wish_misses
from ..data.scene import Witness
from ..data.schema import MAX_CANDIDATES, Task, Verdict, judge, open_questions
from ..errors import Refusal, need
from .score import Scorer, finite

RESPONSE_SCHEMA = "scenographist-model.rank-response/v1"
type Verify = Callable[[Task, Candidate], Verdict]
type Abstention = Literal["no-candidates", "no-feasible-candidate", "unknown-requirement", "geometry-unavailable", "not-confident"]
#: Two scores this close are a tie, and a tie is said to be one.
TIE = 1e-9


@dataclass(frozen=True, slots=True)
class Revision:
    """The scene as it is now, according to whoever asks."""

    scene: str
    revision: int
    sha256: str


def revision_of(task: Task) -> Revision:
    return Revision(task.scene.id, task.scene.revision, task.scene.digest())


@dataclass(frozen=True, slots=True)
class Ranked:
    candidate: Candidate
    score: float
    explanation: tuple[str, ...]


@dataclass(frozen=True, slots=True)
class Response:
    revision: Revision
    scorer: str
    learned: bool
    ranked: tuple[Ranked, ...]
    refused: tuple[tuple[str, tuple[Witness, ...]], ...]
    questions: tuple[tuple[str, tuple[str, ...]], ...]
    reason: Abstention | None
    #: Distance between the first two scores. It is no probability. None when there are fewer than two.
    margin: float | None
    #: Allowed edits that no other one beats: none is as good at every wish and better at one. In ranked order.
    unbeaten: tuple[str, ...] = ()
    #: No single edit is best at every wish, so whoever chooses gives something up.
    conflict: bool = False

    def to_json(self) -> dict[str, Json]:
        return {
            "schema": RESPONSE_SCHEMA, "proposalOnly": True,
            "scene": {"id": self.revision.scene, "baseRevision": self.revision.revision, "sha256": self.revision.sha256},
            "scorer": {"id": self.scorer, "learned": self.learned},
            "decision": "abstain" if self.reason else "rank", "reason": self.reason,
            "ranked": [
                {**r.candidate.to_json(), "score": r.score, "explanation": list(r.explanation), "hardChecks": "passed"}
                for r in self.ranked
            ],
            "refused": [{"id": i, "witnesses": list(w)} for i, w in self.refused],
            "questions": [{"id": i, "unanswered": list(q)} for i, q in self.questions],
            "uncertainty": {"margin": self.margin, "tie": self.margin is not None and self.margin <= TIE,
                            "unbeaten": list(self.unbeaten), "wishesConflict": self.conflict},
        }  # fmt: skip

    def digest(self) -> str:
        return digest_of(self.to_json())


@dataclass(frozen=True, slots=True)
class Gate:
    passed: tuple[Candidate, ...]
    refused: tuple[tuple[str, tuple[Witness, ...]], ...]
    questions: tuple[tuple[str, tuple[str, ...]], ...]
    #: What the verifier said about each candidate, by id.
    verdicts: Mapping[str, Verdict] = field(default_factory=dict, repr=False)


def gate(task: Task, verify: Verify = judge) -> Gate:
    """Sorts candidates into allowed, refused with reasons, and waiting for an answer."""
    # Everything after this names a candidate by its id. Two with one id would share one answer.
    need(len({c.id for c in task.candidates}) == len(task.candidates), "CANDIDATES_REFUSED", "two candidates have one id")
    passed: list[Candidate] = []
    refused: list[tuple[str, tuple[Witness, ...]]] = []
    questions: list[tuple[str, tuple[str, ...]]] = []
    verdicts: dict[str, Verdict] = {}
    for c in task.candidates:
        clash = conflicts(c.ops)
        verdict = verdicts[c.id] = verify(task, c)
        found = verdict.witnesses + tuple({"code": "conflicting-operations", "objects": [i], "metres": None} for i in clash)
        if found or not verdict.feasible:
            refused.append((c.id, found or ({"code": "refused-by-verifier", "objects": [], "metres": None},)))
        elif asks := open_questions(task, c):
            questions.append((c.id, tuple(asks)))
        else:
            passed.append(c)
    return Gate(tuple(passed), tuple(refused), tuple(questions), verdicts)


def trade(task: Task, candidates: Sequence[Candidate], verdicts: Mapping[str, Verdict] | None = None) -> tuple[tuple[str, ...], bool]:
    """Which edits are a real choice between the wishes of the brief. It reads what is measured, and no score."""
    rows = [[round(m, 6) for m in wish_misses(task, c, (verdicts or {}).get(c.id))] for c in candidates]
    unbeaten = tuple(
        c.id for c, row in zip(candidates, rows, strict=True)
        if not any(other != row and all(a <= b for a, b in zip(other, row, strict=True)) for other in rows)
    )  # fmt: skip
    best = [min(column) for column in zip(*rows, strict=True)]
    return unbeaten, bool(best) and best not in rows


def plan(
    task: Task,
    current: Revision,
    scorer: Scorer,
    scorer_id: str,
    *,
    learned: bool = False,
    explain: Callable[[Task, Candidate], Sequence[str]] | None = None,
    verify: Verify = judge,
    limit: int = MAX_CANDIDATES,
    min_margin: float = 0.0,
) -> Response:
    need(current == revision_of(task), "STALE_REVISION", "the scene has changed since the candidates were made")
    need(1 <= limit <= MAX_CANDIDATES and len(task.candidates) <= MAX_CANDIDATES, "LIMIT_REFUSED", "too many candidates")

    def abstain(reason: Abstention, g: Gate | None = None, margin: float | None = None) -> Response:
        return Response(current, scorer_id, learned, (), g.refused if g else (), g.questions if g else (), reason, margin)

    if not task.candidates:
        return abstain("no-candidates")
    try:
        g = gate(task, verify)
    except Refusal as refusal:
        if refusal.code != "GEOMETRY_UNAVAILABLE":
            raise
        return abstain("geometry-unavailable")
    if not g.passed:
        return abstain("unknown-requirement" if g.questions else "no-feasible-candidate", g)
    scores = scorer(task, g.passed)
    need(finite(scores, len(g.passed)), "SCORE_REFUSED", "a scorer must give one finite number for each candidate")
    order = sorted(zip(g.passed, scores, strict=True), key=lambda p: (-p[1], p[0].id))
    margin = order[0][1] - order[1][1] if len(order) > 1 else None
    if margin is not None and margin < min_margin:
        return abstain("not-confident", g, margin)
    # Another verifier may measure in another way. The wishes are always read from this one.
    own = g.verdicts if verify is judge else None
    ranked = tuple(Ranked(c, float(s), tuple(explain(task, c)) if explain else ()) for c, s in order[:limit])
    return Response(current, scorer_id, learned, ranked, g.refused, g.questions, None, margin, *trade(task, [c for c, _ in order], own))
