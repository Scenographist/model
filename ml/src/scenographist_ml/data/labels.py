"""Labels for the synthetic data: hard checks, and a preference that is a written formula.

The preference stands in for a person's taste so that ranking code has something
to be measured with. It says nothing about what a designer prefers, and a model
that learns it has learned this formula.
"""

import math

from .candidates import Candidate
from .schema import CandidateLabel, Labels, Sample, Task, Verdict, cue_error_seconds, judge, open_questions, sample_digest

#: Metres, metres and seconds at which half of a wish is lost.
HALF_LOST = {"distance": 0.8, "height": 0.4, "cue": 0.5}


def wish_error(task: Task, verdict: Verdict, index: int) -> float:
    o = task.objectives[index]
    if o.kind == "cue":
        return cue_error_seconds(Task(task.scene, "", (), (o,), task.timing, ()), verdict.cues) or 0.0
    assert verdict.after is not None  # noqa: S101 - for the type checker, only feasible candidates come here
    by_id = verdict.after.by_id()
    a = by_id[o.refs[0]].position
    if o.kind == "height":
        return abs(a[1] - o.value)
    b = by_id[o.refs[1]].position
    return abs(math.hypot(a[0] - b[0], a[2] - b[2]) - o.value)


def utility(task: Task, candidate: Candidate, verdict: Verdict) -> float:
    """From 1 (every wish met by the smallest edit) downwards."""
    lost = 0.0
    for i, o in enumerate(task.objectives):
        error = wish_error(task, verdict, i)
        lost += error / (error + HALF_LOST[o.kind])
    before = task.scene.by_id()
    moved = 0.0
    for op in candidate.ops:
        if op.type == "move" and isinstance(op.value, tuple):
            moved += math.dist(op.value, before[op.target].position)
    touched = len({o.target for o in candidate.ops}) + len(candidate.cues)
    return 1 - lost / max(1, len(task.objectives)) - 0.06 * math.log1p(moved) - 0.04 * max(0, touched - 1)


def grade(value: float) -> int:
    return 3 if value > 0.75 else 2 if value > 0.5 else 1


def label(sample: Sample) -> Labels:
    task = sample.task
    out: dict[str, CandidateLabel] = {}
    open_, usable = False, False
    for c in task.candidates:
        v = judge(task, c)
        asks = bool(open_questions(task, c))
        open_ |= v.feasible and asks
        usable |= v.feasible and not asks
        g = grade(utility(task, c, v)) if v.feasible else 0
        out[c.id] = CandidateLabel(v.feasible, v.witnesses, g, cue_error_seconds(task, v.cues) if v.feasible else None)
    reason = None if usable else "unknown-requirement" if open_ else "no-feasible-candidate"
    return Labels(sample.id, sample_digest(sample), "rank" if usable else "abstain", reason, out)
