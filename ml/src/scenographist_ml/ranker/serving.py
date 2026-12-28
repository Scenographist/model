"""A trained ranker beside the present scorer (#339). It is compared, and its order reaches nobody.

    permission -> checkpoint -> permission -> score -> permission -> receipt

Both scorers get the same candidates: those that passed the hard checks once, in the same order. The answer is always
that of the present scorer. What the ranker said is in a receipt beside it, with the digest of everything that made it,
or with the reason why it said nothing. Nothing here falls back in silence: a receipt without a learned order says so.
"""

from __future__ import annotations

import time
from collections.abc import Callable, Mapping, Sequence
from dataclasses import dataclass
from pathlib import Path
from typing import TYPE_CHECKING, Any, Literal, Protocol

from ..canonical import Json, digest_of
from ..data.candidates import Candidate
from ..data.schema import Task, Verdict, judge, open_questions
from ..errors import Refusal, need
from ..planner.baseline import Response, Revision, plan
from ..planner.score import WISHES, Scorer, explain_wishes, wishes
from .serving_grant import Artifact, Granted, Permission

if TYPE_CHECKING:
    from .model import Ranker

RECEIPT_SCHEMA = "scenographist-model.shadow-score/v1"
#: `arithmetic-fixture` is a formula that stands in for a network in tests. It is never called learned.
type Evidence = Literal["model", "arithmetic-fixture"]
SCALER = ("scene_mean", "scene_scale", "candidate_mean", "candidate_scale")


@dataclass(frozen=True, slots=True)
class Identity:
    """What gave the numbers. A receipt without one of these can't be written."""

    artifact: Artifact
    runtimeBuildSha256: str
    grantSha256: str
    grantEpoch: int

    def to_json(self) -> dict[str, Json]:
        about: dict[str, Json] = {"runtimeBuildSha256": self.runtimeBuildSha256, "grantSha256": self.grantSha256, "grantEpoch": self.grantEpoch}
        return {**self.artifact.to_json(), **about}


class Candidacy(Protocol):
    """What can be compared: a permitted ranker, or in a test an arithmetic stand-in."""

    @property
    def evidence(self) -> Evidence: ...
    def begin(self, candidates: int) -> None:
        """Asks for one request. Throws unless it is permitted now."""
        ...

    def score(self, task: Task, candidates: Sequence[Candidate]) -> Sequence[float]: ...
    def release(self) -> Identity:
        """Asks again, after the numbers are there and before they are written down."""
        ...


def artifact_of(manifest: Mapping[str, Any], state: Mapping[str, Any]) -> Artifact:
    """The names of a checkpoint, from its manifest and from the numbers that were really loaded."""
    from .checkpoint import state_digest  # noqa: PLC0415 - loads PyTorch

    return Artifact(
        modelId=f"{manifest['recipe']['architecture']}:{manifest['sha256'][:12]}", manifestSha256=manifest["sha256"],
        weightsSha256=state_digest(state), scalerSha256=state_digest({k: state[k] for k in SCALER}),
        featuresSha256=digest_of({"names": manifest["featureNames"], "vocabulary": manifest["vocabulary"]}),
        recipeSha256=digest_of(manifest["recipe"]), dataManifestSha256=manifest["dataManifestSha256"],
        trainingCodeSha256=manifest["codeSha256"], trainingGrant=manifest["grant"],
    )  # fmt: skip


class PermittedRanker:
    """A trained checkpoint under one permission. Made by `open_permitted` only."""

    evidence: Evidence = "model"

    def __init__(self, model: Ranker, manifest: Mapping[str, Any], permission: Permission) -> None:
        from .scorer import LearnedScorer  # noqa: PLC0415 - loads PyTorch

        self._model, self._manifest, self._permission = model, manifest, permission
        self._scorer, self._started = LearnedScorer(model, "learned"), 0.0

    def _same(self, granted: Granted) -> Granted:
        """The numbers in memory are still those of the grant. It takes well under a millisecond for these small networks."""
        here = artifact_of(self._manifest, self._model.state_dict())
        need(here == granted.artifact, "ARTIFACT_MISMATCH", "not the checkpoint that the grant names")
        return granted

    def begin(self, candidates: int) -> None:
        granted = self._same(self._permission.spend())
        need(candidates <= granted.budgets.candidatesAtMost, "BUDGET_REFUSED", f"{candidates} candidates")
        self._started = time.perf_counter()

    def score(self, task: Task, candidates: Sequence[Candidate]) -> Sequence[float]:
        return self._scorer(task, candidates)

    def release(self) -> Identity:
        took = (time.perf_counter() - self._started) * 1000
        granted = self._same(self._permission.check())
        need(took <= granted.budgets.wallMsAtMost, "DEADLINE_EXCEEDED", "the ranker took longer than its grant allows")
        need(resident_bytes() <= granted.budgets.residentBytesAtMost, "MEMORY_BUDGET", "the process holds more memory than its grant allows")
        return Identity(granted.artifact, self._permission.use.buildSha256, granted.sha256, granted.epoch)


def open_permitted(directory: Path, model_id: str, permission: Permission) -> PermittedRanker:
    """Asks first and opens second. The grant says which checkpoint it is; the folder and the caller can't."""
    granted = permission.check()
    need(model_id == granted.artifact.modelId, "MODEL_MISMATCH", "a grant for another model")
    from .checkpoint import load_ranker  # noqa: PLC0415 - loads PyTorch
    from .lifecycle import refuse_unfinished  # noqa: PLC0415
    from .model import parameters  # noqa: PLC0415

    model, manifest = load_ranker(directory, granted.artifact.manifestSha256)
    need(manifest["kind"] == "trained", "NOT_TRAINED", "this checkpoint holds random numbers")
    refuse_unfinished(directory, manifest["sha256"])
    need(parameters(model) <= granted.budgets.parametersAtMost, "BUDGET_REFUSED", "more parameters than the grant allows")
    found = PermittedRanker(model, manifest, permission)
    # Reading took time, and the grant may be gone.
    found._same(permission.check())
    return found


def resident_bytes() -> int:
    """What this process holds now. Unknown counts as too much."""
    try:
        with open("/proc/self/status", encoding="ascii") as status:
            return next(int(line.split()[1]) * 1024 for line in status if line.startswith("VmRSS:"))
    except (OSError, StopIteration):
        import resource  # noqa: PLC0415
        import sys  # noqa: PLC0415

        peak = resource.getrusage(resource.RUSAGE_SELF).ru_maxrss
        return peak if sys.platform == "darwin" else peak * 1024


def _offered(candidates: Sequence[Candidate]) -> str:
    return digest_of([c.to_json() for c in candidates])


def beside(
    task: Task, current: Revision, ranker: Candidacy | Refusal, *, still: Callable[[], Revision] | None = None,
) -> tuple[Response, dict[str, Json]]:  # fmt: skip
    """The answer of the present scorer, and a receipt about what the ranker would have said.

    `ranker` is a refusal when it could not be opened. `still` gives the revision again after scoring. Nothing that goes
    wrong with the ranker changes the answer or reaches the caller as an error.
    """
    verdicts: dict[str, Verdict] = {}
    seen: list[tuple[Candidate, ...]] = []

    def once(t: Task, c: Candidate) -> Verdict:
        """Each candidate is judged once, so both scorers stand behind the same verdict."""
        if c.id not in verdicts:
            verdicts[c.id] = judge(t, c)
        return verdicts[c.id]

    def present(t: Task, candidates: Sequence[Candidate]) -> Sequence[float]:
        seen.append(tuple(candidates))
        return wishes(t, candidates)

    started = time.perf_counter()
    answer = plan(task, current, present, WISHES, explain=explain_wishes, verify=once)
    present_ms = (time.perf_counter() - started) * 1000
    offered = _offered(seen[0]) if seen else None
    nothing: dict[str, Json] = {"evidence": None, "identity": None, "order": None, "margin": None, "wallMs": None}
    learned: dict[str, Json] = {"status": "not-asked", "code": answer.reason, **nothing}
    if seen:
        try:
            if isinstance(ranker, Refusal):
                raise ranker
            learned = _ask(task, current, ranker, once, seen[0], still=still)
        except Refusal as refusal:
            learned = {**nothing, "status": "refused", "code": refusal.code}
        except Exception as error:
            # Its text could hold anything. The name of the type is enough to look for it.
            learned = {**nothing, "status": "failed", "code": type(error).__name__}
    first = [r.candidate.id for r in answer.ranked]
    order: Any = learned["order"]
    body: dict[str, Json] = {
        "schema": RECEIPT_SCHEMA, "servedBy": WISHES, "releases": False,
        "scene": {"id": current.scene, "baseRevision": current.revision, "sha256": current.sha256},
        "candidatesSha256": offered, "candidates": len(seen[0]) if seen else 0,
        "present": {"scorer": WISHES, "order": list(first), "margin": answer.margin, "wallMs": round(present_ms, 3)},
        "learned": learned, "sameFirst": None if not order else order[0] == first[0],
    }  # fmt: skip
    return answer, {**body, "sha256": digest_of(body)}


def _ask(
    task: Task, current: Revision, ranker: Candidacy, once: Callable[[Task, Candidate], Verdict], offered: Sequence[Candidate], *,
    still: Callable[[], Revision] | None,
) -> dict[str, Json]:  # fmt: skip
    started = time.perf_counter()
    ranker.begin(len(offered))

    def score(t: Task, candidates: Sequence[Candidate]) -> Sequence[float]:
        need(_offered(candidates) == _offered(offered), "CANDIDATES_CHANGED", "the ranker was given other candidates than the present scorer")
        return ranker.score(t, candidates)

    checked: Scorer = score
    found = plan(task, current, checked, "beside", learned=ranker.evidence == "model", verify=once)
    need(found.ranked, "SCORE_REFUSED", "no order for candidates that passed")
    # The first one is judged again from the scene, and not from what was remembered.
    best = found.ranked[0].candidate
    need(any(c == best for c in offered), "CANDIDATES_CHANGED", "an edit that nobody offered")
    need(judge(task, best).feasible and not open_questions(task, best), "HARD_CHECK_FAILED", "its first edit doesn't pass the hard checks")
    need(still is None or still() == current, "STALE_REVISION", "the scene has changed while it scored")
    identity = ranker.release()
    return {
        "status": "scored", "code": None, "evidence": ranker.evidence, "identity": identity.to_json(),
        "order": [r.candidate.id for r in found.ranked], "margin": found.margin, "wallMs": round((time.perf_counter() - started) * 1000, 3),
    }  # fmt: skip


def readiness(advisory: Mapping[str, Any], product: Mapping[str, Any] | None) -> dict[str, Json]:
    """Ranking quality and the product's release rule side by side, and never one for the other.

    `advisory` is what `promotion` found, in NDCG. `product` is `product_report.report`, in coverage. Only the product's own
    gate can say that an owner may decide, and an advisory result that is good does not lift one of its reasons.
    """
    reasons: list[Json] = []
    if product is None:
        reasons.append("no report by the product's release rule")
    else:
        need(product["releases"] is False, "REPORT_REFUSED", "a report releases nothing")
        reasons += [*product["blocked"], *product["comparison"]["reasons"], *product["release"]["reasons"]]
    state = "blocked" if product is None or reasons or product["release"]["state"] != "ready-for-owner-decision" else "ready-for-owner-decision"
    return {
        "state": state, "decidedBy": "releaseGate of the product", "reasons": list(dict.fromkeys(map(str, reasons))),
        "coverage": None if product is None else {k: product[k]["coverage"] for k in ("candidate", "rules", "second")},
        "advisory": {"metric": advisory["metric"], "state": advisory["state"], "reasons": list(advisory["reasons"]), "releaseEvidence": False},
    }  # fmt: skip
