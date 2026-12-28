"""What a search over several dependent steps is given, and what stops it before it starts.

A step names the edits it may use by id, or a generator that works them out from the scene that the earlier steps leave
behind. `Problem` is an input of this package and no plan format: the product owns that one.
"""

from collections.abc import Callable, Mapping, Sequence
from dataclasses import dataclass, field, replace
from typing import Literal

from ...canonical import Json, canonical, digest_of, sha256_hex
from ...data.candidates import Candidate, candidate_id
from ...data.scene import Constraint, unknown_constraints
from ...data.schema import Task
from ...errors import need
from ..pipeline import FIELDS
from ..tools import TOOLS

type Status = Literal["planned", "blocked", "asked", "refused", "infeasible", "exhausted", "cancelled"]
#: Asks one of the read-only tools about the scene as it is before the step. Every call is counted and limited.
type Ask = Callable[[str, Mapping[str, str]], Json]
type Generator = Callable[[Ask], Sequence[Candidate]]


@dataclass(frozen=True, slots=True)
class Step:
    id: str
    needs: tuple[str, ...] = ()
    #: Ids of offered edits. Either these or a generator.
    allowed: tuple[str, ...] = ()
    generator: str | None = None
    #: Hard rules that hold from this step on. The rules of the task hold after every step.
    rules: tuple[Constraint, ...] = ()
    #: What nobody has decided yet.
    unresolved: tuple[str, ...] = ()
    #: Id of an edit, or name of the generator, to the outside facts that it rests on.
    sources: Mapping[str, tuple[str, ...]] = field(default_factory=dict)

    def definition(self) -> str:
        return digest_of({
            "id": self.id, "needs": list(self.needs), "allowed": list(self.allowed), "generator": self.generator,
            "rules": [c.to_json() for c in self.rules], "sources": {k: list(v) for k, v in self.sources.items()},
        })  # fmt: skip


@dataclass(frozen=True, slots=True)
class Problem:
    project: str
    #: The frozen scene, the rules that always hold, the wishes, the times, and every offered edit.
    task: Task
    document_sha256: str
    epoch: int
    steps: tuple[Step, ...]
    #: What a person allowed to change: object to its fields, and cues.
    may_change: Mapping[str, frozenset[str]]
    may_retime: frozenset[str] = frozenset()
    generators: Mapping[str, Generator] = field(default_factory=dict)
    tools: frozenset[str] = frozenset(TOOLS)
    #: Outside facts that no longer count.
    withdrawn: frozenset[str] = frozenset()

    def rules(self) -> tuple[Constraint, ...]:
        return (*self.task.constraints, *(c for s in self.steps for c in s.rules))


@dataclass(frozen=True, slots=True)
class Limits:
    #: States of one layer that are expanded in a sweep.
    breadth: int = 4
    #: Sweeps from the first layer to the last. Each further one takes the best of what the breadth left out.
    sweeps: int = 16
    depth: int = 8
    #: Operations that are tried and checked.
    nodes: int = 400
    #: Questions to the scene, and confirmations by the solver.
    tool_calls: int = 200
    tokens: int = 4096
    #: In the units of `PRICES`.
    cost: int = 200_000
    seconds: float = 10.0

    def __post_init__(self) -> None:
        whole = (self.breadth, self.sweeps, self.depth, self.nodes, self.tool_calls, self.tokens, self.cost)
        most = (64, 10_000, 32, 100_000, 100_000, 1_000_000, 10**9)
        ok = all(type(v) is int and v <= m for v, m in zip(whole, most, strict=True)) and min(whole[:4]) >= 1 and min(whole) >= 0
        need(ok and 0 < self.seconds <= 120, "BUDGET_REFUSED", "a limit is outside its limits")

    def to_json(self) -> dict[str, Json]:
        return {
            "breadth": self.breadth, "sweeps": self.sweeps, "depth": self.depth, "nodes": self.nodes, "toolCalls": self.tool_calls,
            "tokens": self.tokens, "cost": self.cost, "seconds": self.seconds,
        }  # fmt: skip


#: What each thing costs. Written down by hand: a question to a program is worth about four checks, and 100 tokens one.
PRICES: Mapping[str, int] = {"nodes": 100, "tool_calls": 400, "tokens": 1}


def rule_name(c: Constraint) -> str:
    return f"rule:{sha256_hex(canonical(c.to_json()))[:16]}"


def normal(p: Problem) -> Problem:
    """One order for everything that has none, so that the order of arrival can't change a result."""

    def rules(found: Sequence[Constraint]) -> tuple[Constraint, ...]:
        return tuple(sorted(found, key=lambda c: canonical(c.to_json())))

    steps = [
        replace(s, needs=tuple(sorted({*s.needs})), allowed=tuple(sorted({*s.allowed})), rules=rules(s.rules), unresolved=tuple(sorted(s.unresolved)),
                sources={k: tuple(sorted(v)) for k, v in sorted(s.sources.items())})
        for s in p.steps
    ]  # fmt: skip
    task = replace(
        p.task, constraints=rules(p.task.constraints), objectives=tuple(sorted(p.task.objectives, key=lambda o: canonical(o.to_json()))),
        candidates=tuple(sorted(p.task.candidates, key=lambda c: c.id)),
    )  # fmt: skip
    return replace(p, task=task, steps=tuple(sorted(steps, key=lambda s: s.id)))


def problem_digest(p: Problem) -> str:
    t = p.task
    return digest_of({
        "project": p.project, "scene": t.scene.digest(), "document": p.document_sha256, "epoch": p.epoch, "brief": t.brief,
        "rules": [c.to_json() for c in t.constraints], "wishes": [o.to_json() for o in t.objectives], "timing": t.timing.to_json(),
        "offered": [c.id for c in t.candidates], "steps": [[s.definition(), list(s.unresolved)] for s in p.steps],
        "mayChange": {k: sorted(v) for k, v in p.may_change.items()}, "mayRetime": sorted(p.may_retime), "tools": sorted(p.tools),
        "withdrawn": sorted(p.withdrawn),
    })  # fmt: skip


def not_permitted(p: Problem, c: Candidate) -> str | None:
    """The code of what nobody allowed."""
    if any(o.id in {op.target for op in c.ops} for o in p.task.scene.objects if o.locked):
        return "OBJECT_LOCKED"
    if set(c.cues) & p.task.timing.muted:
        return "CUE_MUTED"
    fine = set(c.cues) <= p.may_retime and all(FIELDS[o.type] in p.may_change.get(o.target, frozenset()) for o in c.ops)
    return None if fine else "NOT_PERMITTED"


def usable(p: Problem, s: Step) -> tuple[str, ...]:
    """The allowed ids, or the generator, without those that rest on a withdrawn fact."""
    return tuple(i for i in (s.allowed or (s.generator or "",)) if not p.withdrawn & {*s.sources.get(i, ())})


def _in_a_cycle(steps: Mapping[str, Step]) -> list[str]:
    left = {i: {*s.needs} for i, s in steps.items()}
    while free := [i for i, needs in left.items() if not needs & set(left)]:
        for i in free:
            del left[i]
    return sorted(left)


def obstacle(p: Problem) -> tuple[Status, str, list[str]] | None:
    """Why no search may start: status, code, and the steps or names it is about. Expects the normal order."""
    by = {s.id: s for s in p.steps}
    offered = {c.id: c for c in p.task.candidates}
    known, cues = set(p.task.scene.by_id()), set(p.task.timing.cues)

    def lost(refs: Sequence[str], kind: str) -> list[str]:
        return [r for r in refs if r not in (cues if kind in ("cue", "cue-gap") else known)]

    foreign = [r for c in p.rules() for r in lost(c.objects, c.kind)] + [r for o in p.task.objectives for r in lost(o.refs, o.kind)]
    made_up = [i for s in p.steps for i in s.allowed if i not in offered or candidate_id(offered[i].ops, offered[i].cues) != i]
    faults: list[tuple[str, list[str]]] = [
        ("NO_STEPS", [] if p.steps else [p.task.scene.id]),
        ("DUPLICATE_STEP", sorted({s.id for s in p.steps if [x.id for x in p.steps].count(s.id) > 1})),
        ("MISSING_DEPENDENCY", sorted({n for s in p.steps for n in s.needs if n not in by})),
        ("DEPENDENCY_CYCLE", _in_a_cycle(by)),
        ("UNKNOWN_REFERENCE", sorted({*foreign})),
        ("NO_CANDIDATES", [s.id for s in p.steps if bool(s.allowed) is (s.generator is not None)]),
        ("UNKNOWN_CANDIDATE", sorted({*made_up, *(s.generator for s in p.steps if s.generator and s.generator not in p.generators)})),
        ("FACT_WITHDRAWN", [s.id for s in p.steps if not usable(p, s)]),
    ]  # fmt: skip
    for code, about in faults:
        if about:
            return "blocked", code, about
    for i in sorted({i for s in p.steps for i in s.allowed}):
        if code_ := not_permitted(p, offered[i]):
            return "refused", code_, [i]
    open_ = [f"{s.id}: {name}" for s in p.steps for name in s.unresolved]
    if open_:
        return "asked", "UNRESOLVED_SLOT", open_
    # A rule without its number can't be checked, so nothing that it is about may change.
    unknown = [c for c in unknown_constraints(p.rules()) if {*c.objects} & (p.may_retime if c.kind == "cue-gap" else {*p.may_change})]
    return ("asked", "UNKNOWN_REQUIREMENT", sorted({" and ".join(c.objects) for c in unknown})) if unknown else None


def facts(p: Problem) -> dict[str, str]:
    """Everything a step can rest on, by name, with a digest of what it says now."""
    scene, timing = p.task.scene, p.task.timing
    out = {f"object:{o.id}": digest_of(o.to_json()) for o in scene.objects}
    out |= {f"cue:{i}": digest_of([t, i in timing.muted]) for i, t in timing.cues.items()}
    out |= {rule_name(c): "holds" for c in p.rules()}
    out |= {f"source:{i}": "withdrawn" for i in p.withdrawn}
    out["room"] = digest_of([list(scene.bounds), scene.discipline, timing.duration])
    out["objects"] = digest_of([o.to_json() for o in scene.objects])
    return out
