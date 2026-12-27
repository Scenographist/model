from collections.abc import Sequence
from dataclasses import replace

from scenographist_ml.data.candidates import Candidate
from scenographist_ml.data.challenge import KINDS, challenges
from scenographist_ml.data.schema import Task
from scenographist_ml.evaluation.challenge import one, score
from scenographist_ml.planner.baseline import plan, revision_of, trade
from scenographist_ml.planner.score import WISHES, wishes


def test_a_scorer_that_knows_the_answer_and_one_that_avoids_it() -> None:
    right = {i for c in challenges() for i in c.right}

    def knows(_: Task, candidates: Sequence[Candidate]) -> list[float]:
        return [float(c.id in right) for c in candidates]

    best, worst = score(knows, "knows"), score(lambda t, c: [-v for v in knows(t, c)], "avoids")
    assert best["rightChoices"] == best["choices"] == 96 and best["rightNoAnswer"] == best["noAnswer"] == 24
    # The gate alone decides about no answer. Nothing else is left to a scorer that is always wrong.
    assert worst["rightChoices"] == 0 and worst["rightNoAnswer"] == 24
    assert best["acceptedHardViolations"] == worst["acceptedHardViolations"] == 0


def test_a_conflict_of_wishes_and_a_tie_are_different_things() -> None:
    rooms = {c.sample.task_family: c for c in challenges()}
    for kind in KINDS:
        _, _, tie, conflict = one(rooms[kind], wishes, WISHES)
        assert conflict is (kind == "lights-at-odds")
        if kind == "left-or-right":
            assert tie
    c = rooms["lights-at-odds"]
    r = plan(c.sample.task, revision_of(c.sample.task), wishes, WISHES)
    assert set(r.unbeaten) == c.right
    said = r.to_json()["uncertainty"]
    assert isinstance(said, dict) and said["wishesConflict"] is True and said["unbeaten"] == list(r.unbeaten)


def test_a_brief_without_wishes_has_no_conflict() -> None:
    task = replace(challenges()[0].sample.task, objectives=())
    unbeaten, conflict = trade(task, task.candidates)
    assert len(unbeaten) == len(task.candidates) and not conflict


def test_a_cue_that_is_changed_for_nothing_costs_something() -> None:
    c = next(c for c in challenges() if c.sample.task_family == "cues-in-a-chain")
    scores = dict(zip([o.id for o in c.sample.task.candidates], wishes(c.sample.task, c.sample.task.candidates), strict=True))
    (right,) = c.right
    more = [o.id for o in c.sample.task.candidates if "house" in o.cues]
    assert scores[right] > scores[more[0]]
