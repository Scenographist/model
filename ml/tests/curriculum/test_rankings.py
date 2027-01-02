"""Development rank supervision stays separate from feasibility and held-out examples."""

import math
from dataclasses import replace
from typing import Any

import pytest

from scenographist_ml.canonical import parse_json, sha256_hex
from scenographist_ml.curriculum import build
from scenographist_ml.curriculum.rankings import CONTRACTS, project, rank_case, summary
from scenographist_ml.curriculum.twins import Case, cases, decide
from scenographist_ml.data.candidates import make
from scenographist_ml.data.scene import Op, Scene, SceneObject
from scenographist_ml.data.schema import Objective, Task, Timing, judge
from scenographist_ml.errors import Refusal


@pytest.fixture(scope="module")
def bank() -> list[Case]:
    return build.everything()


@pytest.fixture(scope="module")
def stage() -> tuple[Case, ...]:
    world = next(w for w in range(build.WORLDS) if build.split("stage-concert", w) == "train")
    return cases("stage-concert", world)


def test_tiers_keep_hard_gate_and_missing_information_separate(stage: tuple[Case, ...]) -> None:
    got = {case.change: rank_case(case) for case in stage}
    ranked = got["none"]
    assert ranked.outcome == "rank" and ranked.preference_pairs and ranked.feasibility_pairs
    assert {a for a, _ in ranked.preference_pairs} == set(ranked.preferred)
    assert {b for _, b in ranked.preference_pairs} == set(ranked.other_feasible)
    assert {b for _, b in ranked.feasibility_pairs} == set(ranked.infeasible)
    assert got["unknown"].outcome == "ask" and got["unknown"].unresolved
    assert got["impossible"].outcome == "reject-all" and got["impossible"].infeasible
    assert got["material"].outcome == "gate-mismatch"
    assert all(not row.preference_pairs and not row.feasibility_pairs for row in (got["unknown"], got["impossible"], got["material"]))
    assert got["relationship"].preferred != ranked.preferred


def test_symmetric_alternatives_are_equivalent_in_the_top_tier(stage: tuple[Case, ...]) -> None:
    case = stage[0]
    target = SceneObject("target", None, "Target", "props", "", "box", {}, (0, 0.5, 0), (0.5, 0.5, 1), (0, 0, 0))
    point = replace(target, id="point", name="Point", position=(0, 0.5, 3))
    scene = Scene("symmetric", 1, "stage", (16, 16, 4), (target, point))
    tied_left, tied_right, worse, impossible = [make((Op("move", "target", (x, 0.5, 0)),)) for x in (-1, 1, 4, 20)]
    task = Task(scene, "Place the target at the marked distance from the point.", (),
                (Objective("distance", ("target", "point"), math.sqrt(10)),), Timing(0, {}), (tied_left, tied_right, worse, impossible))  # fmt: skip
    # The first two places are one metre from their starting point and sqrt(10) from the mark;
    # the third misses the wish and the fourth is outside the room.
    viable = tuple(sorted(c.id for c in task.candidates if judge(task, c).feasible))
    row = rank_case(replace(case, sample=replace(case.sample, task=task), decision=decide(task), by_rules=viable))
    assert set(row.preferred) == {tied_left.id, tied_right.id}
    assert set(row.preference_pairs) == {(tied_left.id, worse.id), (tied_right.id, worse.id)}
    assert {b for _, b in row.feasibility_pairs} == {impossible.id}


def test_wrong_label_and_non_curriculum_material_are_refused(stage: tuple[Case, ...]) -> None:
    base = stage[0]
    wrong = next(i for i in base.decision.allowed if i not in base.decision.best)
    with pytest.raises(Refusal, match="LABELS_STALE"):
        rank_case(replace(base, decision=replace(base.decision, best=(wrong,))))
    for purpose in ("scene-cue-challenge", "relation-identifiability", "visitor-affect"):
        with pytest.raises(Refusal, match="PURPOSE_REFUSED"):
            rank_case(replace(base, sample=replace(base.sample, source=purpose)))


def test_frozen_projection_withholds_public_holdout_and_matches_receipt(bank: list[Case]) -> None:
    frozen: dict[str, Any] = parse_json((CONTRACTS / "manifest.v1.json").read_bytes())
    rows = project(bank, frozen)
    held = next(c for c in bank if build.split(c.domain, c.world) == "test")
    assert held.sample.id not in {row.sample.id for row in rows}
    assert len(rows) == 324
    with pytest.raises(Refusal, match="PURPOSE_REFUSED"):
        rank_case(held)
    assert summary(rows, frozen) == parse_json((CONTRACTS / "rankings.v1.json").read_bytes())
    # Custody can report a match without disclosing any evaluation brief.
    with pytest.raises(Refusal, match="SPLIT_LEAK"):
        project(bank, frozen, [sha256_hex(build.kit(bank[0].domain, bank[0].world))])


def test_asset_origin_cannot_reappear_under_another_asset_id_in_validation(bank: list[Case]) -> None:
    first = next(c for c in bank if build.split(c.domain, c.world) == "train")
    second = next(c for c in bank if build.split(c.domain, c.world) == "validation")
    original_asset = next(o.asset for o in first.sample.task.scene.objects if o.asset is not None)
    a, *others = second.sample.task.scene.objects
    world = replace(second.sample.task.scene, objects=(replace(a, asset=original_asset.split("/", 1)[0] + "/another-id"), *others))
    poisoned = replace(second, sample=replace(second.sample, task=replace(second.sample.task, scene=world)))
    cases_to_check = [poisoned if c is second else c for c in bank]
    frozen = build.manifest(cases_to_check)
    with pytest.raises(Refusal, match="asset origin crosses splits"):
        project(cases_to_check, frozen)
