"""A deterministic beam over the steps of a problem, with every operation checked and every expense counted.

    problem -> what blocks it -> layers of states, the best first -> solver on the finished scene -> scene and rights again

A state is the scene after some of the steps. One layer holds the states with equally many steps done, so the order of the
steps is part of the search. What the breadth leaves out waits, and a later sweep takes it up. Nothing is applied.
"""

import bisect
import json
import time
from collections import Counter
from collections.abc import Callable, Mapping, Sequence
from dataclasses import dataclass, field, replace
from typing import Protocol

from ...canonical import Json, digest_of
from ...data.candidates import Candidate, candidate_id, make
from ...data.scene import Constraint, Scene
from ...data.schema import MAX_CANDIDATES, Task, Verdict, judge
from ...errors import Refusal, need
from ..baseline import gate, revision_of
from ..layout import Search, ask_again
from ..pipeline import Live
from ..score import WISHES, finite, wishes
from ..solver import UNCHANGED, Solver, solve
from ..tools import FrozenScene, call_tool
from .problem import PRICES, Limits, Problem, Status, Step, facts, normal, not_permitted, obstacle, problem_digest, rule_name, usable

SCHEMA = "sceno.model.planner-search/v1"
NOTHING: Mapping[str, Json] = {}


class StepScorer(Protocol):
    """Orders what passed the hard checks, and can't bring back what failed. Higher is better."""

    id: str
    learned: bool

    def score(self, task: Task, candidates: Sequence[Candidate], tokens_left: int) -> tuple[Sequence[float], int]:
        """One number for each edit, and the tokens that it took."""
        ...


class Written:
    """The written `wishes` scorer. It uses no tokens."""

    id, learned = WISHES, False

    def score(self, task: Task, candidates: Sequence[Candidate], tokens_left: int) -> tuple[Sequence[float], int]:
        return wishes(task, candidates), 0


@dataclass(frozen=True, slots=True)
class Outside:
    """What a search asks others for. It does nothing until somebody turns it on."""

    live: Callable[[], Live]
    enabled: bool = False
    solver: Solver | None = None
    scorer: StepScorer = field(default_factory=Written)
    cancelled: Callable[[], bool] = lambda: False
    clock: Callable[[], float] = time.monotonic


@dataclass(frozen=True, slots=True)
class Receipt:
    """One chosen edit and the facts it was judged on. It holds nothing about its neighbours, so it stays the same as long as they do."""

    step: str
    definition: str
    candidate: Candidate
    #: Name of a fact to its digest in the frozen scene. None means that it isn't there.
    reads: Mapping[str, str | None]
    #: Facts that this step makes or changes.
    writes: tuple[str, ...]

    def to_json(self) -> dict[str, Json]:
        return {
            "step": self.step, "definitionSha256": self.definition, "candidate": self.candidate.to_json(), "reads": dict(self.reads),
            "writes": list(self.writes), "hardChecks": "passed",
        }  # fmt: skip


@dataclass(frozen=True, slots=True)
class Plan:
    status: Status
    reason: str | None
    #: The steps, candidates or names that the reason is about.
    about: tuple[str, ...]
    steps: tuple[Receipt, ...]
    body: Mapping[str, Json]

    def to_json(self) -> dict[str, Json]:
        whole: dict[str, Json] = {
            "schema": SCHEMA, "proposalOnly": True, "status": self.status, "reason": self.reason, "about": list(self.about),
            "steps": [s.to_json() for s in self.steps], **self.body,
        }  # fmt: skip
        return {**whole, "sha256": digest_of(whole)}


@dataclass(slots=True)
class Meter:
    """Every limit in one place. Nothing is done before it is paid for."""

    limits: Limits
    outside: Outside
    spent: Counter[str] = field(default_factory=Counter)
    depth: int = 0
    repeated: int = 0
    #: Rule or reason to how often it kept an edit out.
    kept_out: Counter[str] = field(default_factory=Counter)
    over: str | None = None
    _start: float = field(init=False)

    def __post_init__(self) -> None:
        self._start = self.outside.clock()

    @property
    def cost(self) -> int:
        return sum(PRICES[k] * n for k, n in self.spent.items())

    def stop(self, limit: str) -> Refusal:
        self.over = limit
        return Refusal("BUDGET_EXCEEDED", limit)

    def check(self) -> None:
        need(not self.outside.cancelled(), "CANCELLED", "the caller stopped the search")
        if self.outside.clock() - self._start >= self.limits.seconds:
            raise self.stop("TIME")

    def pay(self, kind: str, count: int = 1) -> None:
        self.check()
        if self.spent[kind] + count > {"nodes": self.limits.nodes, "tool_calls": self.limits.tool_calls, "tokens": self.limits.tokens}[kind]:
            raise self.stop(kind.upper())
        if self.cost + PRICES[kind] * count > self.limits.cost:
            raise self.stop("COST")
        self.spent[kind] += count


@dataclass(frozen=True, slots=True)
class State:
    scene: Scene
    cues: Mapping[str, int]
    done: tuple[Receipt, ...]
    digest: str


@dataclass(slots=True)
class Searcher:
    problem: Problem
    outside: Outside
    limits: Limits
    meter: Meter = field(init=False)
    facts: Mapping[str, str] = field(init=False)
    cut: int = 0
    confirmed: dict[str, Json] | None = None

    def __post_init__(self) -> None:
        self.problem = normal(self.problem)
        self.meter = Meter(self.limits, self.outside)

    # ------------------------------------------------------------ one step

    def root(self) -> State:
        self.facts = facts(self.problem)
        return self._state(self.problem.task.scene, self.problem.task.timing.cues, ())

    def _state(self, scene: Scene, cues: Mapping[str, int], done: tuple[Receipt, ...]) -> State:
        """Two orders of the same edits give one digest."""
        base = self.problem.task
        changed: list[Json] = [o.to_json() for o, was in zip(scene.objects, base.scene.objects, strict=True) if o is not was and o != was]
        times: Json = {i: t for i, t in cues.items() if t != base.timing.cues[i]}
        return State(scene, cues, done, digest_of([sorted(r.step for r in done), changed, times]))

    def ready(self, state: State) -> list[Step]:
        done = {r.step for r in state.done}
        return [s for s in self.problem.steps if s.id not in done and done.issuperset(s.needs)]

    def options(self, state: State, step: Step) -> tuple[Sequence[Candidate], set[str]]:
        """The edits of a step in this state, and what was read to find them."""
        names, p = usable(self.problem, step), self.problem
        if step.generator is None:
            return [c for c in p.task.candidates if c.id in names], set()
        read: set[str] = set()
        shown = state.scene.to_json()
        frozen = FrozenScene(shown["bounds"], tuple(shown["objects"]))  # type: ignore[arg-type]

        def ask(tool: str, given: Mapping[str, str]) -> Json:
            need(tool in p.tools, "TOOL_REFUSED", "this search may not use that tool")
            self.meter.pay("tool_calls")
            read.update([f"object:{i}" for i in given.values()] if tool in ("scene.object", "scene.distance") else ["room", "objects"])
            answer: Json = json.loads(call_tool(frozen, tool, given))
            return answer

        made = {c.id: c for c in p.generators[step.generator](ask)}
        need(len(made) <= MAX_CANDIDATES, "LIMIT_REFUSED", "a generator gave too many edits")
        for c in made.values():
            need(candidate_id(c.ops, c.cues) == c.id, "UNKNOWN_CANDIDATE", "an id is not the digest of its edit")
            if code := not_permitted(p, c):
                raise Refusal(code, "a generator gave an edit that nobody allowed")
        return [made[i] for i in sorted(made)], read

    def attempt(self, state: State, step: Step, c: Candidate, read: set[str]) -> State | None:
        """The state after one more operation, or None if a hard rule is broken. The rules decide here, and no score."""
        self.meter.pay("nodes")
        p, names = self.problem, {r.step for r in state.done} | {step.id}
        held = [*p.task.constraints, *(r for s in p.steps if s.id in names for r in s.rules)]
        verdicts: list[Verdict] = []

        def verify(task: Task, one: Candidate) -> Verdict:
            verdicts.append(judge(task, one))
            return verdicts[-1]

        now = replace(p.task, scene=state.scene, constraints=tuple(held), timing=replace(p.task.timing, cues=state.cues), candidates=(c,))
        found = gate(now, verify)
        after = verdicts[0].after
        if not found.passed or after is None:
            self.meter.kept_out.update({str(w["code"]) for _, broken in found.refused for w in broken})
            return None
        receipt = self._receipt(step, c, held, read)
        return self._state(after, verdicts[0].cues, (*state.done, receipt))

    def _receipt(self, step: Step, c: Candidate, held: Sequence[Constraint], read: set[str]) -> Receipt:
        writes = {f"object:{o.target}" for o in c.ops} | {f"cue:{i}" for i in c.cues}
        names = {"room", *read, *writes, *(f"source:{s}" for s in step.sources.get(step.generator or c.id, ()))}
        names |= {f"object:{o.value}" for o in c.ops if o.type == "reparent" and o.value}
        for r in held:
            about = {f"{'cue' if r.kind == 'cue-gap' else 'object'}:{i}" for i in r.objects}
            if r in step.rules or about & writes:
                names |= about | {rule_name(r)}
        return Receipt(
            step.id, step.definition(), c, {n: self.facts.get(n) for n in sorted(names)}, tuple(sorted({*writes, *map(rule_name, step.rules)}))
        )

    # ------------------------------------------------------------ all steps

    def search(self, start: State) -> State | None:
        """The best finished state of the first sweep that has one the solver agrees to. None when there is nothing left to try."""
        deepest = len(self.problem.steps) - len(start.done)
        if deepest > self.limits.depth:
            raise self.meter.stop("DEPTH")
        waiting: list[list[tuple[float, str, State]]] = [[] for _ in range(deepest + 1)]
        waiting[0].append((0.0, start.digest, start))
        seen = {start.digest}
        for _ in range(self.limits.sweeps):
            for layer in range(deepest):
                batch, waiting[layer] = waiting[layer][: self.limits.breadth], waiting[layer][self.limits.breadth :]
                self.cut = sum(map(len, waiting))
                children = [c for _, _, state in batch for c in self._expand(state, seen)]
                for score, child in zip(self._score(children), children, strict=True):
                    bisect.insort(waiting[layer + 1], (-score, child.digest, child), key=lambda w: w[:2])
                if children:
                    self.meter.depth = max(self.meter.depth, layer + 1)
            while waiting[-1]:
                state = waiting[-1].pop(0)[2]
                if self._agreed(state):
                    self.cut = sum(map(len, waiting))
                    return state
            self.cut = sum(map(len, waiting))
            if not self.cut:
                return None
        raise self.meter.stop("BREADTH")

    def _expand(self, state: State, seen: set[str]) -> list[State]:
        out = []
        for step in self.ready(state):
            options, read = self.options(state, step)
            for c in options:
                child = self.attempt(state, step, c, read)
                if child is None:
                    continue
                if child.digest in seen:
                    self.meter.repeated += 1
                    continue
                seen.add(child.digest)
                out.append(child)
        return out

    def _score(self, states: Sequence[State]) -> Sequence[float]:
        """Each state as one edit of the frozen scene, so that states with other steps done compare."""
        if not states:
            return []
        task = replace(self.problem.task, constraints=self.problem.rules(), candidates=())
        whole = [make([o for r in s.done for o in r.candidate.ops], {k: t for r in s.done for k, t in r.candidate.cues.items()}) for s in states]
        scores, tokens = self.outside.scorer.score(task, whole, self.limits.tokens - self.meter.spent["tokens"])
        need(type(tokens) is int and tokens >= 0, "SCORE_REFUSED", "a scorer has to say what it used")
        self.meter.pay("tokens", tokens)
        need(finite(scores, len(states)), "SCORE_REFUSED", "a scorer must give one finite number for each state")
        return scores

    def _agreed(self, state: State) -> bool:
        """The solver shares no code with the hard checks. What it has no word for is listed and left to them."""
        solver, p = self.outside.solver, self.problem
        if solver is None:
            return True
        self.meter.pay("tool_calls")
        timing = replace(p.task.timing, cues=state.cues)
        q = ask_again(replace(p.task, scene=state.scene, constraints=p.rules(), timing=timing, candidates=()), Search())
        found = solve(solver, q.raw, self.meter.check)
        self.confirmed = {
            "program": {"id": solver.name, "sha256": solver.sha256}, "questionSha256": q.sha256, "answerSha256": found.answer_sha256,
            "status": found.status, "leftToHardChecks": [c.to_json() for c in q.left],
        }  # fmt: skip
        if [a.id for a in found.alternatives] == [UNCHANGED]:
            return True
        self.meter.kept_out["solver"] += 1
        return False

    # ------------------------------------------------------------ the answer

    def still(self) -> None:
        """The scene and the rights as they are now."""
        self.meter.check()
        live, p = self.outside.live(), self.problem
        need(live.scene == revision_of(p.task) and live.document_sha256 == p.document_sha256, "STALE_REVISION", "the scene has changed")
        need(live.epoch == p.epoch, "PERMISSION_CHANGED", "a right was taken back since the question")

    def end(
        self, status: Status, reason: str | None, about: Sequence[str] = (), steps: Sequence[Receipt] = (), more: Mapping[str, Json] = NOTHING
    ) -> Plan:
        p, m, scorer = self.problem, self.meter, self.outside.scorer
        return Plan(status, reason, tuple(about), tuple(steps), {
            "scene": {
                "projectId": p.project, "sceneId": p.task.scene.id, "revision": p.task.scene.revision, "sha256": p.task.scene.digest(),
                "documentSha256": p.document_sha256,
            },
            "epoch": p.epoch, "problemSha256": problem_digest(p),
            "search": {
                "limits": self.limits.to_json(), "nodes": m.spent["nodes"], "toolCalls": m.spent["tool_calls"], "tokens": m.spent["tokens"],
                "cost": m.cost, "depth": m.depth, "repeatedStates": m.repeated, "waiting": self.cut, "keptOut": dict(sorted(m.kept_out.items())),
            },
            "scorer": {"id": scorer.id, "learned": scorer.learned}, "solver": self.confirmed, **more,
        })  # fmt: skip

    def guarded(self, work: Callable[[], Plan]) -> Plan:
        """Whatever is refused on the way becomes the reason. A limit that is reached says nothing about what is possible."""
        try:
            need(self.outside.enabled, "SEARCH_DISABLED", "nobody turned the search on")
            self.still()
            if found := obstacle(self.problem):
                return self.end(*found)
            return work()
        except Refusal as refusal:
            if refusal.code == "BUDGET_EXCEEDED":
                return self.end("exhausted", self.meter.over or "SOLVER_TIME")
            return self.end("cancelled" if refusal.code == "CANCELLED" else "refused", refusal.code)

    def finish(self, start: State, more: Mapping[str, Json] = NOTHING) -> Plan:
        found = self.search(start)
        if found is not None:
            self.still()
            return self.end("planned", None, (), found.done, more)
        if self.meter.kept_out["solver"]:
            return self.end("refused", "SOLVER_REFUSED", more=more)
        return self.end("infeasible", "NO_ALLOWED_PLAN", more=more)


def plan(problem: Problem, outside: Outside, limits: Limits = Limits()) -> Plan:  # noqa: B008 - frozen
    """One edit for each step, each checked on the scene that the ones before it leave. Or the reason for having none."""
    s = Searcher(problem, outside, limits)
    return s.guarded(lambda: s.finish(s.root()))
