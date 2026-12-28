"""A checkpoint as a scorer for the planner, and the rule for offering one to the owner."""

from collections.abc import Mapping, Sequence
from dataclasses import replace
from pathlib import Path
from typing import Any

import torch

from ..canonical import Json
from ..data.candidates import Candidate
from ..data.schema import Task
from ..errors import need
from .batch import inputs
from .checkpoint import load_ranker
from .lifecycle import refuse_unfinished
from .model import Ranker


class LearnedScorer:
    """Scores through the same gate as every other scorer: `plan` never hands it a forbidden candidate."""

    def __init__(self, model: Ranker, name: str) -> None:
        self.model, self.name = model.eval(), name

    def __call__(self, task: Task, candidates: Sequence[Candidate]) -> list[float]:
        if not candidates:
            return []
        batch = inputs([replace(task, candidates=tuple(candidates))])
        # The planner has checked these already. For the ungated comparison every candidate gets a number.
        everything = replace(batch, mask=torch.ones_like(batch.mask))
        with torch.inference_mode():
            return [float(v) for v in self.model(everything)[0].to(torch.float64)]


def open_scorer(directory: Path, manifest_sha256: str) -> LearnedScorer:
    """For trained weights with a permission. Random weights are refused here, whatever they are called."""
    model, manifest = load_ranker(directory, manifest_sha256)
    need(manifest["kind"] == "trained", "NOT_TRAINED", "this checkpoint holds random numbers")
    refuse_unfinished(directory, manifest["sha256"])
    return LearnedScorer(model, f"{manifest['recipe']['architecture']}:{manifest['sha256'][:12]}")


#: Fixed before any training. The gain is in NDCG at 3. The product's `coverageGain` has the same number and measures
#: something else, so meeting this one says nothing about a release: see `serving.readiness`.
PROMOTION = {"minimumGain": 0.05, "maximumHardViolations": 0, "minimumFamilies": 30, "maximumWrongAbstentions": 0.1, "maximumP95Ms": 50.0}


def promotion(report: Mapping[str, Any], baseline: str, learned: str, p95_ms: float, blind_reviews: int) -> dict[str, Json]:
    """What stands against a learned ranker by its order alone. It is advice for whoever trains, and no release evidence."""
    scorers = report["scorers"]
    own, gain = scorers[learned], scorers[learned]["ndcgMinusReference"]
    against: list[Json] = []
    if report["evidence"] != "measured-with-people":
        against.append("the preferences are a formula, not people's")
    if report["reference"] != baseline or gain is None or not gain["low95"] >= PROMOTION["minimumGain"]:
        against.append(f"no gain of {PROMOTION['minimumGain']} over {baseline} at the lower end of the interval")
    if own["acceptedHardViolations"] > PROMOTION["maximumHardViolations"]:
        against.append("a forbidden edit was shown")
    if own["answeredFamilies"] < PROMOTION["minimumFamilies"]:
        against.append(f"{own['answeredFamilies']} of {PROMOTION['minimumFamilies']} unseen families")
    should = own["samples"] - own["abstention"]["expected"]
    if own["abstention"]["wrong"] > PROMOTION["maximumWrongAbstentions"] * should:
        against.append(f"no answer in {own['abstention']['wrong']} of {should} tasks that have one")
    if baseline not in scorers:
        against.append(f"no result for {baseline}")
    elif scorers[baseline]["abstention"]["wrong"]:
        # A rival that keeps silent scores 0 there, and beating it proves nothing.
        against.append(f"{baseline} was held back from {scorers[baseline]['abstention']['wrong']} tasks")
    if not 0 <= p95_ms <= PROMOTION["maximumP95Ms"]:
        against.append("too slow, or not measured")
    if blind_reviews < 30:
        against.append(f"{blind_reviews} of 30 blind reviews")
    return {"metric": "ndcg@3", "state": "blocked" if against else "advisory-passed", "releaseEvidence": False, "reasons": against}
