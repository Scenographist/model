"""Model search counterpart to the Product SQLite replay, using the same authored dependency graph."""

from dataclasses import replace
from pathlib import Path
from typing import Any, cast

from scenographist_ml.canonical import parse_json
from scenographist_ml.data.candidates import make
from scenographist_ml.planner.baseline import revision_of
from scenographist_ml.planner.pipeline import Live
from scenographist_ml.planner.search.problem import Problem
from scenographist_ml.planner.search.replan import replan
from scenographist_ml.planner.search.run import Outside, plan
from scenographist_ml.planner.search.tasks import Room

FIXTURE = Path(__file__).parents[4] / "contracts/testing/plan-revisions/branching.v1.json"


def setup() -> tuple[Problem, Problem, dict[str, Any]]:
    fixture = cast(dict[str, Any], parse_json(FIXTURE.read_bytes()))
    room = Room("stage", (25, 25, 7))
    root = room.add("layout", (-8, 6), (0.4, 0.4, 0.6))
    newer = make((room.move(root, (-8, 1)),))
    for index, item in enumerate(fixture["steps"]):
        name = item["id"]
        if name != root:
            room.add(name, (-8 + 4 * index, 6), (0.4, 0.4, 0.6))
        room.place(name, [(-8 + 4 * index, -4)], item["dependsOn"])
    first = room.problem(fixture["scene"]["id"])
    scene = replace(first.task.scene, revision=fixture["scene"]["revision"])
    steps = tuple(replace(step, id=step.id.removeprefix("place-")) for step in first.steps)
    first = replace(first, task=replace(first.task, scene=scene, candidates=(*first.task.candidates, newer)), steps=steps)
    second = replace(first, steps=tuple(replace(step, allowed=(newer.id,)) if step.id == root else step for step in steps))
    return first, second, fixture


def live(problem: Problem) -> Outside:
    return Outside(lambda: Live(revision_of(problem.task), problem.document_sha256, problem.epoch), enabled=True)


def test_same_dependency_graph_preserves_the_independent_receipt() -> None:
    base, revised, labels = setup()
    old = plan(base, live(base))
    result = replan(old, revised, live(revised))
    assert old.status == result.status == "planned"
    a, b = [{r.step: r.to_json() for r in p.steps} for p in (old, result)]
    kept = labels["expected"]["keep"]
    assert all(a[k] == b[k] for k in kept)
    assert result.body["replanned"] == {
        "from": old.to_json()["sha256"],
        "kept": kept,
        "revised": sorted(labels["expected"]["invalidate"]),
    }
    assert replan(old, revised, live(revised)).steps == result.steps
    assert a["layout"]["candidate"] != b["layout"]["candidate"]


def test_a_dropped_edge_can_change_independent_work_and_is_detected_by_receipt() -> None:
    base, revised, labels = setup()
    old = plan(base, live(base))
    dropped = replace(revised, steps=tuple(replace(step, needs=("soundscape",)) if step.id == "still" else step for step in revised.steps))
    result = replan(old, dropped, live(dropped))
    assert result.status == "planned"
    assert next(s for s in dropped.steps if s.id == "still").needs != tuple(labels["steps"][-1]["dependsOn"])
    expected = replan(old, revised, live(revised))
    assert next(r for r in result.steps if r.step == "still").definition != next(r for r in expected.steps if r.step == "still").definition


def test_model_cannot_replan_into_an_unresolved_parent_or_stale_scene() -> None:
    base, revised, labels = setup()
    old = plan(base, live(base))
    unfinished = replace(
        revised,
        steps=tuple(replace(step, unresolved=tuple(labels["expected"]["missing"])) if step.id == "layout" else step for step in revised.steps),
    )
    waiting = replan(old, unfinished, live(unfinished))
    assert waiting.status == "asked" and waiting.about == ("layout: width",)
    original = live(revised).live()
    changed = Outside(lambda: replace(original, epoch=original.epoch + 1), enabled=True)
    stale = replan(old, revised, changed)
    assert stale.status == "refused" and stale.steps == ()
