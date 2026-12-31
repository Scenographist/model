"""The network in other arithmetic, against itself in float32. Random weights only: no ranker here is trained.

A variant is measured where this processor has its instructions, and is reported as blocked where it doesn't.
"""

import copy
import resource
import sys
import time
from collections.abc import Callable, Mapping, Sequence
from dataclasses import dataclass, replace
from typing import Any

import torch
from torch import Tensor, nn

from ..canonical import Json
from ..data.files import frozen
from ..data.schema import Labels, Task
from ..errors import Refusal, need
from ..evaluation.metrics import ndcg, quantile
from ..ranker.batch import Batch, inputs
from ..ranker.model import Ranker, build
from ..runtime.tensors import environment

#: What nobody measured here, and what it would need. No number stands in for it.
BLOCKED: Mapping[str, str] = {
    "cuda": "no such device here", "mps": "no such device here", "calibration": "needs a trained ranker with a permission",
    "distillation": "needs an admitted teacher and a corpus with rights", "static int8": "needs calibration data and a trained ranker",
}  # fmt: skip


@dataclass(frozen=True, slots=True)
class Variant:
    name: str
    score: Callable[[Batch], Tensor]
    #: Bytes of its parameters.
    size: int


def _bytes(model: nn.Module) -> int:
    return sum(p.numel() * p.element_size() for p in (*model.parameters(), *model.buffers()))


def _cast(model: Ranker, dtype: torch.dtype) -> Callable[[Batch], Tensor]:
    """Weights and features in fewer bits. The scale of the features is applied before that, where it was fitted."""
    small = copy.deepcopy(model).to(dtype)

    def score(b: Batch) -> Tensor:
        # `_scaled` cuts at ten spreads, so nothing overflows half precision afterwards.
        eased = replace(b, scene=model._scaled("scene", b.scene).to(dtype), candidates=model._scaled("candidate", b.candidates).to(dtype))
        out = small.raw(eased).float()
        need(bool(torch.isfinite(out[b.mask]).all()), "NOT_FINITE", "a score is not finite")
        return out.masked_fill(~b.mask, -torch.inf)

    return score


def _int8(model: Ranker) -> Variant:
    """Whole numbers of 8 bits for the weights, one scale for each row, multiplied out again before use.

    It is what storing in int8 costs in precision. It saves space and no time.
    """
    small = copy.deepcopy(model)
    size = 0
    for name, p in small.named_parameters():
        if p.dim() < 2:
            size += p.numel() * 4
            continue
        step = p.detach().abs().amax(1, keepdim=True).clamp(min=1e-12) / 127
        whole = (p.detach() / step).round().clamp(-127, 127).to(torch.int8)
        need(bool(torch.isfinite(step).all()), "NOT_FINITE", name)
        p.data = whole.to(p.dtype) * step
        size += whole.numel() + step.numel() * 4
    size += sum(b.numel() * b.element_size() for b in small.buffers())
    return Variant("int8 weights", small, size)


def variants(model: Ranker) -> tuple[list[Variant], dict[str, str]]:
    """Those that run here, the reference first, and why the others don't."""
    out = [Variant("float32", model, _bytes(model))]
    blocked = dict(BLOCKED)
    for name, dtype in (("bfloat16", torch.bfloat16), ("float16", torch.float16)):
        try:
            score = _cast(model, dtype)
            small = sum(p.numel() for p in model.parameters()) * 2 + sum(b.numel() * b.element_size() for b in model.buffers())
            out.append(Variant(name, score, small))
        except (RuntimeError, Refusal) as fault:  # pragma: no cover - another build of PyTorch
            blocked[name] = str(fault)[:120]
    out.append(_int8(model))
    try:
        example = _example(model)
        exported = torch.export.export(_Raw(model), example, strict=False).module()
        out.append(Variant("exported float32", lambda b: _masked(exported(*_scaled(model, b)), b), _bytes(model)))
    except Exception as fault:  # pragma: no cover - whatever the exporter can't do is a finding, not a fault
        blocked["exported float32"] = str(fault).splitlines()[0][:120]
    return out, blocked


class _Raw(nn.Module):
    """The network with plain tensors, which is what an exporter can take."""

    def __init__(self, model: Ranker) -> None:
        super().__init__()
        self.model = model

    def forward(self, scene: Tensor, candidates: Tensor, mask: Tensor) -> Tensor:
        return self.model.raw(Batch(scene, candidates, mask, mask))


def _scaled(model: Ranker, b: Batch) -> tuple[Tensor, Tensor, Tensor]:
    return model._scaled("scene", b.scene), model._scaled("candidate", b.candidates), b.mask


def _masked(scores: Tensor, b: Batch) -> Tensor:
    return scores.masked_fill(~b.mask, -torch.inf)


def _example(model: Ranker) -> tuple[Tensor, Tensor, Tensor]:
    scene, candidate = model.get_buffer("scene_mean").shape[0], model.get_buffer("candidate_mean").shape[0]
    return torch.zeros(1, scene), torch.zeros(1, 14, candidate), torch.ones(1, 14, dtype=torch.bool)


def batches(pairs: Sequence[tuple[Task, Labels]], places: int = 14) -> list[tuple[Batch, Labels, Task]]:
    """One list at a time, as in use, with forbidden places masked and each padded to one width."""
    out = []
    for task, labels in pairs:
        b = inputs([task])
        more = places - b.mask.shape[1]
        need(more >= 0, "BATCH_REFUSED", "wider than the exported network")
        out.append((
            replace(b, candidates=nn.functional.pad(b.candidates, (0, 0, 0, more)), mask=nn.functional.pad(b.mask, (0, more)),
                    grades=nn.functional.pad(b.grades, (0, more))), labels, task,
        ))  # fmt: skip
    return out


def _scaling(pairs: Sequence[tuple[Task, Labels]]) -> list[Batch]:
    """The frozen training partition supplies the scale. Held rows are scored with that scale."""
    samples, labels, manifest = frozen()
    entries: Any = manifest["entries"]
    train = {e["id"] for e in entries if e["split"] == "train"}
    held_families = {e["family"] for e in entries if e["split"] != "train"}
    fitting = [s for s in samples if s.id in train and labels[s.id].expected == "rank"]
    need(not any(s.family in held_families for s in fitting), "SPLIT_LEAK", "one family is present in training and a held partition")
    need({s.task.scene.id for s in fitting}.isdisjoint(t.scene.id for t, _ in pairs), "SPLIT_LEAK", "one scene would set its own evaluation scale")
    return [inputs([s.task]) for s in fitting]


def study(pairs: Sequence[tuple[Task, Labels]], gate: Mapping[str, Any], architecture: str = "compact-set/1", rounds: int = 3) -> dict[str, Json]:
    """Each variant on each list with the weights of so many seeds."""
    own = gate["otherArithmetic"]
    scaling = _scaling(pairs)
    rows = [r for r in batches(pairs) if bool(r[0].mask.any())]
    need(bool(rows), "BATCH_REFUSED", "no scoreable held rows")
    found: dict[str, dict[str, list[float]]] = {}
    invalid: dict[str, int] = {}
    correct: dict[str, int] = {}
    sizes: dict[str, int] = {}
    changed: dict[str, int] = {}
    forbidden: dict[str, int] = {}
    blocked: dict[str, str] = {}
    for seed in range(own["seeds"]):
        model = build(architecture, seed)
        model.fit_scale(scaling)
        ways, blocked = variants(model.eval())
        with torch.inference_mode():
            wanted = [ways[0].score(b)[0] for b, _, _ in rows]
            for v in ways:
                own_rows = found.setdefault(v.name, {"error": [], "ndcg": [], "ms": []})
                sizes[v.name] = v.size
                for (b, labels, task), want in zip(rows, wanted, strict=True):
                    mask = b.mask[0]
                    try:
                        got = v.score(b)[0]
                        for _ in range(rounds - 1 if seed == 0 else 0):
                            start = time.perf_counter()
                            got = v.score(b)[0]
                            own_rows["ms"].append((time.perf_counter() - start) * 1e3)
                        need(bool(torch.isfinite(got[mask]).all()), "NOT_FINITE", "a score is not finite")
                    except Refusal as fault:
                        if fault.code != "NOT_FINITE" or v is ways[0]:
                            raise
                        invalid[v.name] = invalid.get(v.name, 0) + 1
                        own_rows["ndcg"].append(0.0)
                        continue
                    own_rows["error"].append(float((got[mask] - want[mask]).abs().max()))
                    first = int(got.argmax())
                    changed[v.name] = changed.get(v.name, 0) + int(first != int(want.argmax()))
                    forbidden[v.name] = forbidden.get(v.name, 0) + int(not mask[first])
                    order = got.masked_fill(~mask, -torch.inf).argsort(descending=True, stable=True)[: int(mask.sum())].tolist()
                    grades = [labels.candidates[task.candidates[i].id].grade for i in order]
                    correct[v.name] = correct.get(v.name, 0) + int(bool(mask[first]) and grades[0] == max(grades))
                    value = ndcg(grades, 3)
                    own_rows["ndcg"].append(value or 0.0)
    base = found["float32"]
    out: dict[str, Json] = {}
    denominator = len(base["ndcg"])
    baseline_p95 = quantile(base["ms"], 0.95)
    for name, own_rows in found.items():
        lost = (sum(base["ndcg"]) - sum(own_rows["ndcg"])) / denominator
        p50, p95 = quantile(own_rows["ms"], 0.5), quantile(own_rows["ms"], 0.95)
        error = max(own_rows["error"], default=None)
        changes, failures, not_finite = changed.get(name, 0), forbidden.get(name, 0), invalid.get(name, 0)
        benefit = 1 - p95 / baseline_p95 if baseline_p95 and p95 is not None else None
        fast_enough = benefit is not None and benefit >= gate["leastBenefit"] and p95 is not None and p95 <= gate["limitP95Ms"]
        against = [
            text for bad, text in (
                (not_finite > 0, f"a non-finite score in {not_finite} of {denominator}"),
                (changes > own["topPickChanged"], f"another first answer in {changes} of {denominator}"),
                (failures > own["notAllowedProposed"], f"a forbidden first answer in {failures}"),
                (error is not None and error > own["largestScoreError"], "a score is too far off"),
                (lost > own["ndcgLost"], "a worse order"),
            ) if bad
        ]  # fmt: skip
        out[name] = {
            "sizeBytes": sizes[name], "p50Ms": p50, "p95Ms": p95,
            "listsPerSecondAtMedian": 1000 / p50 if p50 else None, "p95LatencyBenefit": benefit,
            "largestScoreError": error, "topPickChanged": changes, "notAllowedProposed": failures, "invalidScoreRows": not_finite,
            "syntheticAccuracyAt1": correct.get(name, 0) / denominator,
            "ndcgLost": lost, "sameEnough": not against,
            "meetsArithmeticLatencyGate": not against and fast_enough,
            "against": list(against),
        }  # fmt: skip
    return {
        "trained": False, "architecture": architecture, "seeds": own["seeds"], "lists": len(rows), "threads": torch.get_num_threads(),
        "scaleSplit": "train", "scaleLists": len(scaling), "decision": "no-go",
        "processPeakRssKiB": resource.getrusage(resource.RUSAGE_SELF).ru_maxrss // (1024 if sys.platform == "darwin" else 1),
        "variants": out, "blocked": dict(blocked), "environment": dict(environment()),
    }  # fmt: skip


def threads_and_sizes(architecture: str = "compact-set/1", rounds: int = 200) -> list[Json]:
    """Time of the network alone for one to 256 lists and for one, two and four threads."""
    before = torch.get_num_threads()
    model = build(architecture, 1).eval()
    scene, candidates, mask = _example(model)
    out: list[Json] = []
    try:
        for threads in (1, 2, 4):
            torch.set_num_threads(threads)
            for lists in (1, 32, 256):
                b = Batch(scene.expand(lists, -1).clone(), candidates.expand(lists, -1, -1).clone(), mask.expand(lists, -1).clone(), mask)
                for mode in (torch.no_grad, torch.inference_mode):
                    ms = []
                    with mode():
                        for _ in range(rounds):
                            start = time.perf_counter()
                            model(b)
                            ms.append((time.perf_counter() - start) * 1e3)
                    out.append({"threads": threads, "lists": lists, "mode": mode.__name__, "p50Ms": quantile(ms, 0.5), "p95Ms": quantile(ms, 0.95)})
    finally:
        torch.set_num_threads(before)
    return out
