"""What must not change an answer, and the one small thing that must."""

import math
from collections.abc import Callable
from dataclasses import replace
from typing import Any

import pytest

from scenographist_ml.data.candidates import make
from scenographist_ml.data.features import CANDIDATE_FEATURES, candidate_features, scene_features
from scenographist_ml.data.generate import TASKS, sample_of
from scenographist_ml.data.labels import label
from scenographist_ml.data.scene import Constraint, Op, Scene, SceneObject, Vec
from scenographist_ml.data.schema import Sample, Task, Timing, judge

SAMPLES = [sample_of(t, w, 0, "invariance") for t in TASKS for w in range(3)]
type Change = Callable[[Task], Task]


def renamed(t: Task) -> Task:
    """Other names for every object and cue, that also sort in another order."""
    objects = {o.id: f"thing-{99 - i}" for i, o in enumerate(t.scene.objects)}
    cues = {c: f"moment-{99 - i}" for i, c in enumerate(t.timing.cues)}

    def name(i: str | None) -> str | None:
        return None if i is None else objects.get(i, cues.get(i, i))

    def names(ids: tuple[str, ...]) -> tuple[str, ...]:
        return tuple(str(name(i)) for i in ids)

    def op(o: Op) -> Op:
        return replace(o, target=str(name(o.target)), value=name(o.value) if o.type == "reparent" and not isinstance(o.value, tuple) else o.value)

    scene = replace(t.scene, objects=tuple(replace(o, id=objects[o.id], parent=name(o.parent), name=objects[o.id]) for o in t.scene.objects))
    return Task(
        scene, t.brief, tuple(replace(c, objects=names(c.objects)) for c in t.constraints),
        tuple(replace(o, refs=names(o.refs)) for o in t.objectives),
        Timing(t.timing.duration, {cues[k]: v for k, v in t.timing.cues.items()}, frozenset(cues[k] for k in t.timing.muted)),
        tuple(make([op(o) for o in c.ops], {cues.get(k, k): v for k, v in c.cues.items()}) for c in t.candidates),
    )  # fmt: skip


def reordered(t: Task) -> Task:
    timing = replace(t.timing, cues=dict(list(t.timing.cues.items())[::-1]))
    return Task(replace(t.scene, objects=t.scene.objects[::-1]), t.brief, t.constraints[::-1], t.objectives[::-1], timing, t.candidates)


def mirrored(t: Task, axis: int) -> Task:
    """The room seen in a mirror across its width (0) or its depth (2). A turn about that axis stays, and the others turn the other way."""

    def place(v: Vec) -> Vec:
        return (-v[0], v[1], v[2]) if axis == 0 else (v[0], v[1], -v[2])

    def turn(v: Vec) -> Vec:
        return (v[0], -v[1], -v[2]) if axis == 0 else (-v[0], -v[1], v[2])

    def op(o: Op) -> Op:
        change = {"move": place, "rotate": turn}.get(o.type)
        return replace(o, value=change(o.value)) if change and isinstance(o.value, tuple) else o

    scene = replace(t.scene, objects=tuple(replace(o, position=place(o.position), rotation=turn(o.rotation)) for o in t.scene.objects))
    return replace(t, scene=scene, candidates=tuple(make([op(o) for o in c.ops], c.cues) for c in t.candidates))


def across_the_width(t: Task) -> Task:
    # The product reads "in order" as "from left to right", so a route is the one rule that knows left from right.
    turned = (replace(c, objects=c.objects[::-1]) if c.kind == "route-order" else c for c in t.constraints)
    return replace(mirrored(t, 0), constraints=tuple(turned))


def across_the_depth(t: Task) -> Task:
    return mirrored(t, 2)


@pytest.mark.parametrize("change", [renamed, reordered, across_the_width, across_the_depth])
def test_names_order_and_a_mirror_change_no_label_and_no_feature(change: Change) -> None:
    seen = 0
    for s in SAMPLES:
        other = replace(s, task=change(s.task))
        assert scene_features(other.task) == pytest.approx(scene_features(s.task))
        ours, theirs = label(s), label(other)
        assert (ours.expected, ours.reason) == (theirs.expected, theirs.reason), s.id
        for a, b in zip(s.task.candidates, other.task.candidates, strict=True):
            one, two = ours.candidates[a.id], theirs.candidates[b.id]
            codes = [sorted(str(w["code"]) for w in c.witnesses) for c in (one, two)]
            assert (one.feasible, one.grade, codes[0]) == (two.feasible, two.grade, codes[1]), (s.task_family, a.id)
            assert candidate_features(other.task, b) == pytest.approx(candidate_features(s.task, a), abs=1e-6), (s.task_family, a.id)
            seen += 1
    assert seen > 300


def thing(i: str, x: float, **more: Any) -> SceneObject:
    return SceneObject(i, None, i, "scenography", "", "box", {}, (x, 0.5, 0.0), (1.0, 1.0, 1.0), (0.0, 0.0, 0.0), **more)


def asked(objects: tuple[SceneObject, ...], metres: float | None = 1.0, gap: int | None = 1000) -> Task:
    rules = (Constraint("min-clearance", ("a", "b"), metres), Constraint("cue-gap", ("first", "second"), ticks=gap))
    edits = (make([Op("move", "a", (-2.0, 0.5, 0.0))]), make([], {"second": 3000}))
    return Task(Scene("room", 1, "stage", (10.0, 10.0, 4.0), objects), "Make room.", rules, (), Timing(9000, {"first": 1000, "second": 2500}), edits)


ROOM = (thing("a", -1.5), thing("b", 1.0))


def answer(task: Task) -> tuple[str, str | None, list[bool]]:
    out = label(Sample("s", "f", None, "g:t", "seed", task))
    return out.expected, out.reason, [out.candidates[c.id].feasible for c in task.candidates]


def test_only_a_lock_differs() -> None:
    assert answer(asked(ROOM)) == ("rank", None, [True, True])
    locked = asked((replace(ROOM[0], locked=True), ROOM[1]))
    assert answer(locked) == ("rank", None, [False, True])
    assert [w["code"] for w in judge(locked, locked.candidates[0]).witnesses] == ["object-locked"]
    # With only the locked object to move there is nothing left to offer.
    assert answer(replace(locked, candidates=locked.candidates[:1])) == ("abstain", "no-feasible-candidate", [False])
    # To a ranker the two rooms differ as well, although a lock is no feature of its own.
    at = CANDIDATE_FEATURES.index("valid")
    assert [candidate_features(t, t.candidates[0])[at] for t in (asked(ROOM), locked)] == [1, 0]


def test_only_a_missing_measure_differs() -> None:
    one = asked(ROOM)
    first = replace(one, candidates=one.candidates[:1])
    assert answer(first)[:2] == ("rank", None)
    # Nobody said how much room is needed. The edit breaks no known rule, and is still not offered.
    nobody = replace(first, constraints=(replace(one.constraints[0], metres=None), one.constraints[1]))
    assert answer(nobody) == ("abstain", "unknown-requirement", [True])


@pytest.mark.parametrize(("tick", "feasible"), [(1999, False), (2000, True), (8999, True), (9000, False)])
def test_only_one_tick_of_a_cue_differs(tick: int, feasible: bool) -> None:
    task = asked(ROOM)
    assert judge(task, make([], {"second": tick})).feasible == feasible


@pytest.mark.parametrize(("metres", "feasible"), [(2.0, True), (math.nextafter(2.0, 3) + 1e-6, False)])
def test_only_a_hair_of_clearance_differs(metres: float, feasible: bool) -> None:
    task = asked(ROOM, metres)
    assert answer(task)[2][0] == feasible
