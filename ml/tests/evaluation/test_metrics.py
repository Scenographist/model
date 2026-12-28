"""Values worked out by hand; the logarithms are to base 2 of rank plus one."""

import math
from pathlib import Path
from typing import Any

import pytest

from scenographist_ml.data.files import frozen
from scenographist_ml.data.schema import judge
from scenographist_ml.evaluation.compare import baselines, compare, latency, later, run
from scenographist_ml.evaluation.metrics import family_bootstrap, mean, ndcg, quantile, share, wilson
from scenographist_ml.planner.score import BASELINES, wishes
from scenographist_ml.runtime.artifacts import pretty


def test_ndcg() -> None:
    assert ndcg([3, 2, 1], 3) == 1
    # Gains 1, 7, 3 at discounts 1, log2(3), 2, against 7, 3, 1.
    log3 = math.log2(3)
    assert ndcg([1, 3, 2], 3) == pytest.approx((1 + 7 / log3 + 3 / 2) / (7 + 3 / log3 + 1 / 2))
    assert ndcg([0, 0, 3], 2) == 0
    assert ndcg([0, 0], 3) is None and ndcg([], 3) is None


def test_small_measures() -> None:
    assert share([True, False, True, True]) == 0.75 and share([]) is None and mean([]) is None
    assert quantile([4, 1, 3, 2], 0.5) == 2 and quantile([4, 1, 3, 2], 0.95) == 4 and quantile([], 0.5) is None
    # Wilson (1927): 8 of 8 gives 8 / (8 + 1.96^2) as the lower end.
    found = wilson(8, 8)
    assert found is not None and found[0] == pytest.approx(8 / (8 + 1.959963984540054**2)) and found[1] == 1


def test_bootstrap_draws_families() -> None:
    assert family_bootstrap([("a", 1.0), ("a", 3.0)]) is None
    found = family_bootstrap([("a", 1.0), ("b", 1.0), ("c", 1.0)])
    assert found == (1.0, 1.0, 1.0)
    # One family with many equal rows is still one draw, so the interval must reach the other family's value.
    wide = family_bootstrap([("a", 0.0)] * 50 + [("b", 1.0)])
    assert wide is not None and wide[1] == 0 and wide[2] == 1


def test_scorers_on_the_validation_split() -> None:
    samples, labels, manifest = frozen()
    split = {e["id"]: e["split"] for e in manifest["entries"]}  # type: ignore[index, union-attr, call-overload]
    pairs = [(s, labels[s.id]) for s in samples if split[s.id] == "validation"]
    runs = {name: run(pairs, scorer, name) for name, scorer in BASELINES.items()}
    found = compare(pairs, runs, "wishes/1")
    assert found == compare(pairs, {n: run(pairs, s, n) for n, s in BASELINES.items()}, "wishes/1")
    scorers: dict[str, dict[str, float]] = found["scorers"]  # type: ignore[assignment]
    assert all(s["acceptedHardViolations"] == 0 for s in scorers.values())
    assert scorers["wishes/1"]["ndcg"] > scorers["shuffled/1"]["ndcg"] > scorers["worst-first/1"]["ndcg"]
    # Without the gate the controls would show broken edits. That is what the gate is for.
    assert scorers["shuffled/1"]["ungatedTopKFeasible"] < 0.8
    assert latency(runs["wishes/1"])["count"] == len(pairs)


def test_the_committed_results_are_what_the_baselines_do() -> None:
    root = Path(__file__).resolve().parents[3]
    assert (root / "contracts/ml/scene-cue/baseline-results.v1.json").read_bytes() == pretty(baselines())


def test_answering_only_a_few_tasks_does_not_pay() -> None:
    samples, labels, _ = frozen()
    pairs = [(s, labels[s.id]) for s in samples[:40]]
    full, picky = run(pairs, wishes, "wishes/1"), run(pairs, wishes, "picky", min_margin=0.3)
    found: Any = compare(pairs, {"wishes/1": full, "picky": picky}, "wishes/1")["scorers"]
    wrong = found["picky"]["abstention"]["wrong"]
    assert 0 < wrong < 40 and found["picky"]["ndcgCount"] == 40
    assert found["picky"]["ndcg"] <= 1 - wrong / 40 + 1e-9 and found["picky"]["ndcgMinusReference"]["high95"] < 0
    assert found["picky"]["answeredFamilies"] < found["wishes/1"]["answeredFamilies"] == 20


def test_later_scenes_are_valid_and_one_revision_on() -> None:
    samples, _, _ = frozen()
    found = [(s, t) for s in samples[:40] if (t := later(s))]
    assert found and all(t.scene.revision == s.task.scene.revision + 1 for s, t in found)
    assert any(not judge(t, c).feasible for _, t in found for c in t.candidates)
