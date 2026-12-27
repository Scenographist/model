"""Numbers about one candidate. Frozen by name and version before any model sees them.

The first seven are the product's, in the order of `evals/ranker/recipe.v1.json`.
Labels are not an input here, and cannot be: this module does not import them.
"""

import math
from collections.abc import Sequence
from dataclasses import dataclass

from .candidates import Candidate
from .scene import PRODUCT_RULES, SUPPORTED_OPS, TICKS_PER_SECOND, constraint_failures, footprint_gap, scene_violations, unknown_constraints
from .schema import Task, judge, open_questions

FEATURE_VERSION = "scene-cue-features/2"
PRODUCT_FEATURES = (
    "valid", "violations", "constraintFailures", "failureDelta", "opCount", "moved", "unsupportedOps",
)  # fmt: skip
CANDIDATE_FEATURES = (
    *PRODUCT_FEATURES,
    "distanceMissMetres", "heightMissMetres", "cueMissSeconds", "missImprovement", "tightestSlackMetres",
    "objectsTouched", "neighbourChangeMetres", "openQuestions", "otherRuleFailures",
    *(f"op:{o}" for o in SUPPORTED_OPS), "op:cue",
)  # fmt: skip
SCENE_FEATURES = (
    "logObjects", "logFloorArea", "height", "floorCovered", "clearances", "routes", "unknownRequirements", "objectives", "otherRules",
)  # fmt: skip
#: No single number may dominate because a room is large or an edit is absurd.
LIMIT = 50.0


@dataclass(frozen=True, slots=True)
class ProductFeatures:
    valid: int
    violations: int
    constraint_failures: int
    failure_delta: int
    op_count: int
    moved: float
    unsupported_ops: int = 0

    def values(self) -> tuple[float, ...]:
        return (self.valid, self.violations, self.constraint_failures, self.failure_delta, self.op_count, self.moved,
                self.unsupported_ops)  # fmt: skip


def product_features(task: Task, candidate: Candidate) -> ProductFeatures:
    """The product's `features()`, with the rules that the product knows.

    Its caller refuses unsupported operations earlier, so that count is always 0.
    """
    by_id = task.scene.by_id()
    moved = 0.0
    for op in candidate.ops:
        if op.type == "move" and op.target in by_id and isinstance(op.value, tuple):
            p = by_id[op.target].position
            moved += math.hypot(op.value[0] - p[0], op.value[2] - p[2])
    after = judge(task, candidate).after
    if after is None:
        return ProductFeatures(0, 1, 0, 1, len(candidate.ops), moved)
    rules = [c for c in task.constraints if c.kind in PRODUCT_RULES]
    before = len(scene_violations(task.scene)) + len(constraint_failures(task.scene, rules))
    broken, failed = len(scene_violations(after)), len(constraint_failures(after, rules))
    return ProductFeatures(int(broken == 0), broken, failed, broken + failed - before, len(candidate.ops), moved)


def _misses(task: Task, candidate: Candidate | None) -> tuple[float, float, float]:
    """Mean metres and seconds by which the wishes are missed, for the edited scene or for the scene as it is."""
    verdict = judge(task, candidate) if candidate else None
    scene = verdict.after if verdict and verdict.after else task.scene
    cues, by_id = (verdict.cues if verdict else task.timing.cues), scene.by_id()
    found: dict[str, list[float]] = {"distance": [], "height": [], "cue": []}
    for o in task.objectives:
        if o.kind == "cue":
            miss = abs(cues[o.refs[0]] - o.value) / TICKS_PER_SECOND
        elif o.kind == "height":
            miss = abs(by_id[o.refs[0]].position[1] - o.value)
        else:
            a, b = by_id[o.refs[0]].position, by_id[o.refs[1]].position
            miss = abs(math.hypot(a[0] - b[0], a[2] - b[2]) - o.value)
        found[o.kind].append(miss)
    d, h, c = (sum(v) / len(v) if v else 0.0 for v in found.values())
    return d, h, c


def candidate_features(task: Task, candidate: Candidate) -> tuple[float, ...]:
    verdict = judge(task, candidate)
    after = verdict.after or task.scene
    others = {c.kind for c in task.constraints} - {*PRODUCT_RULES}
    by_id, was = after.by_id(), task.scene.by_id()
    miss, before = _misses(task, candidate), _misses(task, None)
    slack = [
        footprint_gap(by_id[c.objects[0]], by_id[c.objects[1]]) - c.metres
        for c in task.constraints
        if c.kind == "min-clearance" and c.metres is not None and all(i in by_id for i in c.objects)
    ]
    touched = {o.target for o in candidate.ops} & set(by_id)
    # From the graph of rules and wishes: how far the edit moves an object away from the ones it is related to.
    pairs = [c.objects for c in task.constraints if c.kind == "min-clearance"]
    pairs += [o.refs for o in task.objectives if o.kind == "distance"]
    change = 0.0
    for a, b in sorted({(p[0], p[1]) for p in pairs}):
        if touched & {a, b} and a in by_id and b in by_id:
            change += abs(math.dist(by_id[a].position, by_id[b].position) - math.dist(was[a].position, was[b].position))
    kinds = [o.type for o in candidate.ops]
    values = (
        *product_features(task, candidate).values(), *miss, sum(before) - sum(miss), min(slack, default=0.0),
        len(touched), change, len(open_questions(task, candidate)),
        sum(w["code"] in others for w in verdict.witnesses), *(kinds.count(o) for o in SUPPORTED_OPS),
        len(candidate.cues),
    )  # fmt: skip
    return tuple(max(-LIMIT, min(LIMIT, float(v))) for v in values)


def scene_features(task: Task) -> tuple[float, ...]:
    s = task.scene
    floor = s.bounds[0] * s.bounds[1]
    rules = [c.kind for c in task.constraints]
    return (
        math.log1p(len(s.objects)), math.log1p(floor), min(LIMIT, s.bounds[2]),
        min(1.0, sum(o.size[0] * o.size[1] for o in s.objects) / floor), rules.count("min-clearance"),
        rules.count("route-order"), len(unknown_constraints(task.constraints)),
        len(task.objectives), sum(k not in PRODUCT_RULES for k in rules),
    )  # fmt: skip


def table(task: Task) -> tuple[Sequence[float], list[tuple[float, ...]]]:
    return scene_features(task), [candidate_features(task, c) for c in task.candidates]
