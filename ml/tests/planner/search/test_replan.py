"""Planning again: exactly the steps that rest on what changed."""

import json
from dataclasses import replace
from typing import Any

from scenographist_ml.canonical import canonical
from scenographist_ml.data.candidates import make
from scenographist_ml.data.generate import Dice
from scenographist_ml.data.scene import Constraint, Op, SceneObject
from scenographist_ml.data.schema import Timing
from scenographist_ml.planner.search.problem import Limits, Problem
from scenographist_ml.planner.search.replan import replan
from scenographist_ml.planner.search.run import Plan, plan
from scenographist_ml.planner.search.tasks import Room, distance, ticks
from scenographist_ml.planner.search.truth import explore, wrong_with

from .test_search import chosen, ended, fuzz, outside, room, step

LARGE = Limits(nodes=5000, cost=10**6, sweeps=5000)


def three() -> Room:
    """`b` stands beside `a`. `c` has nothing to do with them, and neither has the cue."""
    r = room()
    r.timing = Timing(ticks(60), {"dusk": 0, "dawn": ticks(30)})
    r.place("a", [(2, 0), (3, 0)], (), [Constraint("min-clearance", ("post", "a"), 0.5)])
    r.follow("b", "a", [(0, 1.5), (0, 2)])
    r.place("c", [(-3, 1), (-3, 2)], (), [Constraint("min-clearance", ("post", "c"), 0.5)])
    r.time("dusk", [4, 8], (), [Constraint("cue-gap", ("dusk", "dawn"), None, ticks(10))])
    r.wishes = [distance("a", "post", 2)]
    return r


def begin(p: Problem) -> Plan:
    made = plan(p, outside(p))
    assert made.status == "planned"
    return made


def moved(p: Problem, i: str, by: float) -> Problem:
    """The next revision of the scene, in which somebody pushed one object."""

    def push(o: SceneObject) -> SceneObject:
        return replace(o, position=(o.position[0] + by, o.position[1], o.position[2])) if o.id == i else o

    scene = replace(p.task.scene, revision=p.task.scene.revision + 1, objects=tuple(push(o) for o in p.task.scene.objects))
    return replace(p, task=replace(p.task, scene=scene))


def check(old: Plan, p: Problem, *revised: str) -> dict[str, Any]:
    """These steps and no others are planned again, the others keep every byte, and all of it is allowed."""
    new = replan(old, p, outside(p))
    said = json.loads(json.dumps(new.to_json()))
    assert new.status == "planned" and said["replanned"]["revised"] == sorted(revised), said["replanned"]
    before, now = ({s.step: canonical(s.to_json()) for s in x.steps} for x in (old, new))
    assert set(said["replanned"]["kept"]) == set(now) - set(revised)
    assert all(now[i] == before[i] for i in said["replanned"]["kept"])
    assert said["scene"]["revision"] == p.task.scene.revision and said["replanned"]["from"] == old.to_json()["sha256"]
    assert wrong_with(p, chosen(said)) is None
    return dict(said)


ALL = ("place-a", "place-b", "place-c", "time-dusk")


def test_only_what_reads_the_moved_object_and_what_needs_it_is_revised() -> None:
    p = three().problem("three")
    old = begin(p)
    check(old, p)
    check(old, moved(p, "a", 0.5), "place-a", "place-b")
    # Nothing needs `b`, and `c` never looked at it.
    check(old, moved(p, "b", 0.5), "place-b")
    check(old, moved(p, "c", 0.2), "place-c")
    # Both clearances measure to the post, and `b` needs `a`.
    check(old, moved(p, "post", 0.2), "place-a", "place-b", "place-c")


def test_a_changed_cue_and_a_changed_room() -> None:
    p = three().problem("three")
    old = begin(p)
    later = replace(p, task=replace(p.task, timing=replace(p.task.timing, cues={"dusk": 0, "dawn": ticks(17)})))
    said = check(old, later, "time-dusk")
    assert next(c for s, c in chosen(said) if s == "time-dusk")["cues"] == {"dusk": ticks(4)}
    check(old, replace(p, task=replace(p.task, scene=replace(p.task.scene, bounds=(12, 10, 4)))), *ALL)


def test_a_withdrawn_fact_takes_only_what_rests_on_it() -> None:
    p = three().problem("three")
    best = next(s.candidate.id for s in begin(p).steps if s.step == "place-a")
    p = step(p, 0, sources={best: ("survey-1",)})
    old = begin(p)
    assert next(s.candidate.id for s in old.steps if s.step == "place-a") == best
    said = check(old, replace(p, withdrawn=frozenset({"survey-1"})), "place-a", "place-b")
    assert best not in {c["id"] for _, c in chosen(said)}
    # A fact behind an edit that was not chosen changes nothing.
    other = next(i for i in p.steps[0].allowed if i != best)
    p = step(p, 0, sources={other: ("survey-2",)})
    check(begin(p), replace(p, withdrawn=frozenset({"survey-2"})))
    # Everything that a generator finds can rest on a fact as well.
    p = step(p, 1, sources={"beside-a": ("survey-3",)})
    gone = replace(p, withdrawn=frozenset({"survey-3"}))
    assert ended(replan(begin(p), gone, outside(gone)).to_json()) == ("blocked", "FACT_WITHDRAWN")


def test_a_rule_that_is_gone_or_new() -> None:
    p = three().problem("three")
    old = begin(p)
    check(old, step(p, 0, rules=()), "place-a", "place-b")
    # `c` never read this rule, but it is about `c`.
    check(old, replace(p, task=replace(p.task, constraints=(Constraint("min-clearance", ("post", "c"), 0.6),))), "place-c")


def test_a_kept_step_that_is_no_longer_allowed_is_revised() -> None:
    p = three().problem("three")
    old = begin(p)
    at = next(s.candidate for s in old.steps if s.step == "place-c").ops[0].value
    assert isinstance(at, tuple)
    barrel = replace(p.task.scene.by_id()["post"], id="barrel", position=at, size=(0.4, 0.4, 1))
    crowded = replace(p, task=replace(p.task, scene=replace(p.task.scene, revision=2, objects=(*p.task.scene.objects, barrel))))
    said = check(old, crowded, "place-c")
    assert said["search"]["keptOut"]["overlap"] >= 1


def test_a_step_that_goes_and_one_that_comes() -> None:
    p = three().problem("three")
    old = begin(p)
    less = replace(p, steps=tuple(s for s in p.steps if s.id != "place-c"))
    said = check(old, less)
    assert len(said["steps"]) == 3
    check(plan(less, outside(less)), p, "place-c")


def test_a_step_that_read_what_another_had_written_follows_it() -> None:
    r = room()
    r.place("a", [(2, 0), (3, 0)])
    r.place("b", [(2, 3), (3, 3)], (), r.apart(["a", "b"], 1))
    p = r.problem("pair")
    old = begin(p)
    order = [s.step for s in old.steps]
    # Nobody wrote a need between them. The later one was judged on where the earlier one stood by then.
    first, last = order
    check(old, moved(p, first[-1], 0.2), first, last)
    # Also when the object itself stands where it stood, and only the reason for the first step is gone.
    n = int(first == "place-b")
    p = step(p, n, sources={old.steps[0].candidate.id: ("survey",)})
    gone = replace(p, withdrawn=frozenset({"survey"}))
    check(begin(p), gone, first, last)
    # The other way round, the first step never saw what the second one did.
    p = step(r.problem("pair"), 1 - n, sources={old.steps[1].candidate.id: ("survey",)})
    check(begin(p), replace(p, withdrawn=frozenset({"survey"})), last)


def test_a_step_that_only_says_that_it_needs_another_follows_it() -> None:
    r = room()
    r.place("a", [(2, 0), (3, 0)])
    r.place("b", [(-3, 0)], ["place-a"])
    r.place("c", [(-3, 3)], ["place-b"])
    p = r.problem("needs")
    check(begin(p), moved(p, "a", 0.2), "place-a", "place-b", "place-c")
    check(begin(p), moved(p, "b", 0.2), "place-b", "place-c")


def test_a_good_step_in_the_way_is_said_and_not_given_up() -> None:
    r = room()
    r.place("a", [(2, 0), (4, 0)])
    r.place("b", [(-2, 2)])
    r.wishes = [distance("a", "post", 2)]
    p = r.problem("way")
    old = begin(p)
    here = make([Op("move", "b", (2, 0.5, 0))])
    now = step(replace(p, task=replace(p.task, candidates=(*p.task.candidates, here))), 1, allowed=(here.id,))
    new = replan(old, now, outside(now))
    assert (new.status, new.reason, new.about) == ("blocked", "KEPT_STEPS_IN_THE_WAY", ("place-a",)) and not new.steps
    assert plan(now, outside(now)).status == "planned"


def test_a_stale_or_unfinished_plan_is_never_given_back() -> None:
    p = three().problem("three")
    old, later = begin(p), moved(p, "c", 0.2)
    assert (made := replan(old, p, outside(later))).reason == "STALE_REVISION" and not made.steps
    said = iter([outside(later).live()])
    assert (made := replan(old, later, outside(later, live=lambda: next(said, outside(p).live())))).reason == "STALE_REVISION" and not made.steps
    unfinished = plan(p, outside(p), Limits(nodes=1))
    assert replan(unfinished, p, outside(p)).reason == "NOTHING_TO_REVISE"
    assert replan(old, later, outside(later, cancelled=lambda: True)).status == "cancelled"
    assert replan(old, later, outside(later), Limits(nodes=2)).status == "exhausted"


def test_altered_receipts_do_not_get_through() -> None:
    p = three().problem("three")
    old = begin(p)
    away = make([Op("move", "c", (-3, 0.5, 3))])
    forged = replace(old, steps=tuple(replace(s, candidate=away) if s.step == "place-c" else s for s in old.steps))
    new = replan(forged, p, outside(p))
    assert new.status == "planned" and away.id not in {s.candidate.id for s in new.steps}


def test_any_push_gives_an_allowed_plan_or_none() -> None:
    kept = 0
    ends: dict[str, set[bool]] = {"planned": set(), "infeasible": set(), "blocked": set()}
    for n in range(40):
        d = Dice(f"replan/{n}")
        r = fuzz(d)
        r.add("d", (-4.4, 4.4), (0.5, 0.5, 1))
        r.place("d", [(4.4, 4.4), (4.4, 3.4)])
        p = r.problem(f"replan-{n}")
        old = plan(p, outside(p), LARGE)
        if old.status != "planned":
            continue
        now = moved(p, d.one_of(("a", "b", "post")), d.between(-0.6, 0.6))
        new = replan(old, now, outside(now), LARGE)
        ends[new.status].add(explore(now).finished > 0)
        if new.status == "planned":
            said = json.loads(json.dumps(new.to_json()))
            assert wrong_with(now, chosen(said)) is None
            before = {s.step: canonical(s.to_json()) for s in old.steps}
            stay = said["replanned"]["kept"]
            assert "place-d" in stay and all(canonical(s.to_json()) == before[s.step] for s in new.steps if s.step in stay)
            kept += len(stay)
    assert kept >= 20 and ends["planned"] == {True} and ends["infeasible"] <= {False}


def test_replan_requires_the_same_project_and_scene_even_if_candidate_ids_match() -> None:
    local = three().problem("three")
    old = begin(local)
    for problem in (
        replace(local, project="another-project"),
        replace(local, task=replace(local.task, scene=replace(local.task.scene, id="another-scene"))),
    ):
        result = replan(old, problem, outside(problem))
        assert ended(result.to_json()) == ("refused", "PLAN_SCOPE")
        assert result.steps == () and "replanned" not in result.body
    missing_scope = replace(old, body={})
    assert ended(replan(missing_scope, local, outside(local)).to_json()) == ("refused", "PLAN_SCOPE")
    check(old, moved(local, "a", 0.5), "place-a", "place-b")


def test_replan_refuses_to_consume_receipts_after_a_revision_or_epoch_rolls_back() -> None:
    problem = three().problem("three")
    for later in (moved(problem, "a", 0.5), replace(problem, epoch=problem.epoch + 1)):
        prior = begin(later)
        refused = replan(prior, problem, outside(problem))
        assert ended(refused.to_json()) == ("refused", "PLAN_AHEAD")
        assert refused.steps == () and "replanned" not in refused.body
