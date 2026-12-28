"""Runs scorers over one split and reports what they did, next to the counts behind every number."""

import time
from collections.abc import Callable, Mapping, Sequence
from dataclasses import dataclass, replace
from random import Random
from typing import Any

from ..canonical import Json, sha256_hex
from ..data.scene import scene_violations
from ..data.schema import Labels, Sample, Task, cue_error_seconds, judge
from ..planner.baseline import Response, plan, revision_of
from ..planner.score import BASELINES, WISHES, Scorer
from .metrics import family_bootstrap, mean, ndcg, quantile, share, wilson

REPORT_SCHEMA = "scenographist-model.rank-evaluation/v1"
K = 3
type Pairs = Sequence[tuple[Sample, Labels]]


@dataclass(frozen=True, slots=True)
class Row:
    sample: Sample
    labels: Labels
    response: Response
    #: Order that the scorer would give without the gate. Only this can show a scorer that likes broken edits.
    raw: tuple[str, ...]
    ndcg: float | None
    millis: float


def later(sample: Sample) -> Task | None:
    """The same room some time later: things that no candidate names have moved a little. None when that breaks it."""
    named = {o.target for c in sample.task.candidates for o in c.ops}
    r = Random(int(sha256_hex(f"later/1:{sample.id}")[:16], 16))  # noqa: S311
    objects = []
    for o in sample.task.scene.objects:
        x, y, z = o.position
        moved = replace(o, position=(round(x + 0.6 * (r.random() - 0.5), 2), y, round(z + 0.6 * (r.random() - 0.5), 2)))
        objects.append(o if o.id in named or o.locked else moved)
    scene = replace(sample.task.scene, revision=sample.task.scene.revision + 1, objects=tuple(objects))
    return None if scene_violations(scene) else replace(sample.task, scene=scene)


def run(pairs: Pairs, scorer: Scorer, name: str, *, learned: bool = False, min_margin: float = 0.0,
        clock: Callable[[], int] = time.perf_counter_ns) -> list[Row]:  # fmt: skip
    out = []
    for sample, labels in pairs:
        task = sample.task
        start = clock()
        response = plan(task, revision_of(task), scorer, name, learned=learned, min_margin=min_margin)
        millis = (clock() - start) / 1e6
        scores = scorer(task, task.candidates)
        raw = tuple(c.id for c, _ in sorted(zip(task.candidates, scores, strict=True), key=lambda p: (-p[1], p[0].id)))
        value = None
        if labels.expected == "rank":
            # Judged on the allowed candidates, in the order in which a person would see them. No answer where there
            # is one scores 0, so nobody gets better by answering only the easy tasks.
            value = ndcg([labels.candidates[r.candidate.id].grade for r in response.ranked], K) if response.reason is None else 0.0
        out.append(Row(sample, labels, response, raw, value, millis))
    return out


def report(rows: Sequence[Row]) -> dict[str, Json]:
    ranked = [r for r in rows if r.response.reason is None]
    should_rank = [r for r in rows if r.labels.expected == "rank"]
    should_abstain = [r for r in rows if r.labels.expected == "abstain"]
    shown = [(r, x.candidate) for r in ranked for x in r.response.ranked]
    accepted_bad = sum(not judge(r.sample.task, c).feasible for r, c in shown)
    first = [(r, r.response.ranked[0].candidate) for r in ranked]
    cue = [e for r, c in first if (e := cue_error_seconds(r.sample.task, {**r.sample.task.timing.cues, **c.cues})) is not None]
    kept = [judge(t, c).feasible for r, c in first if (t := later(r.sample)) is not None]
    raw_top = [r.labels.candidates[i].feasible for r in should_rank for i in r.raw[:K]]
    abstained = sum(r.response.reason is not None for r in should_abstain)
    scores = [r.ndcg for r in rows if r.ndcg is not None]
    return {
        "samples": len(rows), "families": len({r.sample.family for r in rows}), "k": K,
        "answeredFamilies": len({r.sample.family for r in ranked}),
        "ranked": len(ranked), "candidatesShown": len(shown), "acceptedHardViolations": accepted_bad,
        "ndcg": mean(scores), "ndcgCount": len(scores),
        "topIsBest": share([r.labels.candidates[c.id].grade == max(x.grade for x in r.labels.candidates.values()) for r, c in first
                            if r.labels.expected == "rank"]),
        "ungatedTopKFeasible": share(raw_top), "ungatedTopKCount": len(raw_top),
        "abstention": {"expected": len(should_abstain), "correct": abstained, "interval95": _pair(wilson(abstained, len(should_abstain))),
                       "wrong": sum(r.response.reason is not None for r in should_rank)},
        "cueErrorSeconds": mean(cue), "cueCount": len(cue),
        "retainedLater": share(kept), "retainedCount": len(kept), "kinds": _kinds(rows),
    }  # fmt: skip


def _kinds(rows: Sequence[Row]) -> dict[str, Json]:
    """One mean over all kinds can hide a kind that goes wrong. Samples read from a file don't name theirs."""
    out: dict[str, Json] = {}
    for kind in sorted({r.sample.task_family for r in rows if r.sample.task_family}):
        own = [r for r in rows if r.sample.task_family == kind]
        silent = sum(r.response.reason is not None for r in own)
        out[kind] = {"samples": len(own), "ndcg": mean([r.ndcg for r in own if r.ndcg is not None]), "noAnswer": silent}
    return out


def baselines() -> dict[str, Json]:
    """The hand-written scorers on the frozen data set. Nothing was fitted, so the test split was used for no choice."""
    from ..data.files import frozen  # noqa: PLC0415 - only this one needs the whole set

    samples, labels, manifest = frozen()
    entries: Any = manifest["entries"]
    split = {e["id"]: e["split"] for e in entries}
    out: dict[str, Json] = {"manifestSha256": manifest["sha256"]}
    for name in ("validation", "test"):
        pairs = [(s, labels[s.id]) for s in samples if split[s.id] == name]
        out[name] = compare(pairs, {n: run(pairs, scorer, n) for n, scorer in BASELINES.items()}, WISHES)
    return dict(_rounded(out))


def _rounded(value: Any) -> Any:
    """Six places, so that the last bits of another machine's logarithm do not matter."""
    if isinstance(value, Mapping):
        return {k: _rounded(v) for k, v in value.items()}
    if isinstance(value, list | tuple):
        return [_rounded(v) for v in value]
    return round(value, 6) if isinstance(value, float) else value


def _pair(v: tuple[float, float] | None) -> Json:
    return None if v is None else [v[0], v[1]]


def latency(rows: Sequence[Row]) -> dict[str, Json]:
    """Kept out of the report, because it differs from run to run."""
    times = [r.millis for r in rows]
    return {"count": len(times), "p50Ms": quantile(times, 0.5), "p95Ms": quantile(times, 0.95), "maxMs": max(times, default=None)}


def compare(pairs: Pairs, runs: Mapping[str, Sequence[Row]], reference: str) -> dict[str, Json]:
    """Every scorer on the same samples, and how far each is from the reference, family by family."""
    base = runs[reference]
    out: dict[str, Json] = {}
    for name, rows in runs.items():
        gap = [(a.sample.family, a.ndcg - b.ndcg) for a, b in zip(rows, base, strict=True) if a.ndcg is not None and b.ndcg is not None]
        found = family_bootstrap(gap)
        difference: Json = None if found is None else {"mean": found[0], "low95": found[1], "high95": found[2], "samples": len(gap)}
        out[name] = {**report(rows), "ndcgMinusReference": difference}
    return {"schema": REPORT_SCHEMA, "evidence": "synthetic", "reference": reference, "samples": len(pairs), "scorers": out}


def times(more: Mapping[str, Scorer] | None = None) -> dict[str, Json]:
    """How long each scorer took for every frozen task, on this machine and at this moment."""
    from ..data.files import frozen  # noqa: PLC0415
    from ..runtime.tensors import environment  # noqa: PLC0415

    samples, labels, manifest = frozen()
    pairs = [(s, labels[s.id]) for s in samples]
    found: dict[str, Json] = {name: latency(run(pairs, scorer, name)) for name, scorer in {**BASELINES, **(more or {})}.items()}
    return {"evidence": "measured", "data": "synthetic", "manifestSha256": manifest["sha256"], "environment": environment(), "scorers": found}
