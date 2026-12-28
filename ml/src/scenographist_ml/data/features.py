"""Numbers about one candidate. Frozen by name and version before any model sees them.

The first seven are the product's, in the order of `evals/ranker/recipe.v1.json`.
Labels are not an input here, and cannot be: this module does not import them.
"""

import math
from collections.abc import Mapping, Sequence
from dataclasses import dataclass

from .candidates import Candidate
from .scene import (
    KINDS,
    PRODUCT_RULES,
    SUPPORTED_OPS,
    TICKS_PER_SECOND,
    Scene,
    box,
    constraint_failures,
    eye,
    footprint_gap,
    scene_violations,
    unknown_constraints,
)
from .schema import Task, Verdict, judge, open_questions

FEATURE_VERSION = "scene-cue-features/3"
PRODUCT_FEATURES = (
    "valid", "violations", "constraintFailures", "failureDelta", "opCount", "moved", "unsupportedOps",
)  # fmt: skip
CANDIDATE_FEATURES = (
    *PRODUCT_FEATURES,
    "distanceMissMetres", "heightMissMetres", "cueMissSeconds", "missImprovement", "tightestSlackMetres",
    "objectsTouched", "neighbourChangeMetres", "openQuestions", "otherRuleFailures",
    *(f"op:{o}" for o in SUPPORTED_OPS), "op:cue",
    "worstMiss", "tightestSightMetres", "tightestCueSeconds", "lightsTouched", "camerasTouched",
)  # fmt: skip
SCENE_FEATURES = (
    "logObjects", "logFloorArea", "height", "floorCovered", "clearances", "routes", "unknownRequirements", "objectives", "otherRules",
    "lockedShare", "childShare", "sightRules", "zoneRules", "cueRules", "lights", "cameras",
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


@dataclass(frozen=True, slots=True)
class Before:
    """What is the same for every candidate of a task, so that it is measured once."""

    #: Broken rules of the scene as it is, as the product counts them.
    broken: int
    misses: tuple[float, float, float]


def before(task: Task) -> Before:
    rules = [c for c in task.constraints if c.kind in PRODUCT_RULES]
    return Before(len(scene_violations(task.scene)) + len(constraint_failures(task.scene, rules)), _misses(task, None))


def product_features(task: Task, candidate: Candidate, verdict: Verdict | None = None, known: Before | None = None) -> ProductFeatures:
    """The product's `features()`, with the rules that the product knows.

    Its caller refuses unsupported operations earlier, so that count is always 0.
    """
    by_id = task.scene.by_id()
    moved = 0.0
    for op in candidate.ops:
        if op.type == "move" and op.target in by_id and isinstance(op.value, tuple):
            p = by_id[op.target].position
            moved += math.hypot(op.value[0] - p[0], op.value[2] - p[2])
    after = (verdict or judge(task, candidate)).after
    if after is None:
        return ProductFeatures(0, 1, 0, 1, len(candidate.ops), moved)
    was = known or before(task)
    rules = [c for c in task.constraints if c.kind in PRODUCT_RULES]
    broken, failed = len(scene_violations(after)), len(constraint_failures(after, rules))
    return ProductFeatures(int(broken == 0), broken, failed, broken + failed - was.broken, len(candidate.ops), moved)


def wish_misses(task: Task, candidate: Candidate | None, verdict: Verdict | None = None) -> list[float]:
    """Metres or seconds by which each wish is missed, for the edited scene or for the scene as it is."""
    verdict = (verdict or judge(task, candidate)) if candidate else None
    scene = verdict.after if verdict and verdict.after else task.scene
    cues, by_id = (verdict.cues if verdict else task.timing.cues), scene.by_id()
    out = []
    for o in task.objectives:
        if o.kind == "cue":
            miss = abs(cues[o.refs[0]] - o.value) / TICKS_PER_SECOND
        elif o.kind == "height":
            miss = abs(by_id[o.refs[0]].position[1] - o.value)
        else:
            a, b = by_id[o.refs[0]].position, by_id[o.refs[1]].position
            miss = abs(math.hypot(a[0] - b[0], a[2] - b[2]) - o.value)
        out.append(miss)
    return out


def _misses(task: Task, candidate: Candidate | None, each: Sequence[float] | None = None) -> tuple[float, float, float]:
    """The mean for each kind of wish."""
    found: dict[str, list[float]] = {"distance": [], "height": [], "cue": []}
    for o, miss in zip(task.objectives, wish_misses(task, candidate) if each is None else each, strict=True):
        found[o.kind].append(miss)
    d, h, c = (sum(v) / len(v) if v else 0.0 for v in found.values())
    return d, h, c


def _sight(scene: Scene, pairs: Sequence[tuple[str, ...]]) -> float:
    """Metres between a line that has to stay free and the nearest solid box, at 33 points along it. At most 2."""
    by_id, least = scene.by_id(), 2.0
    for a, b in ((by_id[p[0]], by_id[p[1]]) for p in pairs if all(i in by_id for i in p)):
        start, end = eye(a), eye(b)
        (nx, fx), (ny, fy), (nz, fz) = ((min(s, e), max(s, e)) for s, e in zip(start, end, strict=True))
        for low, high in (box(o) for o in scene.objects if o.id not in (a.id, b.id) and KINDS[o.kind][0]):
            # No point of the line can be nearer than the box around the line. Rounding up here could lose a last digit.
            apart = (max(low[0] - fx, 0.0, nx - high[0]), max(low[1] - fy, 0.0, ny - high[1]), max(low[2] - fz, 0.0, nz - high[2]))
            if math.sqrt(sum(v * v for v in apart)) > least + 1e-9:
                continue
            for i in range(33):
                at = [s + (e - s) * i / 32 for s, e in zip(start, end, strict=True)]
                least = min(least, math.sqrt(sum(max(lo - v, 0.0, v - hi) ** 2 for lo, v, hi in zip(low, at, high, strict=True))))
    return least


def candidate_features(task: Task, candidate: Candidate, verdict: Verdict | None = None, known: Before | None = None) -> tuple[float, ...]:
    """`verdict` is that of `judge` for this very pair, and `known` that of `before`, where a caller has them."""
    verdict, known = verdict or judge(task, candidate), known or before(task)
    after = verdict.after or task.scene
    others = {c.kind for c in task.constraints} - {*PRODUCT_RULES}
    by_id, was = after.by_id(), task.scene.by_id()
    each = wish_misses(task, candidate, verdict)
    miss = _misses(task, candidate, each)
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
    sights = [c.objects for c in task.constraints if c.kind == "sightline"]
    cues = verdict.cues
    waits = [(cues[b] - cues[a] - c.ticks) / TICKS_PER_SECOND for c in task.constraints if c.kind == "cue-gap" and c.ticks is not None
             for a, b in [c.objects] if a in cues and b in cues]  # fmt: skip
    values = (
        *product_features(task, candidate, verdict, known).values(), *miss, sum(known.misses) - sum(miss), min(slack, default=0.0),
        len(touched), change, len(open_questions(task, candidate)),
        sum(w["code"] in others for w in verdict.witnesses), *(kinds.count(o) for o in SUPPORTED_OPS),
        len(candidate.cues),
        max(each, default=0.0), _sight(after, sights) if sights else 0.0, min(waits, default=0.0),
        sum(was[i].group == "lights" for i in touched), sum(was[i].kind == "camera" for i in touched),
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
        sum(o.locked for o in s.objects) / max(1, len(s.objects)), sum(o.parent is not None for o in s.objects) / max(1, len(s.objects)),
        rules.count("sightline") + rules.count("hidden"), rules.count("inside-zone") + rules.count("outside-zone"), rules.count("cue-gap"),
        sum(o.group == "lights" for o in s.objects), sum(o.kind == "camera" for o in s.objects),
    )  # fmt: skip


def table(task: Task, verdicts: Mapping[str, Verdict] | None = None) -> tuple[Sequence[float], list[tuple[float, ...]]]:
    """`verdicts` are those of `judge` by candidate id, from whoever has checked the same task already."""
    known = before(task)
    return scene_features(task), [candidate_features(task, c, (verdicts or {}).get(c.id), known) for c in task.candidates]
