"""Rooms of six fields and their twins, against the committed manifest and against a second way to measure."""

import copy
import json
import math
from collections import Counter
from dataclasses import replace
from pathlib import Path
from typing import Any

import pytest

from scenographist_ml.canonical import canonical, digest_of, sha256_hex
from scenographist_ml.curriculum import build
from scenographist_ml.curriculum.domains import DOMAINS, SCALES
from scenographist_ml.curriculum.twins import CHANGES, Case, cases, changed, decide, entry
from scenographist_ml.curriculum.witness import NEAR, corners, floor_gap, seen
from scenographist_ml.data.generate import Dice
from scenographist_ml.data.scene import SceneObject, box, constraint_failures, footprint_gap, in_the_way, scene_violations
from scenographist_ml.data.schema import judge
from scenographist_ml.errors import Refusal
from scenographist_ml.planner.baseline import plan, revision_of
from scenographist_ml.planner.score import BASELINES, WISHES

CONTRACT = Path(__file__).resolve().parents[3] / "contracts/evaluation/domain-curriculum"
MANIFEST: Any = json.loads((CONTRACT / "manifest.v1.json").read_text())
REPORT: Any = json.loads((CONTRACT / "report.v1.json").read_text())
ENTRIES: Any = MANIFEST["entries"]


@pytest.fixture(scope="module", params=DOMAINS)
def room(request: pytest.FixtureRequest) -> tuple[Case, ...]:
    """The first room of a field. `sceno-ml curriculum --check` makes all of them."""
    return cases(request.param, 0)


def test_a_room_is_made_again_as_the_manifest_says(room: tuple[Case, ...]) -> None:
    for c in room:
        e = next(x for x in ENTRIES if x["id"] == c.sample.id)
        assert entry(c, build.split(c.domain, c.world), build.kit(c.domain, c.world)) == e


def test_one_change_and_another_answer(room: tuple[Case, ...]) -> None:
    by = {c.change: c for c in room}
    base = by["none"]
    assert set(by) == set(CHANGES)
    want = {
        "constraint": "rule 0", "unknown": "rule 0", "impossible": "rule 0", "relationship": "wish 0", "timing": "cue ", "position": "object ",
        "viewpoint": "object ", "material": "object ",
    }  # fmt: skip
    for change, c in by.items():
        if change == "none":
            continue
        (what,) = changed(base.sample.task, c.sample.task)
        assert what.startswith(want[change]), change
        # The words follow the change where they name what changed, and only there.
        assert (c.sample.task.brief != base.sample.task.brief) is (change in ("constraint", "unknown", "impossible", "relationship"))
        # Whoever keeps the old answer is wrong now.
        assert not set(c.decision.best) & set(base.decision.best)
        assert not scene_violations(c.sample.task.scene)
    assert (by["impossible"].decision.reason, by["unknown"].decision.reason) == ("no-feasible-candidate", "unknown-requirement")
    assert all(c.decision.expected == "rank" for k, c in by.items() if k not in ("impossible", "unknown"))


def test_the_right_edit_needs_a_place_and_a_time(room: tuple[Case, ...]) -> None:
    base = room[0]
    task = base.sample.task
    (best,) = [c for c in task.candidates if c.id in base.decision.best]
    assert best.ops and best.cues
    halves = [c for c in task.candidates if (c.ops == best.ops) != (dict(c.cues) == dict(best.cues))]
    assert any(not c.cues for c in halves) and any(not c.ops for c in halves)
    assert not {c.id for c in halves} & set(base.decision.best)


def test_two_ways_to_measure_agree_but_for_glass(room: tuple[Case, ...]) -> None:
    for c in room:
        if c.change != "material":
            assert c.by_rules == c.decision.allowed, c.change
        else:
            # The rules are the stricter ones: what they forbid can be right, what they allow is allowed.
            assert set(c.by_rules) < set(c.decision.allowed) and not set(c.decision.best) & set(c.by_rules)


def test_a_name_tells_nothing(room: tuple[Case, ...]) -> None:
    for c in room:
        text = canonical(c.sample.to_json())
        assert not any(f'"{word}"' in text for word in ("impossible", "unknown", "viewpoint", "relationship", c.scale))
        assert c.sample.task_family is None and c.sample.world is None
        assert [x.id for x in c.sample.task.candidates] == [x.id for x in room[0].sample.task.candidates]


def test_the_place_in_the_list_says_nothing() -> None:
    """Over all rooms of the smallest size, the right edit is not mostly in one place."""
    at = []
    for d in DOMAINS:
        c = cases(d, 0)[0]
        at.append([x.id for x in c.sample.task.candidates].index(c.decision.best[0]))
    assert len(set(at)) >= 4


def test_what_the_manifest_holds() -> None:
    body = {k: v for k, v in MANIFEST.items() if k != "sha256"}
    assert digest_of(body) == MANIFEST["sha256"] == REPORT["manifestSha256"]
    assert MANIFEST["synthetic"] is True and MANIFEST["sealed"] is False and MANIFEST["rights"]["training"] == "not-granted"
    assert len(ENTRIES) == 6 * build.WORLDS * len(CHANGES) == 432
    # Every field has every kind of change in every split.
    cells = Counter((e["domain"], e["change"], e["split"]) for e in ENTRIES)
    assert len(cells) == 6 * 9 * 3 and set(cells.values()) == {2, 4}
    assert {e["scale"] for e in ENTRIES} == set(SCALES) and max(e["objects"] for e in ENTRIES) > 64
    # The right answer of a held-out room is there as a digest only.
    assert all(("expected" in e) is (e["split"] != "test") for e in ENTRIES)
    assert MANIFEST["twoWaysToMeasure"]["samples"] == {"material": 48}
    assert build.leaks(ENTRIES) == []


def test_a_leak_is_found() -> None:
    held = next(e for e in ENTRIES if e["split"] == "test")
    for key in ("group", "family", "sampleSha256"):
        moved = copy.deepcopy(ENTRIES)
        next(e for e in moved if e["split"] == "train")[key] = held[key]
        assert build.leaks(moved), key
    assert build.leaks([*ENTRIES, held]) == ["one sample is there twice"]


def test_a_kit_is_never_parted() -> None:
    for d in DOMAINS:
        for w in range(0, build.WORLDS, 2):
            assert build.split(d, w) == build.split(d, w + 1)
        assert Counter(build.split(d, w) for w in range(build.WORLDS)) == {"train": 4, "validation": 2, "test": 2}
        used = {o.asset for c in cases(d, 0) for o in c.sample.task.scene.objects if o.asset}
        assert used and used == {o.asset for c in cases(d, 1)[:1] for o in c.sample.task.scene.objects if o.asset}


def test_near_copies_of_two_kits_are_found() -> None:
    a, b = cases("games", 0)[0], cases("immersive", 0)[0]
    assert build.copies([a, b]) == []
    assert build.copies([a, replace(a, world=5)]) == [(a.sample.id, a.sample.id)]


def test_a_holdout_is_compared_by_digests() -> None:
    assert build.collisions(ENTRIES, set()) == 0
    assert build.collisions(ENTRIES, {sha256_hex(ENTRIES[0]["family"])}) == 9
    assert build.collisions(ENTRIES, {ENTRIES[0]["sampleSha256"], "0" * 64}) == 1


def test_the_report_and_what_it_must_not_claim(room: tuple[Case, ...]) -> None:
    assert digest_of({k: v for k, v in REPORT.items() if k != "sha256"}) == REPORT["sha256"]
    assert REPORT["learned"] is False and "test" not in REPORT["splits"] and "answers of reviewers" in REPORT["missing"]
    for one in REPORT["scorers"].values():
        assert one["notAllowedProposed"] == 0 and set(one["domains"]) == set(DOMAINS)
        assert one["changes"]["material"]["right"] == 0
        right = {d: v["right"] for d, v in one["domains"].items()}
        assert (one["worstDomain"] is None) if len(set(right.values())) == 1 else (right[one["worstDomain"]] == min(right.values()))
        assert one["pairs"]["right"] <= one["answers"]["right"]
    # One room by hand: the scorer that reads the wishes is right wherever the rules are, and no other is.
    for c in room:
        got = plan(c.sample.task, revision_of(c.sample.task), BASELINES[WISHES], WISHES)
        top = got.ranked[0].candidate.id if got.ranked else None
        if c.change == "material":
            assert top not in c.decision.best
        else:
            assert (top is None) if c.decision.expected == "abstain" else (top in c.decision.best)


@pytest.mark.parametrize("stage", range(len(build.STAGES)))
def test_an_order_has_every_field_equally_often_and_early(stage: int) -> None:
    ids = build.order(ENTRIES, 3, stage)
    by = {e["id"]: e for e in ENTRIES}
    kinds = [k for s in build.STAGES[: stage + 1] for k in s]
    assert len(ids) == len(set(ids)) == 6 * 4 * len(kinds)
    assert all(len({by[i]["domain"] for i in ids[at : at + 6]}) == 6 for at in range(0, len(ids), 6))
    assert {by[i]["split"] for i in ids} == {"train"} and {by[i]["change"] for i in ids} == set(kinds)
    assert ids == build.order(ENTRIES, 3, stage) != build.order(ENTRIES, 4, stage)


def test_what_the_rules_forbid_wrongly_is_never_learned_from() -> None:
    assert not {k for s in build.STAGES for k in s} & set(build.NOT_IN_THE_RULES)
    assert {k for s in build.STAGES for k in s} | set(build.NOT_IN_THE_RULES) == {e["change"] for e in ENTRIES}


def test_an_order_refuses_a_field_that_is_short() -> None:
    first = next(n for n, e in enumerate(ENTRIES) if e["split"] == "train" and e["change"] == "none")
    with pytest.raises(Refusal, match="IMBALANCED"):
        build.order(ENTRIES[:first] + ENTRIES[first + 1 :], 0, 0)
    with pytest.raises(Refusal, match="CONFIG_REFUSED"):
        build.order(ENTRIES, 0, 4)


def test_what_is_made_next_follows_errors_while_choosing_only() -> None:
    errors = {("games", "timing"): 6, ("games", "none"): 2, ("immersive", "position"): 4}
    found = build.next_rooms(errors, "validation", 18)
    assert found == {**dict.fromkeys(DOMAINS, 1), "games": 9, "immersive": 5}
    assert build.next_rooms({}, "validation", 13) == {**dict.fromkeys(DOMAINS, 2), "architecture": 3}
    for source in ("test", "train", "sealed"):
        with pytest.raises(Refusal, match="PURPOSE_REFUSED"):
            build.next_rooms(errors, source, 18)
    with pytest.raises(Refusal, match="CONFIG_REFUSED"):
        build.next_rooms({("nowhere", "none"): 1}, "validation", 18)


def _thing(d: Dice, i: str, *, turned: bool = False, kind: str = "box") -> SceneObject:
    size = (d.between(0.2, 2), d.between(0.2, 2), d.between(0.2, 2))
    turn = (d.between(-180, 180), d.between(-180, 180), d.between(-180, 180)) if turned else (0.0, 0.0, 0.0)
    return SceneObject(i, None, i, "set", "", kind, {}, (d.between(-3, 3), d.between(0, 2), d.between(-3, 3)), size, turn)


def test_the_second_way_against_the_first_on_random_things() -> None:
    """They share no geometry, so where both say the same neither is likely to be wrong."""
    d, scene, found = Dice("two ways"), cases("games", 0)[0].sample.task.scene, Counter[bool]()
    for _ in range(400):
        a, b, wall = _thing(d, "a", turned=True), _thing(d, "b"), _thing(d, "wall")
        low, high = box(a)
        for k in range(3):
            assert min(p[k] for p in corners(a)) == pytest.approx(low[k], abs=1e-9)
            assert max(p[k] for p in corners(a)) == pytest.approx(high[k], abs=1e-9)
        a = replace(a, rotation=(0.0, 0.0, 0.0))
        assert floor_gap(a, b) == pytest.approx(footprint_gap(a, b), abs=1e-6)
        three = replace(scene, objects=(a, b, wall))
        by_steps, by_rule = seen(three, a, b), not in_the_way(three, a, b)
        # A walk in steps can miss a corner that is cut by less than a step.
        if by_steps != by_rule:
            smaller = replace(wall, size=(wall.size[0] - NEAR, wall.size[1] - NEAR, wall.size[2] - NEAR))
            assert by_steps and not in_the_way(replace(three, objects=(a, b, smaller)), a, b)
        found[by_rule] += 1
    assert min(found[True], found[False]) > 30


def test_glass_lets_light_through_and_an_unknown_material_does_not() -> None:
    c = cases("exhibition-museum", 0)[0]
    task = c.sample.task
    scene, rule = task.scene, task.constraints[1]
    a, b = (scene.by_id()[i] for i in rule.objects)
    target = task.constraints[0].objects[1]
    for material, through in (("clear glass", True), ("clear acrylic", True), ("frosted glass", False), ("glass", False), (None, False)):
        one = replace(scene, objects=tuple(replace(o, material=material) if o.id == target else o for o in scene.objects))
        assert seen(one, a, b) is through
        assert constraint_failures(one, [rule])


def test_decisions_follow_from_facts_and_a_named_formula(room: tuple[Case, ...]) -> None:
    for c in room:
        body: Any = c.decision.to_json()
        assert set(body) == {"facts", "preference"} and body["preference"]["basis"] == "synthetic-formula/1"
        assert decide(c.sample.task) == c.decision
        assert c.decision.margin is None or (c.decision.margin > 1e-9 and math.isfinite(c.decision.margin))
        assert all(judge(c.sample.task, x).after is not None for x in c.sample.task.candidates if x.id in c.decision.allowed)


def test_a_field_that_does_not_exist() -> None:
    with pytest.raises(Refusal, match="TASK_UNKNOWN"):
        cases("theme-park", 0)
    with pytest.raises(Refusal, match="TOO_FEW_ROOMS"):
        build.manifest(cases("games", 0))


def test_no_room_changes_its_split_when_the_set_grows() -> None:
    committed = {(e["domain"], e["world"]): e["split"] for e in ENTRIES}
    assert {k: build.split(*k) for k in committed} == committed
    assert {build.split(d, w) for d in DOMAINS for w in range(build.WORLDS, 40)} == {"train"}


def test_a_twin_that_is_a_near_copy_is_found() -> None:
    twin = next(c for c in cases("games", 0) if c.change == "position")
    assert build.copies([twin, replace(twin, world=6)]) == [(twin.sample.id, twin.sample.id)]
    assert build.copies([twin, replace(twin, world=1)]) == []
