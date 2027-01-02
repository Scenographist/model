"""Plans again after something changed, and leaves alone what doesn't depend on it.

A receipt names the facts that its step was judged on. A step is planned again when one of those facts changed, when its own
definition changed, when it needs such a step, or when it read something that such a step had written before it. All others
are tried once more on the new scene and stay, byte for byte, if they are still allowed.
"""

from collections.abc import Mapping, Sequence

from ...canonical import Json
from ...errors import need
from .problem import Limits, Problem, Step
from .run import Outside, Plan, Receipt, Searcher, State


def touched(old: Sequence[Receipt], steps: Mapping[str, Step], facts: Mapping[str, str], failed: set[str]) -> set[str]:
    """Steps of the old plan that can't stay. `old` is in the order in which the steps were done."""
    out = set(failed)
    written: set[str] = set()
    for r in old:
        step = steps.get(r.step)
        gone = step is None or step.definition() != r.definition or any(facts.get(n) != d for n, d in r.reads.items())
        # A step comes after all that it needs, so one pass finds every descendant.
        if gone or r.step in out or written & set(r.reads) or (step and out & {*step.needs}):
            out.add(r.step)
            written |= set(r.writes)
    return out


def _again(s: Searcher, kept: Sequence[Receipt], steps: Mapping[str, Step]) -> State | str:
    """The new scene with the kept steps done, or the first step that is no longer allowed."""
    state = s.root()
    for r in kept:
        step = steps[r.step]
        options, read = s.options(state, step)
        after = s.attempt(state, step, r.candidate, read) if any(c == r.candidate for c in options) else None
        if after is None or after.done[-1].to_json() != r.to_json():
            return r.step
        state = after
    return state


def replan(old: Plan, problem: Problem, outside: Outside, limits: Limits = Limits()) -> Plan:  # noqa: B008 - frozen
    """The old plan for the new problem. `replanned` in the answer says which steps stayed and which were planned again."""
    s = Searcher(problem, outside, limits)

    def work() -> Plan:
        need(old.status == "planned", "NOTHING_TO_REVISE", "there is no finished plan to start from")
        scope = old.body.get("scene")
        need(
            isinstance(scope, Mapping) and scope.get("projectId") == s.problem.project and scope.get("sceneId") == s.problem.task.scene.id,
            "PLAN_SCOPE",
            "the prior plan belongs to another project or scene",
        )
        assert isinstance(scope, Mapping)  # noqa: S101 - narrowed by the scope check
        prior_revision, prior_epoch = scope.get("revision"), old.body.get("epoch")
        need(
            type(prior_revision) is int
            and prior_revision <= s.problem.task.scene.revision
            and type(prior_epoch) is int
            and prior_epoch <= s.problem.epoch,
            "PLAN_AHEAD",
            "the prior plan names a later scene revision or authority epoch",
        )
        start, steps, failed = s.root(), {x.id: x for x in s.problem.steps}, set[str]()
        while True:
            gone = touched(old.steps, steps, s.facts, failed)
            kept = [r for r in old.steps if r.step not in gone]
            tried = _again(s, kept, steps)
            if isinstance(tried, State):
                start = tried
                break
            failed.add(tried)
        ids = [r.step for r in kept]
        said: dict[str, Json] = {"replanned": {"from": old.to_json()["sha256"], "kept": [*ids], "revised": sorted(set(steps) - set(ids))}}
        made = s.finish(start, said)
        if made.status == "infeasible" and kept:
            # That is only shown for the steps that were free. Whether to give up a good step is not decided here.
            return s.end("blocked", "KEPT_STEPS_IN_THE_WAY", ids, more=said)
        return made

    return s.guarded(work)
