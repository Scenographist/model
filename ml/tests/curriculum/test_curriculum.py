"""Rooms of five domains that differ in one rule, the exact second check, and who may be in which split."""

import json
import math
from collections import defaultdict
from dataclasses import replace
from pathlib import Path
from random import Random
from typing import Any

import pytest

from scenographist_ml.cli import main
from scenographist_ml.curriculum import build as made
from scenographist_ml.curriculum.build import (
    CONTRACTS,
    EXPECTED,
    Curriculum,
    admit,
    check_even,
    checked,
    committed,
    contamination,
    curriculum,
    families,
    manifest,
    next_rooms,
    pair_problems,
    unevenness,
)
from scenographist_ml.curriculum.facts import facts, slack
from scenographist_ml.curriculum.scenes import DOMAINS, KINDS, TOPICS, Lineage, room
from scenographist_ml.data.candidates import make
from scenographist_ml.data.files import open_split, write_dataset
from scenographist_ml.data.labels import label
from scenographist_ml.data.scene import Op
from scenographist_ml.data.schema import Labels, Sample, judge, read_sample
from scenographist_ml.data.splits import check_disjoint, split_of
from scenographist_ml.errors import Refusal

ROOT = Path(__file__).resolve().parents[3]


def refused(code: str) -> Any:
    return pytest.raises(Refusal, match=f"^{code}")


@pytest.fixture(scope="module")
def whole() -> Curriculum:
    return curriculum()


def test_the_committed_files_are_what_the_seed_gives() -> None:
    for name, content in committed().items():
        assert (ROOT / CONTRACTS / name).read_bytes() == content


def test_every_domain_has_every_topic_in_every_version(whole: Curriculum) -> None:
    found = {(i.room.domain, i.room.topic, i.kind) for i in whole.items}
    assert found == {(d, t, k) for d in DOMAINS for t in TOPICS for k in KINDS}
    assert len(DOMAINS) == 5
    answers = {(i.kind, i.labels.reason) for i in whole.items}
    assert answers == set(EXPECTED.items())


def test_one_rule_differs_and_nothing_else(whole: Curriculum) -> None:
    rooms: dict[Any, dict[str, Sample]] = defaultdict(dict)
    for i in whole.items:
        rooms[i.room.domain, i.room.topic, i.room.number][i.kind] = i.sample
    for versions in rooms.values():
        first = versions["plain"].to_json()
        for kind in KINDS[1:]:
            text = versions[kind].to_json()
            changed = {k for k in first if text[k] != first[k]}
            assert changed == {"id", "brief", "constraints"}, versions[kind].task_family
            assert sum(a != b for a, b in zip(text["constraints"], first["constraints"], strict=True)) == 1  # type: ignore[arg-type]


@pytest.mark.parametrize("topic", TOPICS)
def test_the_old_answer_breaks_the_changed_rule(topic: str) -> None:
    r = room("theatre", topic, 5, "one")
    own = {k: label(r.sample(k, "f", "one")) for k in KINDS}
    old, new = r.right["plain"], r.right["changed"]
    assert old != new and own["plain"].candidates[old].feasible and not own["changed"].candidates[old].feasible
    assert own["changed"].candidates[new].feasible and not any(c.feasible for c in own["impossible"].candidates.values())


def test_a_family_is_in_one_split_and_none_in_the_test_split(whole: Curriculum) -> None:
    where: dict[str, set[str]] = defaultdict(set)
    for i in whole.items:
        for key in i.room.lineage.keys():
            where[key].add(i.split)
    assert all(len(v) == 1 for v in where.values()) and {i.split for i in whole.items} == {"train", "validation"}
    check_disjoint(whole.samples(), {i.sample.id: i.split for i in whole.items})


def test_relatives_of_relatives_are_one_family() -> None:
    a, b, c, d = (Lineage(w, s, assets) for w, s, assets in (("1", "x", ("p",)), ("2", "y", ("p", "q")), ("3", "z", ("q",)), ("4", "u", ("r",))))
    one, two, three, four = families([a, b, c, d], "s")
    assert one == two == three != four
    # The order in which they come doesn't matter, and another seed gives other names.
    assert families([d, c, b, a], "s") == [four, one, one, one]
    assert families([a], "t") != families([a], "s")


def test_revisions_and_shared_assets_tie_rooms_together() -> None:
    early, late = room("film", "camera", 2, "x"), room("film", "camera", 3, "x")
    assert early.scene.id == late.scene.id and early.scene.revision + 1 == late.scene.revision and early.scene.digest() != late.scene.digest()
    neighbour = room("film", "lighting", 2, "x")
    assert neighbour.lineage.assets == early.lineage.assets and neighbour.lineage.world != early.lineage.world
    assert len(set(families([early.lineage, late.lineage, neighbour.lineage], "x"))) == 1


def test_a_withdrawn_asset_takes_all_relatives_with_it() -> None:
    before = made.build("small", 1, others=[])
    asset = before.items[0].room.lineage.assets[0]
    family = before.items[0].sample.family
    after = made.build("small", 1, withdrawn=[asset], others=[])
    assert {i.sample.id for i in before.items} - {i.sample.id for i in after.items} == {
        i.sample.id for i in before.items if i.sample.family == family
    }
    assert after.left_out["withdrawn"] == 1


# The exact check


def test_both_checks_agree_about_edits_that_nobody_planned() -> None:
    r = Random(4)  # noqa: S311
    seen: set[str] = set()
    for topic in TOPICS:
        for domain in DOMAINS:
            s = room(domain, topic, r.randrange(50) * 4, "free").sample("plain", "f", "free")
            text, w, d = s.to_json(), s.task.scene.bounds[0], s.task.scene.bounds[1]
            for _ in range(40):
                free = [o for o in s.task.scene.objects if not o.locked or r.random() < 0.1]
                o = free[r.randrange(len(free))]
                ops = [Op("move", o.id, (round(r.uniform(-w / 2, w / 2), 2), round(r.uniform(0.1, 3), 2), round(r.uniform(-d / 2, d / 2), 2)))]
                if r.random() < 0.3:
                    ops.append(Op("rotate", o.id, (0.0, 90.0, 0.0)))
                c = make(ops)
                codes = facts(text, c.to_json())
                assert codes == tuple(sorted({str(x["code"]) for x in judge(s.task, c).witnesses}))
                seen.update(codes)
    assert seen >= {"object-locked", "out-of-bounds", "min-clearance", "sightline", "route-order", "outside-zone", "inside-zone"}


def scene(*objects: tuple[str, str, tuple[float, float, float], tuple[float, float, float]]) -> list[dict[str, Any]]:
    return [
        {"id": i, "kind": kind, "group": "set", "parentId": None, "locked": False, "rotation": dict.fromkeys("xyz", 0.0),
         "position": dict(zip("xyz", at, strict=True)), "size": dict(zip(("width", "depth", "height"), size, strict=True))}
        for i, kind, at, size in objects
    ]  # fmt: skip


def broken(objects: list[dict[str, Any]], *rules: dict[str, Any], ops: list[dict[str, Any]] | None = None) -> tuple[str, ...]:
    sample = {"scene": {"objects": objects, "bounds": {"width": 20, "depth": 20, "height": 5}}, "constraints": rules,
              "timing": {"durationTicks": 10, "cues": {"a": 1, "b": 4}, "muted": ["a"]}}  # fmt: skip
    return facts(sample, {"ops": ops or [], "cues": {}})


def test_facts_by_hand() -> None:
    a, b = ("a", "box", (0.0, 1.0, 0.0), (1.0, 1.0, 2.0)), ("b", "box", (4.0, 1.0, 5.0), (1.0, 1.0, 2.0))
    # Corners at (0.5, 0.5) and (3.5, 4.5): 3 by 4, so 5.
    assert not broken(scene(a, b), {"kind": "min-clearance", "between": ["a", "b"], "metres": 5})
    assert broken(scene(a, b), {"kind": "min-clearance", "between": ["a", "b"], "metres": 5.0000001}) == ("min-clearance",)
    # Exactly on the line, where a sum of decimals in floating point is off.
    c = ("c", "box", (1.3, 1.0, 0.0), (0.4, 1.0, 2.0))
    assert not broken(scene(a, c), {"kind": "min-clearance", "between": ["a", "c"], "metres": 0.6})
    # Touching isn't overlapping, and a line along a face doesn't pass through.
    assert not broken(scene(a, ("t", "box", (1.0, 1.0, 0.0), (1.0, 1.0, 2.0))))
    assert broken(scene(a, ("t", "box", (0.99, 1.0, 0.0), (1.0, 1.0, 2.0)))) == ("overlap",)
    for x, seen in ((0.5, True), (0.49, False)):
        ends = ("p", "camera", (x, 1.0, -5.0), (0.1, 0.1, 0.1)), ("q", "camera", (x, 1.0, 5.0), (0.1, 0.1, 0.1))
        sight = {"from": "p", "to": "q"}
        assert broken(scene(a, *ends), {"kind": "sightline", **sight}) == (() if seen else ("sightline",))
        assert broken(scene(a, *ends), {"kind": "hidden", **sight}) == (("hidden",) if seen else ())
    # A slanted line past an edge: the box axes alone would call it blocked.
    ends = ("p", "camera", (-2.0, 1.0, 1.1), (0.1, 0.1, 0.1)), ("q", "camera", (1.1, 1.0, -2.0), (0.1, 0.1, 0.1))
    assert broken(scene(a, *ends), {"kind": "sightline", "from": "p", "to": "q"}) == ("sightline",)
    ends = ("p", "camera", (-2.0, 1.0, 0.9), (0.1, 0.1, 0.1)), ("q", "camera", (0.9, 1.0, -2.0), (0.1, 0.1, 0.1))
    assert not broken(scene(a, *ends), {"kind": "sightline", "from": "p", "to": "q"})


def test_what_the_exact_check_does_not_answer() -> None:
    a = ("a", "box", (0.0, 1.0, 0.0), (1.0, 1.0, 2.0))
    with refused("NOT_EXACT"):
        broken(scene(a), ops=[{"type": "rotate", "id": "a", "rotation": {"x": 0, "y": 30, "z": 0}}])
    with refused("NOT_EXACT"):
        broken(scene(a), ops=[{"type": "reparent", "id": "a", "parentId": None}])


def test_the_nearest_edit() -> None:
    plain = room("game", "layout", 0, "s").sample("plain", "f", "s").to_json()
    near = slack(plain)
    assert near is not None and 0 <= near < 0.1
    assert slack(room("game", "layout", 0, "s").sample("open", "f", "s").to_json()) is None
    times = slack(room("game", "cues", 0, "s").sample("plain", "f", "s").to_json())
    assert times is not None and times == pytest.approx(0, abs=2e-9)


# What has to be caught


def test_a_wrong_label_is_caught(whole: Curriculum) -> None:
    i = whole.items[0]
    one = next(k for k, c in i.labels.candidates.items() if not c.feasible)
    lie: Labels = replace(i.labels, candidates={**i.labels.candidates, one: replace(i.labels.candidates[one], feasible=True, witnesses=())})
    assert checked(i.sample, i.labels)[1] == [] and checked(i.sample, lie)[1] == [f"{i.sample.id} {one}"]


@pytest.mark.parametrize("what", ["a second rule", "a wish", "no change", "swapped versions", "another right answer"])
def test_a_pair_that_is_none_is_caught(what: str) -> None:
    r = room("architecture", "routes", 1, "s")
    own = {k: r.sample(k, "f", "s") for k in KINDS}
    assert pair_problems(r, own, {k: label(s) for k, s in own.items()}) == []
    t = own["changed"].task
    match what:
        case "a second rule":
            other = replace(t.constraints[0], metres=(t.constraints[0].metres or 0) + 0.01)
            own["changed"] = replace(own["changed"], task=replace(t, constraints=(other, *t.constraints[1:])))
        case "a wish":
            own["changed"] = replace(own["changed"], task=replace(t, objectives=(replace(t.objectives[0], value=1.0),)))
        case "no change":
            own["changed"] = replace(own["changed"], task=own["plain"].task)
        case "swapped versions":
            own["impossible"], own["open"] = own["open"], own["impossible"]
        case _:
            r = replace(r, right={**r.right, "plain": r.right["changed"]})
    assert pair_problems(r, own, {k: label(s) for k, s in own.items()})


def test_only_admitted_sources() -> None:
    admit([{"id": "a", "basis": "authored-synthetic"}])
    for source in (
        {"id": "a", "basis": "found-online"},
        {"id": "a", "basis": "customer"},
        {"id": "a"},
        {"id": "a", "basis": "authored-synthetic", "x": 1},
    ):
        with refused("SOURCE_REFUSED"):
            admit([source])


def test_a_room_that_copies_a_measured_one_goes(whole: Curriculum) -> None:
    assert contamination(whole.samples()) == []
    victim = next(i.sample for i in whole.items if i.room.domain == "film")
    moved = replace(
        victim.task.scene,
        objects=tuple(replace(o, name="other", position=(o.position[0] + 0.05, *o.position[1:])) for o in victim.task.scene.objects),
    )
    copy = replace(victim, id="elsewhere", family="elsewhere", task=replace(victim.task, scene=moved))
    found = contamination(whole.samples(), [copy])
    assert found and victim.family in {i.sample.family for i in whole.items if i.sample.id in {f.split(" ")[0] for f in found}}
    small = made.build("small", 1, others=[])
    one = small.items[0].sample
    less = made.build("small", 1, others=[replace(one, id="held", family="held")])
    assert one.family not in {i.sample.family for i in less.items} and less.left_out["nearCopyOfAnotherSet"] == 1


def test_an_uneven_curriculum_is_refused(whole: Curriculum) -> None:
    check_even(whole.items)
    assert unevenness({"a": 4, "b": 2}) == 2 and math.isinf(unevenness({"a": 1, "b": 0})) and math.isinf(unevenness({}))
    with refused("CURRICULUM_UNEVEN"):
        check_even([i for i in whole.items if i.room.domain != "game"])
    with refused("CURRICULUM_UNEVEN"):
        check_even([i for n, i in enumerate(whole.items) if i.kind != "open" or n % 3 == 0])


def test_more_rooms_where_it_failed(whole: Curriculum) -> None:
    film = [i.sample.id for i in whole.items if (i.room.domain, i.room.topic) == ("film", "camera")][:2]
    game = next(i.sample.id for i in whole.items if (i.room.domain, i.room.topic) == ("game", "routes"))
    assert next_rooms(whole, [*film, game], 10) == {"film/camera": 7, "game/routes": 3}
    assert next_rooms(whole, [*film, *film], 3) == {"film/camera": 3} and next_rooms(whole, [], 3) == {}
    from scenographist_ml.data.challenge import challenges  # noqa: PLC0415

    with refused("EVALUATION_ONLY"):
        next_rooms(whole, [*film, challenges()[0].sample.id], 3)


def test_facts_and_wishes_are_apart(whole: Curriculum) -> None:
    """The four versions share every wish. What may be done changes with the rule, and how much it is liked doesn't."""
    rooms: dict[Any, dict[str, Labels]] = defaultdict(dict)
    for i in whole.items:
        rooms[i.room.domain, i.room.topic, i.room.number][i.kind] = i.labels
    moved = 0
    for own in rooms.values():
        for c, a in own["plain"].candidates.items():
            b = own["changed"].candidates[c]
            moved += a.feasible != b.feasible
            assert a.grade == b.grade or not (a.feasible and b.feasible)
    assert moved >= len(rooms)


def test_the_existing_reader_opens_it(whole: Curriculum, tmp_path: Path) -> None:
    write_dataset(tmp_path / "d", whole.samples(), whole.labels(), whole.dataset, 256)
    rows = open_split(tmp_path / "d", "training", str(whole.dataset["sha256"]))
    assert len(rows) == sum(i.split == "train" for i in whole.items) and len(rows.samples) > 2
    first = rows.read([0])[0][0]
    assert first.id in {i.sample.id for i in whole.items} and read_sample(first.to_json()).task == first.task
    with refused("DATASET_INCOMPLETE"):
        open_split(tmp_path / "d", "evaluation")


def test_what_the_manifest_says_and_does_not_say(whole: Curriculum) -> None:
    m = manifest(whole)
    text = json.dumps(m)
    assert m["rights"] == {"basis": ["authored-synthetic"], "training": "not-granted", "privateMaterial": False}
    assert not any(word in text for word in ('"brief"', '"grade"', '"feasible"', '"right"', '"objects": ['))
    assert all(split_of(str(e["family"]), str(m["seed"])) == e["split"] != "test" for e in m["entries"])  # type: ignore[index,union-attr,call-overload]
    # An id tells nothing about the answer.
    assert not any(k in i.sample.id for i in whole.items for k in KINDS)


def test_the_command(tmp_path: Path, capsys: pytest.CaptureFixture[str]) -> None:
    assert main(["curriculum", "--check", "--root", str(ROOT)]) == 0
    assert main(["curriculum", "--out", str(tmp_path / "d")]) == 0
    capsys.readouterr()
    assert main(["curriculum", "--check", "--root", str(tmp_path)]) == 1
    assert json.loads(capsys.readouterr().err)["refused"] == "FIXTURE_STALE"
