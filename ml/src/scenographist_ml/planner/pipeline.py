"""One question about a frozen scene, from the edits that are allowed to one typed proposal or to a reason for none.

    frozen scene -> permission -> context -> layouts of the native solver and offered edits -> hard checks
    -> features and ranking -> (a planner model may pick) -> solver and hard checks again -> proposal

Numbers in a proposal come from the solver or from an edit that the caller offered. A model only names an id
from the list. Before the end, everything that may have changed meanwhile is asked again. Nothing is applied here.

A time that somebody asked a cue to have is met, or there is no proposal. An edit of the room alone would look like
a whole answer. Every proposal lists each wish as it was and as it would be. The product can't move a cue at all, so
a plan with one goes to a person as a whole.
"""

import time
from collections.abc import Callable, Mapping, Sequence
from dataclasses import dataclass, field, replace
from typing import Literal, Protocol

from ..canonical import Json, digest_of
from ..data.candidates import Candidate, make
from ..data.features import wish_misses
from ..data.scene import unknown_constraints
from ..data.schema import MAX_CANDIDATES, Task, judge
from ..errors import Refusal, need
from .adapter import PlannerModel, Rank, by_wishes, propose
from .baseline import Response, Revision, gate, revision_of
from .layout import Question, Search, Slide, as_candidate, ask_about, ask_again, changes, wished
from .places import draft
from .solver import UNCHANGED, Alternative, Solver, confirm, solve
from .tools import TOOLS, Budget

SCHEMA = "sceno.model.layout-proposal/v2"
EDIT_REQUEST = "scenographist-model.edit-request/v1"
#: Status of the solver to the reason for having no candidates.
NOTHING_BECAUSE = {
    "infeasible": "proved-infeasible", "exhausted": "search-exhausted", "cannot-measure": "cannot-measure", "alternatives": "nothing-better",
    "not-asked": "solver-unavailable",
}  # fmt: skip
#: Each operation and the one field of an object that it changes.
FIELDS: Mapping[str, str] = {
    "move": "position", "resize": "size", "rotate": "rotation", "set material": "material", "set notes": "notes", "reparent": "parentId",
}  # fmt: skip
#: Longest brief that the product's edit request takes.
MAX_INTENT = 2000
#: A wish that is missed by less than a tenth of a millimetre or millisecond is met.
MET = 1e-4
UNITS: Json = {"length": "m", "angle": "deg"}
#: The product has no operation that moves a cue (#342). Whoever asks for one gets the whole plan back, and no edit.
CUE_HANDOFF = "cue-needs-a-person"


class _Scope(Protocol):
    @property
    def project(self) -> str: ...
    @property
    def scene(self) -> str: ...
    @property
    def revision(self) -> int: ...
    @property
    def sha256(self) -> str: ...


class _Item(Protocol):
    @property
    def id(self) -> str: ...
    @property
    def kind(self) -> str: ...
    @property
    def computed(self) -> bool: ...
    @property
    def text(self) -> str: ...
    @property
    def wording(self) -> str | None: ...
    @property
    def dispute(self) -> str | None: ...


class Context(Protocol):
    """What `scenographist_ml.context.read_context` (#242) returns. It has checked shape, digest and rights already."""

    @property
    def scene(self) -> _Scope: ...
    @property
    def purpose(self) -> str: ...
    @property
    def epoch(self) -> int: ...
    @property
    def expires_at(self) -> int: ...
    @property
    def items(self) -> Sequence[_Item]: ...
    @property
    def answerable(self) -> bool: ...
    @property
    def digest(self) -> str: ...


@dataclass(frozen=True, slots=True)
class Live:
    """The state outside, as it is at the moment of asking."""

    scene: Revision
    #: Digest of the whole product document. The planner's own scene is only a part of it.
    document_sha256: str
    #: Raised when somebody loses a right.
    epoch: int


@dataclass(frozen=True, slots=True)
class Request:
    project: str
    #: The frozen scene, the rules and wishes, and edits that somebody offers besides the solver's.
    task: Task
    document_sha256: str
    epoch: int
    #: What a person allowed to change: object to its fields. The solver may slide objects and shift cues.
    may_change: Mapping[str, frozenset[str]]
    slides: Mapping[str, Slide] = field(default_factory=dict)
    shifts: Mapping[str, tuple[int, int]] = field(default_factory=dict)
    search: Search = field(default_factory=Search)


@dataclass(frozen=True, slots=True)
class Artifact:
    id: str
    sha256: str

    def to_json(self) -> dict[str, Json]:
        return {"id": self.id, "sha256": self.sha256}


@dataclass(frozen=True, slots=True)
class Ranking:
    """The scorer behind the gate. `artifact` names learned weights. Written scorers have none, and their code is in `response`."""

    rank: Rank = by_wishes
    artifact: Artifact | None = None


@dataclass(frozen=True, slots=True)
class Outside:
    """What the pipeline asks others for. Without `permitted` nothing is proposed."""

    live: Callable[[], Live]
    #: Project, scene, and the objects and cues. Gives a reference to the permission, or None.
    permitted: Callable[[str, str, Sequence[str]], str | None]
    solver: Solver | None = None
    ranking: Ranking = Ranking()
    model: PlannerModel | None = None
    cancelled: Callable[[], bool] = lambda: False
    now_ms: Callable[[], int] = lambda: time.time_ns() // 1_000_000
    clock: Callable[[], float] = time.monotonic


@dataclass(frozen=True, slots=True)
class Proposal:
    status: Literal["proposed", "abstained", "refused", "cancelled"]
    reason: str | None
    body: Mapping[str, Json]

    def to_json(self) -> dict[str, Json]:
        whole: dict[str, Json] = {"schema": SCHEMA, "proposalOnly": True, "status": self.status, "reason": self.reason, **self.body}
        return {**whole, "sha256": digest_of(whole)}


@dataclass(slots=True)
class _Run:
    """What is known so far, so that an early end has the same evidence as a late one."""

    request: Request
    outside: Outside
    question: Question | None = None
    solved: str | None = None
    answer: str | None = None
    conflicts: Sequence[Mapping[str, Json]] = ()
    confirmed: str | None = None
    #: Drafts that were judged, and those that are allowed. None when the solver had a word for everything.
    drafts: tuple[int, Sequence[str]] | None = None
    not_allowed: Sequence[str] = ()
    #: Edits that would leave a wished cue at another time. Nobody ranks them.
    cue_unmet: Sequence[str] = ()
    offered: Sequence[Candidate] = ()
    response: Response | None = None
    permission: str | None = None
    context: Context | None = None
    model: Mapping[str, Json] | None = None

    def evidence(self) -> dict[str, Json]:
        q, solver, r, art = self.question, self.outside.solver, self.response, self.outside.ranking.artifact
        asked: Json = None
        if q is not None and solver is not None:
            asked = {
                "program": {"id": solver.name, "sha256": solver.sha256}, "questionSha256": q.sha256, "answerSha256": self.answer,
                "confirmationSha256": self.confirmed, "status": self.solved, "conflicts": list(self.conflicts),
                "asked": {i: c.to_json() for i, c in q.asked.items()}, "leftToHardChecks": [c.to_json() for c in q.left],
            }  # fmt: skip
        ranked: Json = None
        if r is not None:
            ranked = {"scorer": r.scorer, "learned": r.learned, "weights": art.to_json() if art else None, "response": r.to_json()}
        return {
            "candidates": [c.id for c in self.offered], "candidatesSha256": digest_of([c.to_json() for c in self.offered]),
            "notAllowed": list(self.not_allowed), "cueUnmet": list(self.cue_unmet), "solver": asked,
            "drafts": None if self.drafts is None else {"tried": self.drafts[0], "allowed": list(self.drafts[1])},
            "ranking": ranked,
            "contextSha256": self.context.digest if self.context else None, "model": self.model,
        }  # fmt: skip

    def end(self, status: Literal["proposed", "abstained", "refused", "cancelled"], reason: str | None, choice: Candidate | None = None) -> Proposal:
        q, t = self.request, self.request.task
        cues: list[Json] = [{"cueId": i, "fromTick": t.timing.cues[i], "toTick": n} for i, n in choice.cues.items()] if choice else []
        wishes = _wishes(t, choice)
        # Whoever is refused may no longer look at the scene, so nothing about it goes along.
        handoff = _handoff(q, choice) if status in ("proposed", "abstained") else None
        if handoff is not None and status == "proposed":
            status, reason, choice = "abstained", CUE_HANDOFF, None
        edit = None if choice is None else _edit(q, choice)
        return Proposal(status, reason, {
            "scene": {
                "projectId": q.project, "sceneId": t.scene.id, "revision": t.scene.revision, "sha256": t.scene.digest(),
                "documentSha256": q.document_sha256,
            },
            "epoch": q.epoch, "permission": self.permission, "candidateId": choice.id if choice else None,
            # The product's own proposer (#22) reads `edit` and checks it again. It knows no cues, so they are beside it.
            "edit": edit, "cues": cues, "wishes": wishes, "handoff": handoff, "evidence": self.evidence(),
        })  # fmt: skip


def _handoff(q: Request, choice: Candidate | None) -> Json:
    """What a person has to do by hand, or None if no cue has to move.

    A move that goes with a cue is `heldEdit` here and is not under `edit`: applying it alone would be half of the plan."""
    t, planned = q.task, dict(choice.cues) if choice else {}
    wanted: dict[str, list[float]] = {}
    for w in t.objectives:
        if w.kind == "cue":
            wanted.setdefault(w.refs[0], []).append(w.value)
    moved = {i for i, times in wanted.items() if {*times} != {t.timing.cues[i]}} | {i for i, n in planned.items() if n != t.timing.cues[i]}
    if not moved:
        return None
    cues: list[Json] = [
        {
            "cueId": i, "fromTick": t.timing.cues[i], "wishedTicks": [*wanted.get(i, ())], "plannedTick": planned.get(i),
            "muted": i in t.timing.muted, "mayMove": i in q.shifts,
        }
        for i in sorted(moved)
    ]  # fmt: skip
    return {
        "action": "set-cue-times-by-hand", "because": "CUE_HAS_NO_OPERATION", "brief": t.brief, "cues": cues,
        "candidateId": choice.id if choice else None, "heldEdit": _edit(q, choice) if choice else None,
    }  # fmt: skip


def _wishes(task: Task, choice: Candidate | None) -> list[Json]:
    """By how much each wish is missed now and after the edit. Without an edit nobody knows the second."""
    now = wish_misses(task, None)
    then: Sequence[float | None] = wish_misses(task, choice) if choice else [None] * len(now)
    return [
        {**w.to_json(), "unit": "s" if w.kind == "cue" else "m", "missedBy": a, "missedByAfter": b, "met": None if b is None else b < MET}
        for w, a, b in zip(task.objectives, now, then, strict=True)
    ]


def _keeps_cues(task: Task, c: Candidate) -> bool:
    """Whether each cue that somebody asked to start at a time starts then. Close is not enough: a cue is a time."""
    cues = {**task.timing.cues, **c.cues}
    return all(cues[w.refs[0]] == w.value for w in task.objectives if w.kind == "cue")


def _edit(q: Request, choice: Candidate) -> Json:
    if not choice.ops:
        return None
    may: dict[str, list[str]] = {}
    for op in choice.ops:
        may.setdefault(op.target, []).append(FIELDS[op.type])
    return {
        "contract": EDIT_REQUEST, "sceneId": q.task.scene.id, "projectId": q.project, "baseRevision": q.task.scene.revision,
        "sceneDigest": q.document_sha256, "intent": q.task.brief, "mayChange": {k: sorted(set(v)) for k, v in sorted(may.items())},
        "body": {"kind": "edit", "openQuestions": [], "actions": [{"kind": "operation", "op": o.to_json(), "units": UNITS} for o in choice.ops]},
    }  # fmt: skip


def _allowed(q: Request, c: Candidate) -> bool:
    objects = all(FIELDS[o.type] in q.may_change.get(o.target, frozenset()) for o in c.ops)
    # A locked object may not even get a new name here. A person takes the lock away first.
    locked = {o.id for o in q.task.scene.objects if o.locked}
    return objects and not locked & {o.target for o in c.ops} and set(c.cues) <= set(q.shifts)


def _as_data(context: Context) -> Json:
    """The items as strings. The prompt puts them under data, where nothing is an instruction."""
    return [{"id": i.id, "kind": i.kind, "computed": i.computed, "text": i.text, "wording": i.wording, "dispute": i.dispute} for i in context.items]


def run(q: Request, outside: Outside, *, context: Context | None = None, budget: Budget = Budget()) -> Proposal:  # noqa: B008 - frozen
    """Always gives an answer. Whatever is refused on the way becomes its reason."""
    state = _Run(q, outside)
    try:
        return _run(state, context, budget)
    except Refusal as refusal:
        return state.end("cancelled" if refusal.code == "CANCELLED" else "refused", refusal.code)


def _run(state: _Run, context: Context | None, budget: Budget) -> Proposal:
    q, outside = state.request, state.outside
    task, start = q.task, outside.clock()
    # The product counts UTF-16 units.
    need(1 <= len(task.brief.encode("utf-16-le", "replace")) // 2 <= MAX_INTENT, "REQUEST_REFUSED", "a brief is missing or too long")
    changing = sorted({*q.may_change, *q.shifts})

    def check() -> None:
        need(not outside.cancelled(), "CANCELLED", "the caller stopped the request")
        need(outside.clock() - start < budget.max_seconds, "BUDGET_EXCEEDED", "out of time")

    def unchanged(names: Sequence[str]) -> str:
        """Scene, rights and context as of now. Called before the work and again after it."""
        check()
        live = outside.live()
        need(live.scene == revision_of(task) and live.document_sha256 == q.document_sha256, "STALE_REVISION", "the scene has changed")
        need(live.epoch == q.epoch, "PERMISSION_CHANGED", "a right was taken back since the question")
        reference = outside.permitted(q.project, task.scene.id, names)
        if not reference:
            raise Refusal("NOT_PERMITTED", "nobody permitted proposals for this")
        if context is not None:
            s = context.scene
            here = (q.project, task.scene.id, task.scene.revision, q.document_sha256, "plan", q.epoch)
            need((s.project, s.scene, s.revision, s.sha256, context.purpose, context.epoch) == here, "CONTEXT_SCOPE", "a context of something else")
            need(outside.now_ms() < context.expires_at, "CONTEXT_EXPIRED", "the context has run out")
        return reference

    state.permission = unchanged(changing)
    state.context = context
    if context is not None and not context.answerable:
        return state.end("abstained", "context-incomplete")

    offered, by_solver, reason = _candidates(state, check)
    if reason:
        return state.end("abstained", reason)
    state.offered = offered
    whole = replace(task, candidates=tuple(offered))
    made = propose(
        whole, lambda: outside.live().scene, outside.model, budget=budget, tools=tuple(TOOLS), cancelled=outside.cancelled, clock=outside.clock,
        rank=outside.ranking.rank, context=_as_data(context) if context else None,
    )  # fmt: skip
    state.response, state.model = made.response, None if outside.model is None else made.to_json()
    if made.response.reason:
        return state.end("abstained", made.response.reason)
    if made.status in ("refused", "cancelled"):
        raise Refusal(made.reason or "MODEL_REFUSED", "the planner model was stopped")
    if made.status == "abstained":
        return state.end("abstained", f"model: {made.reason}")
    wanted = made.choice or made.response.ranked[0].candidate.id
    chosen = next(c for c in offered if c.id == wanted)

    # The solver and the checks in this package share no code. Both have to say yes to the one that is proposed.
    if outside.solver is not None and state.question is not None:
        if chosen.id in by_solver:
            state.confirmed = confirm(outside.solver, state.question.raw, [by_solver[chosen.id]], check)
        else:
            state.confirmed = _finished(outside.solver, task, chosen, q.search, check)
    need([c.id for c in gate(replace(task, candidates=(chosen,))).passed] == [chosen.id], "HARD_CHECK_FAILED", "the choice breaks a rule")
    state.permission = unchanged(sorted({*(o.target for o in chosen.ops), *chosen.cues}))
    return state.end("proposed", None, chosen)


def _finished(solver: Solver, task: Task, chosen: Candidate, search: Search, check: Callable[[], None]) -> str:
    """What the solver says about the room after an edit that is not its own."""
    verdict = judge(task, chosen)
    if verdict.after is None:
        raise Refusal("HARD_CHECK_FAILED", "the choice can't be made")
    done = replace(task, scene=verdict.after, timing=replace(task.timing, cues=verdict.cues), candidates=())
    found = solve(solver, ask_again(done, search).raw, check)
    need([a.id for a in found.alternatives] == [UNCHANGED], "SOLVER_REFUSED", "the solver does not allow the finished room")
    return found.answer_sha256


def _unanswered(q: Request) -> list[str]:
    """Requirements without a number about something that may change here."""
    return [
        " and ".join(c.objects) for c in unknown_constraints(q.task.constraints) if set(q.shifts if c.kind == "cue-gap" else q.slides) & {*c.objects}
    ]


def _candidates(state: _Run, check: Callable[[], None]) -> tuple[list[Candidate], dict[str, Alternative], str | None]:
    """The offered edits that are allowed, then the solver's layouts. Or the reason why there is nothing to rank."""
    q, solver = state.request, state.outside.solver
    offered = {c.id: c for c in q.task.candidates if _allowed(q, c)}
    state.not_allowed = [c.id for c in q.task.candidates if c.id not in offered]
    times: Mapping[str, int] = {}
    by_solver: dict[str, Alternative] = {}
    # A cue on its own is no answer to somebody who offered a whole edit: it is cheaper and leaves the room out.
    if q.slides or (q.shifts and not q.task.candidates):
        for i in q.slides:
            need("position" in q.may_change.get(i, frozenset()), "NOT_PERMITTED", "the solver may not move this object")
        if times := wished(q.task, q.shifts):
            c = changes(q.task, (), times)
            offered.setdefault(c.id, c)
        state.question = ask_about(q.task, q.slides, q.shifts, q.search)
        if solver is None:
            state.solved = "not-asked"
        else:
            found = solve(solver, state.question.raw, check)
            state.solved, state.answer, state.conflicts = found.status, found.answer_sha256, found.conflicts
            need(found.status != "stale", "STALE_REVISION", "the solver knows another revision")
            for a in found.alternatives:
                if a.id == UNCHANGED:
                    continue
                own = as_candidate(q.task, a)
                need(set(a.slides) <= set(q.slides) and _allowed(q, own), "FOREIGN_ID", "the solver moved something that may not move")
                # The solver isn't told a wished time. A layout that gets one is no longer the solver's own, and is judged anew.
                c = changes(q.task, own.ops, {**own.cues, **times})
                if c.id == own.id:
                    by_solver[c.id] = a
                offered.setdefault(c.id, c)
        # A proof that no layout can exist ends it. Otherwise what the solver has no word for is worked out here.
        if q.slides and state.solved not in ("infeasible", "not-asked") and (state.question.left or state.question.unsaid):
            made = draft(q.task, q.slides, check)
            whole = [changes(q.task, d.ops, {**d.cues, **times}) for d in made.kept]
            state.drafts = (made.tried, [c.id for c in whole])
            for c in whole[: MAX_CANDIDATES - len(offered)]:
                offered.setdefault(c.id, c)
    need(len(offered) <= MAX_CANDIDATES, "LIMIT_REFUSED", "too many candidates")
    state.cue_unmet = [i for i, c in offered.items() if not _keeps_cues(q.task, c)]
    if kept := [c for i, c in offered.items() if i not in {*state.cue_unmet}]:
        return kept, by_solver, None
    if offered:
        return [], by_solver, "cue-not-met"
    if state.solved in ("alternatives", "exhausted") and (asks := _unanswered(q)):
        # Nobody has said yet how much room or time is needed. That, and not "nothing better", is what a person has to know.
        state.response = Response(revision_of(q.task), "hard-checks/1", False, (), (), ((make(()).id, tuple(asks)),), "unknown-requirement", None)
        return [], by_solver, "unknown-requirement"
    if state.drafts and state.solved == "alternatives" and not judge(q.task, make(())).feasible:
        # What the solver is content with breaks a rule that it doesn't know, and no draft helped.
        return [], by_solver, "search-exhausted"
    return [], by_solver, NOTHING_BECAUSE.get(state.solved or "") or ("nothing-allowed" if state.not_allowed else "no-candidates")
