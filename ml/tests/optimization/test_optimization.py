"""Faster ways against the slow ones they replace, and the gate that decides whether faster is worth anything."""

import copy
import json
import math
from collections import Counter
from collections.abc import Sequence
from dataclasses import replace
from pathlib import Path
from typing import Any

import pytest
import torch

from scenographist_ml.curriculum.twins import cases
from scenographist_ml.data import features
from scenographist_ml.data.features import _sight, before, candidate_features, product_features, table
from scenographist_ml.data.files import frozen
from scenographist_ml.data.generate import Dice
from scenographist_ml.data.scene import KINDS, Scene, SceneObject, Witness, box, eye, scene_violations
from scenographist_ml.data.schema import Labels, Sample, Task, judge
from scenographist_ml.errors import Refusal
from scenographist_ml.optimization import variants as variants_module
from scenographist_ml.optimization.handover import handover
from scenographist_ml.optimization.measure import GATE, one, verdict
from scenographist_ml.optimization.variants import BLOCKED, Variant, _cast, batches, study, variants
from scenographist_ml.planner import baseline
from scenographist_ml.planner.baseline import gate, plan, revision_of
from scenographist_ml.planner.score import BASELINES, WISHES
from scenographist_ml.ranker.batch import inputs
from scenographist_ml.ranker.model import build
from scenographist_ml.ranker.scorer import DIAGNOSTIC

ROOT = Path(__file__).resolve().parents[3]
FROZEN: Any = json.loads((ROOT / GATE).read_text())


def overlaps(scene: Scene) -> list[Witness]:
    """Every pair, one after the other, as it was before."""
    out: list[Witness] = []
    for i, a in enumerate(scene.objects):
        for b in scene.objects[i + 1 :]:
            if a.group != b.group or a.parent != b.parent or not (KINDS[a.kind][0] and KINDS[b.kind][0]):
                continue
            (al, ah), (bl, bh) = box(a), box(b)
            depth = min(min(ah[k], bh[k]) - max(al[k], bl[k]) for k in range(3))
            if depth > 1e-7:
                out.append({"code": "overlap", "objects": [a.id, b.id], "metres": depth})
    return out


def sight(scene: Scene, pairs: Sequence[tuple[str, ...]]) -> float:
    """Every point against every box, as it was before."""
    by_id, least = scene.by_id(), 2.0
    for a, b in ((by_id[p[0]], by_id[p[1]]) for p in pairs):
        start, end = eye(a), eye(b)
        for low, high in (box(o) for o in scene.objects if o.id not in (a.id, b.id) and KINDS[o.kind][0]):
            for i in range(33):
                at = [s + (e - s) * i / 32 for s, e in zip(start, end, strict=True)]
                least = min(least, math.sqrt(sum(max(lo - v, 0.0, v - hi) ** 2 for lo, v, hi in zip(low, at, high, strict=True))))
    return least


def crowd(d: Dice, count: int) -> Scene:
    kinds, groups = tuple(KINDS), ("set", "props", "people")
    things = tuple(
        SceneObject(
            f"o{n}", "o0" if n and d.whole(0, 3) == 0 else None, "", d.one_of(groups), "", d.one_of(kinds), {},
            (d.between(-4, 4), d.between(0, 3), d.between(-4, 4)), (d.between(0.1, 2), d.between(0.1, 2), d.between(0.1, 2)),
            (0.0, d.between(-180, 180) if d.whole(0, 1) else 0.0, 0.0),
        ) for n in range(count)
    )  # fmt: skip
    return Scene("crowd", 0, "stage", (12.0, 12.0, 6.0), things)


def test_overlaps_and_sight_have_the_same_bits_as_before() -> None:
    d, seen = Dice("crowds"), Counter[str]()
    for n in range(60):
        scene = crowd(d, 2 + n % 40)
        got = [w for w in scene_violations(scene) if w["code"] == "overlap"]
        assert got == overlaps(scene)
        pair = [("o0", "o1")]
        assert _sight(scene, pair).hex() == sight(scene, pair).hex()
        seen.update(["overlap"] * bool(got), sight=0 < sight(scene, pair) < 2)
    assert min(seen["overlap"], seen["sight"]) >= 5


def few() -> list[tuple[Sample, Labels]]:
    """Two samples of each kind of the frozen set."""
    samples, labels, _ = frozen()
    return [(s, labels[s.id]) for s in samples if s.world in (0, 1) and s.variant == 0]


def some() -> list[Task]:
    return [s.task for s, _ in few()] + [c.sample.task for c in cases("games", 0)]


def test_features_are_the_same_whoever_measured_the_verdict() -> None:
    for task in some():
        alone = [candidate_features(task, c) for c in task.candidates]
        known, verdicts = before(task), gate(task).verdicts
        assert table(task, verdicts)[1] == table(task)[1] == alone
        assert [candidate_features(task, c, verdicts[c.id], known) for c in task.candidates] == alone
        assert [product_features(task, c, None, known) for c in task.candidates] == [product_features(task, c) for c in task.candidates]


def test_a_batch_judges_each_edit_once(monkeypatch: pytest.MonkeyPatch) -> None:
    asked: list[str] = []

    def counted(task: Task, c: Any) -> Any:
        asked.append(c.id)
        return judge(task, c)

    task = cases("games", 0)[0].sample.task
    monkeypatch.setattr(features, "judge", counted)
    monkeypatch.setattr(baseline, "gate", lambda t: gate(t, counted))
    monkeypatch.setattr("scenographist_ml.ranker.batch.gate", lambda t: gate(t, counted))
    inputs([task])
    assert sorted(asked) == sorted(c.id for c in task.candidates)


def test_wishes_are_not_read_from_another_verifier() -> None:
    """A native verifier may round in another way. What it says about an edit decides, and the wishes come from here."""
    task = cases("games", 0)[0].sample.task

    def shifted(t: Task, c: Any) -> Any:
        v = judge(t, c)
        return replace(v, cues={k: x + 10**9 for k, x in v.cues.items()})

    def answer(**more: Any) -> Any:
        return plan(task, revision_of(task), BASELINES[WISHES], WISHES, **more).to_json()

    assert answer(verify=shifted) == answer()


# The gate


def test_the_gate_was_fixed_and_keeps_the_limit_of_the_ranker() -> None:
    assert FROZEN["limitP95Ms"] == DIAGNOSTIC["maximumP95Ms"] and FROZEN["leastBenefit"] == 0.2
    assert FROZEN["otherArithmetic"]["topPickChanged"] == FROZEN["otherArithmetic"]["notAllowedProposed"] == 0


def run(p95: float, peak: float = 100, features_: str = "f", answers: str = "a") -> dict[str, Any]:
    return {"small": {"features": features_, "answers": answers, "peakBytes": peak, "decisions": {"network": {"p95Ms": p95}}}}


@pytest.mark.parametrize(
    ("after", "against"),
    [
        (run(8), []),
        (run(10, peak=80), []),
        (run(8.1, peak=90), ["no gain of 0.2 anywhere"]),
        (run(10.6, peak=50), ["small: network is slower"]),
        (run(5, peak=105), []),
        (run(5, peak=106), ["small: more memory"]),
        (run(1, features_="g"), ["small: other features"]),
        (run(1, answers="b"), ["small: other answers"]),
    ],
)
def test_what_passes_the_gate(after: dict[str, Any], against: list[str]) -> None:
    got = verdict(FROZEN, run(10), after)
    assert got["against"] == against and got["passes"] is (not against)


def test_faster_and_still_too_slow() -> None:
    assert verdict(FROZEN, run(200), run(60))["against"] == ["small: network takes over 50 ms"]


def test_a_child_needs_a_source_tree(tmp_path: Path) -> None:
    with pytest.raises(Refusal, match="CONFIG_REFUSED"):
        one(tmp_path, "small")
    with pytest.raises(Refusal, match="CONFIG_REFUSED"):
        one(ROOT / "ml/src", "medium")


# Other arithmetic


def validation_pairs(count: int) -> list[tuple[Task, Labels]]:
    samples, labels, manifest = frozen()
    entries: Any = manifest["entries"]
    validation = {e["id"] for e in entries if e["split"] == "validation"}
    return [(s.task, labels[s.id]) for s in samples if s.id in validation and labels[s.id].expected == "rank"][:count]


def test_other_arithmetic_on_random_weights() -> None:
    pairs = validation_pairs(8)
    small = copy.deepcopy(FROZEN)
    small["otherArithmetic"]["seeds"] = 2
    got: Any = study(pairs, small)
    assert got["trained"] is False and got["seeds"] == 2
    same = got["variants"]["float32"]
    assert same["largestScoreError"] == 0 and same["topPickChanged"] == 0 and same["ndcgLost"] == 0 and same["sameEnough"]
    assert got["variants"]["exported float32"]["largestScoreError"] < 1e-5
    # Fewer bits are smaller and never exactly the same.
    for name in ("bfloat16", "float16", "int8 weights"):
        assert got["variants"][name]["sizeBytes"] < same["sizeBytes"] and got["variants"][name]["largestScoreError"] > 0
    assert set(BLOCKED) <= set(got["blocked"])


def test_a_variant_that_forgets_the_mask_is_against_the_gate(monkeypatch: pytest.MonkeyPatch) -> None:
    pairs = validation_pairs(4)
    small = copy.deepcopy(FROZEN)
    small["otherArithmetic"]["seeds"] = 1
    real = variants_module.variants

    def one_more(model: Any) -> Any:
        ways, blocked = real(model)
        return [*ways, Variant("forgets", lambda b: ways[0].score(b).masked_fill(~b.mask, 100.0), 1)], blocked

    monkeypatch.setattr(variants_module, "variants", one_more)
    got: Any = study(pairs, small)["variants"]
    assert got["forgets"]["notAllowedProposed"] == len(pairs) and not got["forgets"]["sameEnough"]
    assert "a forbidden first answer in 4" in got["forgets"]["against"]
    assert all(v["notAllowedProposed"] == 0 for n, v in got.items() if n != "forgets")


def test_an_arithmetic_variant_that_returns_nan_cannot_pass(monkeypatch: pytest.MonkeyPatch) -> None:
    pairs = validation_pairs(4)
    small = copy.deepcopy(FROZEN)
    small["otherArithmetic"]["seeds"] = 1
    real = variants_module.variants

    def one_more(model: Any) -> Any:
        ways, blocked = real(model)
        return [*ways, Variant("nan", lambda b: ways[0].score(b).masked_fill(b.mask, torch.nan), 1)], blocked

    monkeypatch.setattr(variants_module, "variants", one_more)
    result: Any = study(pairs, small)
    invalid = result["variants"]["nan"]
    assert invalid["invalidScoreRows"] == len(pairs)
    assert not invalid["sameEnough"] and not invalid["meetsArithmeticLatencyGate"]
    assert invalid["syntheticAccuracyAt1"] == 0 and result["decision"] == "no-go"


def test_two_edits_with_one_id_are_refused() -> None:
    """The later one's verdict would stand for both, and a forbidden edit would be ranked."""
    task = few()[0][0].task
    first, second, *_ = task.candidates
    twice = replace(task, candidates=(first, replace(second, id=first.id)))
    for use in (gate, lambda t: inputs([t])):
        with pytest.raises(Refusal, match="CANDIDATES_REFUSED"):
            use(twice)


def test_a_variant_that_overflows_is_refused_and_not_ranked() -> None:
    model = build("compact-set/1", 1)
    with torch.no_grad():
        for p in model.parameters():
            p.mul_(1e4)
    (row, *_) = batches([(s.task, own) for s, own in few() if own.expected == "rank"][:1])
    assert torch.isfinite(model(row[0])[row[0].mask]).all()
    with pytest.raises(Refusal, match="NOT_FINITE"):
        _cast(model, torch.float16)(row[0])


def test_a_variant_leaves_the_network_as_it_was() -> None:
    model = build("compact-set/1", 1)
    held = copy.deepcopy(model.state_dict())
    variants(model)
    assert all(torch.equal(v, held[k]) for k, v in model.state_dict().items())


def test_a_gradient_is_the_same_whoever_holds_the_rows() -> None:
    got: Any = handover(rows=256, width=8, rounds=2, threads=1)
    assert got["bytesSent"] == 256 * 9 * 8
    assert all(got[k]["count"] == 2 and got[k]["p95Ms"] > 0 for k in ("inOneProcess", "rowsSentEachTime", "rowsSentOnce"))


def test_study_does_not_fit_on_the_evaluation_rows(monkeypatch: pytest.MonkeyPatch) -> None:
    pairs = [(replace(t, scene=replace(t.scene, bounds=(500.0, 500.0, 8.0))), labels) for t, labels in validation_pairs(2)]
    leaked = {tuple(inputs([t]).scene[0].tolist()) for t, _ in pairs}
    seen: list[tuple[float, ...]] = []
    real = build("compact-set/1", 0)

    def see(batches: Any) -> None:
        checked = list(batches)
        seen.extend(tuple(row.tolist()) for batch in checked for row in batch.scene)
        type(real).fit_scale(real, checked)

    real.fit_scale = see  # type: ignore[method-assign]
    monkeypatch.setattr(variants_module, "build", lambda *_: real)
    small = copy.deepcopy(FROZEN)
    small["otherArithmetic"]["seeds"] = 1
    study(pairs, small)
    assert len(seen) == 400
    assert not leaked.intersection(seen)
