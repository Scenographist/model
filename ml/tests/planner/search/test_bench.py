"""The comparison: its tasks are the written ones, and its own checks can say no."""

import json
from dataclasses import replace
from typing import Any

import pytest

from scenographist_ml.canonical import parse_json
from scenographist_ml.data.scene import scene_violations
from scenographist_ml.errors import Refusal
from scenographist_ml.planner.search import bench
from scenographist_ml.planner.search.heldout import HELD_OUT
from scenographist_ml.planner.search.tasks import DEVELOPMENT, QUOTA, Posed, read_tasks
from scenographist_ml.planner.search.truth import explore, wrong_with

from .test_search import ask, chosen, trap


def held(name: str) -> Any:
    return parse_json((bench.CONTRACTS / f"{name}.v1.json").read_bytes())


@pytest.mark.parametrize("name", ["dev", "heldout"])
def test_the_tasks_are_the_ones_that_were_written_down(name: str) -> None:
    doc, (templates, seed, drawn) = held(name), bench.SETS[name]
    first = {name: next(r for r in doc["byKind"] if r["id"].rpartition("-")[0] == name) for name in templates}
    tasks = read_tasks(list(first.values()), templates, seed)
    assert doc["seed"] == seed and all(not scene_violations(t.problem.task.scene) for t in tasks)
    # What is possible in the smallest of them is worked out again.
    small = min(tasks, key=lambda t: t.truth.states)
    assert explore(small.problem) == small.truth
    assert len(doc["asDrawn"]) == drawn * len(templates) and {r["kind"] for r in doc["byKind"]} == set(QUOTA)
    with pytest.raises(Refusal, match="TASK_CHANGED"):
        read_tasks([{**doc["byKind"][0], "sha256": "0" * 64}], templates, seed)


def test_the_held_out_rooms_are_others() -> None:
    assert not {*DEVELOPMENT} & {*HELD_OUT} and len(held("dev")["byKind"]) >= 12 and len(held("heldout")["byKind"]) >= 40
    assert not {r["sha256"] for k in ("byKind", "asDrawn") for r in held("dev")[k]} & {
        r["sha256"] for k in ("byKind", "asDrawn") for r in held("heldout")[k]
    }


def test_a_plan_that_breaks_a_rule_is_seen() -> None:
    p = trap().problem("trap")
    good = chosen(ask(p))
    assert wrong_with(p, good) is None
    assert "not every step" in str(wrong_with(p, good[:1]))
    assert "may come now" in str(wrong_with(p, [good[0], good[0]]))
    elsewhere = json.loads(json.dumps(good).replace('"x": 4', '"x": 3'))
    assert "not on its list" in str(wrong_with(p, elsewhere))
    first = next(c.to_json() for c in p.task.candidates if c.id in p.steps[0].allowed and c.ops[0].value != (4, 0.5, 0))
    assert "breaks a hard rule" in str(wrong_with(p, [("place-a", first), next(x for x in good if x[0] == "place-b")]))


def test_the_target_is_judged_point_by_point() -> None:
    p = trap().problem("trap")
    tasks = [Posed(f"t-{n}", f"t{n % 3}", p, explore(p)) for n in range(6)]
    part, rows = bench.report("some", tasks, None)
    target = parse_json((bench.CONTRACTS / "target.v1.json").read_bytes())
    assert part["arms"]["greedy"]["solved"] == 0 and part["arms"]["beam"]["solved"] == 6
    assert all(bench.judged(target, [part]).values())
    # The same rows without a difference, and with one wrong plan.
    even = {**part, "paired": {"beam against greedy": bench.paired(rows["beam"], rows["beam"])}}
    assert bench.judged(target, [even])["some: moreThanGreedy"] is False
    wrong = {**part, "arms": {**part["arms"], "beam": bench.summary([replace(rows["beam"][0], invalid="broken", false_infeasible=True)])}}
    points = bench.judged(target, [wrong])
    assert points["some: invalidAccepted"] is points["some: falseInfeasible"] is False


def test_the_solver_gets_room_for_the_whole_object() -> None:
    """It keeps all of an object inside the rectangle. One around the middles alone looked like a proof that nothing fits."""
    p = trap().problem("trap")
    assert bench._area(p.task.candidates, "a", 0.5, 0.25) == pytest.approx((1.499, -0.251, 4.501, 0.251))
    assert bench._area(p.task.candidates, "c", 0.5, 0.25) is None
