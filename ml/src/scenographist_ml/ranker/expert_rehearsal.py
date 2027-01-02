"""Rehearse the rankers on the original synthetic expert-pair fixture without fitting weights."""

import argparse
import json
import math
from collections.abc import Mapping, Sequence
from dataclasses import dataclass, field
from itertools import batched
from pathlib import Path
from statistics import fmean
from tempfile import TemporaryDirectory

import torch
from torch import Tensor

from ..canonical import Json, digest_of
from ..data.expert_fixture import write
from ..data.expert_pairs import List, export, read_lists
from ..errors import need
from ..evaluation.metrics import mean, ndcg
from ..planner.baseline import gate
from ..planner.score import WISHES, wishes
from ..relational.graph import RELATIONS, graphs
from ..relational.model import NAME
from ..relational.model import build as build_relational
from ..runtime.tensors import deterministic, environment
from .batch import NOBODY_SAID, by_people
from .calibrate import choose_margin
from .checkpoint import code_digest, state_digest
from .loop import backward
from .loss import listwise_softmax, pairwise_logistic
from .model import Ranker, build, parameters
from .report import TARGET

SEED = 7
BATCH = 4
CLIP = 1.0


@dataclass
class _Metrics:
    comparisons: int = 0
    correct: int = 0
    ties: int = 0
    unknown_first: int = 0
    qualities: list[float] = field(default_factory=list)
    margins: list[tuple[float, bool]] = field(default_factory=list)

    def add(self, one: List, scores: Mapping[str, float]) -> None:
        allowed = {c.id for c in gate(one.task).passed}
        need(scores.keys() == allowed and all(map(math.isfinite, scores.values())), "REHEARSAL_BROKEN", "scores must match the hard gate")
        grades = one.grades()
        for preferred, other in one.said:
            self.comparisons += 1
            self.correct += scores[preferred] > scores[other]
            self.ties += scores[preferred] == scores[other]
        order = sorted(scores, key=lambda candidate: (-scores[candidate], candidate))
        if not grades:
            return
        found = ndcg([grades[candidate] for candidate in order if candidate in grades], 3)
        if found is not None:
            self.qualities.append(found)
        # Confidence uses the whole eligible pool. An unjudged winner supplies no correctness label.
        if order[0] not in grades:
            self.unknown_first += 1
        elif len(order) > 1:
            self.margins.append((scores[order[0]] - scores[order[1]], grades[order[0]] == 1))

    def result(self) -> dict[str, Json]:
        margin = choose_margin(self.margins, TARGET)
        return {
            "decidedPairs": self.comparisons,
            "pairwiseAccuracy": (self.correct + self.ties / 2) / self.comparisons if self.comparisons else None,
            "pairwiseTies": self.ties,
            "judgedOnlyNdcgAt3": mean(self.qualities),
            "listsWithJudgedNdcg": len(self.qualities),
            "unjudgedFirst": self.unknown_first,
            "diagnosticMargin": margin.margin,
            "diagnosticMarginSamples": len(self.margins),
            "diagnosticAnswers": margin.answered,
            "diagnosticLower95": margin.lower95,
        }


def _check_fixture(lists: Sequence[List]) -> None:
    for one in lists:
        scores_may_exist = {c.id for c in gate(one.task).passed}
        preferred, other = ({pair[index] for pair in one.said} for index in (0, 1))
        need(
            not preferred & other and (preferred | other) <= scores_may_exist and set(one.said) == {(a, b) for a in preferred for b in other},
            "REHEARSAL_BROKEN",
            "the fixture's decided pairs must agree with the current gate and listwise grades",
        )


def _neural(architecture: str, training: Sequence[List], validation: Sequence[List]) -> dict[str, Json]:
    relational = architecture in (NAME, f"{NAME}:without-relations")
    without = RELATIONS if architecture.endswith(":without-relations") else ()
    model = build_relational(SEED) if relational else build(architecture, SEED)
    if isinstance(model, Ranker):
        model.fit_scale(by_people(group) for group in batched(training, BATCH))
    before = state_digest(model.state_dict())
    loss_fn = pairwise_logistic if architecture == "pairwise-linear/1" else listwise_softmax

    def scores_and_labels(group: Sequence[List]) -> tuple[Tensor, Tensor, Tensor]:
        declared = by_people(group)
        if isinstance(model, Ranker):
            scores = model(declared)
        else:
            graph_batch = graphs([one.task for one in group], without=without)
            need(torch.equal(graph_batch.mask, declared.mask), "REHEARSAL_BROKEN", "relational and compact gate masks differ")
            scores = model(graph_batch)
        need(bool(torch.isneginf(scores[~declared.mask]).all()), "REHEARSAL_BROKEN", "a forbidden candidate received a score")
        return scores, declared.mask, declared.grades

    train_losses, norms = [], []
    for group in batched(training, BATCH):
        scores, mask, grades = scores_and_labels(group)
        loss = loss_fn(scores, grades, mask & (grades > NOBODY_SAID))
        norms.append(backward(model, loss, CLIP))
        train_losses.append(float(loss.detach()))

    metrics = _Metrics()
    model.eval()
    with torch.inference_mode():
        for group in batched(validation, BATCH):
            scores, mask, _ = scores_and_labels(group)
            for i, one in enumerate(group):
                metrics.add(one, {candidate.id: float(scores[i, j]) for j, candidate in enumerate(one.task.candidates) if mask[i, j]})
    need(before == state_digest(model.state_dict()), "REHEARSAL_BROKEN", "model state changed after normalization")
    return {
        **metrics.result(), "parameters": parameters(model), "loss": loss_fn.__name__, "backwardBatches": len(norms),
        "meanBatchLoss": fmean(train_losses), "largestGradientNorm": max(norms), "stateUnchangedAfterNormalization": True,
    }  # fmt: skip


def rehearse() -> dict[str, Json]:
    """Only these generated inputs can be opened. No optimizer, holdout, external data or checkpoint output."""
    with TemporaryDirectory() as where, deterministic(SEED):
        source, dataset = Path(where) / "in", Path(where) / "out"
        intake, rights = write(source)
        manifest, receipt = export(source, dataset, intake, rights)
        manifest_sha256 = str(manifest["sha256"])
        training, validation = (tuple(read_lists(dataset, split, manifest_sha256, rights)) for split in ("train", "validation"))
        need(all(any(one.said for one in split) for split in (training, validation)), "DATASET_INCOMPLETE", "a split has no decided pairs")
        _check_fixture((*training, *validation))

        baseline = _Metrics()
        for one in validation:
            passed = gate(one.task).passed
            baseline.add(one, dict(zip((candidate.id for candidate in passed), wishes(one.task, passed), strict=True)))
        results: dict[str, Json] = {WISHES: {**baseline.result(), "parameters": 0}}
        for architecture in ("pairwise-linear/1", "compact-set/1", NAME, f"{NAME}:without-relations"):
            results[architecture] = _neural(architecture, training, validation)

    report: dict[str, Json] = {
        "schema": "scenographist-model.expert-ranker-rehearsal/v1", "evidence": "synthetic-random-weights", "trained": False,
        "promotable": False, "seed": SEED, "batchLimit": BATCH, "maximumGradientNorm": CLIP, "diagnosticMarginTarget": TARGET,
        "codeSha256": code_digest(), "dataManifestSha256": manifest_sha256, "dataReceiptSha256": receipt["sha256"],
        "trainLists": len(training), "validationLists": len(validation),
        "trainDecidedPairs": sum(len(one.said) for one in training), "validationDecidedPairs": sum(len(one.said) for one in validation),
        "results": results,
    }  # fmt: skip
    return {**report, "sha256": digest_of(report), "environment": environment()}


if __name__ == "__main__":
    argparse.ArgumentParser(description=__doc__).parse_args()
    torch.set_num_threads(1)
    print(json.dumps(rehearse(), indent=1))
