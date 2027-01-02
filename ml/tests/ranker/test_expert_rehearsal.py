"""Independent checks for what the no-update expert-pair study can count."""

from dataclasses import replace
from math import log2
from pathlib import Path
from typing import Any

import pytest

from scenographist_ml.canonical import digest_of
from scenographist_ml.data.expert_fixture import write
from scenographist_ml.data.expert_pairs import List, export, read_lists
from scenographist_ml.errors import Refusal
from scenographist_ml.planner.baseline import gate
from scenographist_ml.ranker.expert_rehearsal import _check_fixture, _Metrics, rehearse


def test_rehearsal_reports_the_exact_fixture_and_refuses_qualification() -> None:
    result: dict[str, Any] = rehearse()
    body = {key: value for key, value in result.items() if key not in {"sha256", "environment"}}
    assert result["sha256"] == digest_of(body)
    assert result["trained"] is result["promotable"] is False
    assert (result["trainLists"], result["validationLists"]) == (4, 2)
    assert (result["trainDecidedPairs"], result["validationDecidedPairs"]) == (9, 3)
    methods: dict[str, Any] = result["results"]
    assert {name: m["parameters"] for name, m in methods.items()} == {
        "wishes/2": 0, "pairwise-linear/1": 8, "compact-set/1": 5857,
        "relational-set/1": 5521, "relational-set/1:without-relations": 5521,
    }  # fmt: skip
    assert all(m["decidedPairs"] == 3 and m["diagnosticAnswers"] == 0 and m["diagnosticMargin"] is None for m in methods.values())
    for name in methods.keys() - {"wishes/2"}:
        assert methods[name]["stateUnchangedAfterNormalization"] is True
        assert methods[name]["backwardBatches"] == 1
        assert methods[name]["largestGradientNorm"] > 0


@pytest.fixture
def case(tmp_path: Path) -> List:
    source, dataset = tmp_path / "source", tmp_path / "dataset"
    intake, rights = write(source, ("chosen",))
    manifest, _ = export(source, dataset, intake, rights)
    return next(one for split in ("train", "validation") for one in read_lists(dataset, split, str(manifest["sha256"]), rights))


def test_accuracy_uses_decided_pairs_and_calibration_ignores_unknown_first(case: List) -> None:
    preferred, other = case.said[0]
    scores = dict.fromkeys((candidate.id for candidate in gate(case.task).passed), -8.0)
    unknown = next(iter(scores.keys() - {preferred, other}))
    scores.update({preferred: 0.0, other: 1.0, unknown: 2.0})
    one_pair = replace(case, said=((preferred, other),), generated=((preferred, unknown),))
    metrics = _Metrics()
    metrics.add(one_pair, scores)
    found = metrics.result()
    assert found["decidedPairs"] == 1 and found["pairwiseAccuracy"] == 0
    assert found["judgedOnlyNdcgAt3"] == pytest.approx(1 / log2(3))
    assert found["unjudgedFirst"] == 1 and found["diagnosticMarginSamples"] == 0

    scores[preferred] = scores[other]
    tied = _Metrics()
    tied.add(one_pair, scores)
    assert tied.result()["pairwiseTies"] == 1 and tied.result()["pairwiseAccuracy"] == 0.5


def test_an_invalid_candidate_or_conflicting_labels_cannot_enter_the_rehearsal(case: List) -> None:
    preferred, other = case.said[0]
    scores = dict.fromkeys((candidate.id for candidate in gate(case.task).passed), 0.0)
    barred = next(candidate.id for candidate in case.task.candidates if candidate.id not in scores)
    with pytest.raises(Refusal, match="scores must match the hard gate"):
        _Metrics().add(case, {**scores, barred: 1e9})
    with pytest.raises(Refusal, match="decided pairs must agree"):
        _check_fixture((replace(case, said=((preferred, barred),)),))
    with pytest.raises(Refusal, match="decided pairs must agree"):
        _check_fixture((replace(case, said=((preferred, other), (other, preferred))),))
