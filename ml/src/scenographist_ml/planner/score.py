"""Scorers that a person can read. Each gives one number per candidate; none decides what is allowed."""

import math
from collections.abc import Callable, Mapping, Sequence
from random import Random

from ..canonical import sha256_hex
from ..data.candidates import Candidate
from ..data.features import CANDIDATE_FEATURES, before, candidate_features, product_features
from ..data.schema import Task

type Scorer = Callable[[Task, Sequence[Candidate]], Sequence[float]]


def product_reference(task: Task, candidates: Sequence[Candidate]) -> list[float]:
    """The product's `referenceScore`: fewer broken rules, fewer operations, less movement."""
    out, known = [], before(task)
    for c in candidates:
        f = product_features(task, c, None, known)
        good = f.valid and not f.unsupported_ops
        score = -10 * f.constraint_failures - 2 * f.failure_delta - 0.5 * f.op_count - 0.1 * f.moved
        out.append(score if good else -1000.0)
    return out


#: Points lost for each unit of a feature. Chosen by hand from the meaning of the units, not fitted to labels.
WISH_WEIGHTS: Mapping[str, float] = {
    "distanceMissMetres": 1.0, "heightMissMetres": 1.0, "cueMissSeconds": 1.0, "objectsTouched": 0.1, "op:cue": 0.1, "moved": 0.05,
}  # fmt: skip


def wishes(task: Task, candidates: Sequence[Candidate]) -> list[float]:
    """Meets the brief's distances, heights and cue times best, and changes little."""
    known = before(task)
    rows = [dict(zip(CANDIDATE_FEATURES, candidate_features(task, c, None, known), strict=True)) for c in candidates]
    return [-sum(weight * row[name] for name, weight in WISH_WEIGHTS.items()) for row in rows]


def explain_wishes(task: Task, candidate: Candidate) -> list[str]:
    """What the score of `wishes` is made of, largest loss first."""
    row = dict(zip(CANDIDATE_FEATURES, candidate_features(task, candidate), strict=True))
    parts = sorted(((WISH_WEIGHTS[n] * row[n], n) for n in WISH_WEIGHTS if row[n]), reverse=True)
    return [f"{name} {row[name]:.3f} costs {lost:.3f}" for lost, name in parts] or ["meets every wish without a change"]


def shuffled(task: Task, candidates: Sequence[Candidate]) -> list[float]:
    """A negative control: numbers that depend on the ids only."""
    r = Random(int(sha256_hex("shuffled/1:" + ",".join(sorted(c.id for c in candidates)))[:16], 16))  # noqa: S311
    drawn = {i: r.random() for i in sorted(c.id for c in candidates)}
    return [drawn[c.id] for c in candidates]


def worst_first(task: Task, candidates: Sequence[Candidate]) -> list[float]:
    """A negative control that must do worse than chance."""
    return [-s for s in wishes(task, candidates)]


#: The first version did not count changed cues, so an edit that moved a cue for nothing tied with one that did not.
WISHES = "wishes/2"
BASELINES: Mapping[str, Scorer] = {
    WISHES: wishes, "product-reference/1": product_reference, "shuffled/1": shuffled, "worst-first/2": worst_first,
}  # fmt: skip


def finite(scores: Sequence[float], count: int) -> bool:
    return len(scores) == count and all(isinstance(s, int | float) and math.isfinite(s) for s in scores)
