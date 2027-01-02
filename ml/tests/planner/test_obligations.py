"""Public synthetic postconditions, written as concrete alternatives and expected measurements."""

from dataclasses import replace
from fractions import Fraction
from typing import Any

import pytest

from scenographist_ml.brief import check
from scenographist_ml.brief.cases import load, worlds
from scenographist_ml.brief.reader import ground
from scenographist_ml.brief.request import request as read_request
from scenographist_ml.brief.world import World
from scenographist_ml.data.candidates import Candidate, make
from scenographist_ml.data.scene import TICKS_PER_SECOND, Constraint, Op, Scene, SceneObject
from scenographist_ml.data.schema import Objective, Task, Timing
from scenographist_ml.planner.baseline import revision_of
from scenographist_ml.planner.obligations import Contract, Obligation, from_brief, verify
from scenographist_ml.planner.pipeline import Live, Outside, Request, run

BRIEF = "Move the lantern as specified and keep the wall."
SPAN = (0, 29)
TICK = TICKS_PER_SECOND


def object_at(i: str, x: float, y: float, z: float, width: float = 0.5) -> SceneObject:
    return SceneObject(i, None, i, "lights", "", "fixture", {}, (x, y, z), (width, width, width), (0, 0, 0))


def request(*candidates: Candidate) -> Request:
    objects = (object_at("lantern", 0, 0.25, 0), object_at("wall", 4, 0.25, 0), object_at("anchor", 0, 0.25, 4))
    task = Task(
        Scene("forest", 7, "stage", (24, 24, 10), objects), BRIEF, (), (), Timing(60 * TICK, {"storm": 20 * TICK, "fade": 30 * TICK}), candidates
    )
    return Request("demo", task, "a" * 64, 1, {
        name: frozenset({"position", "rotation", "parentId", "material"}) for name in ("lantern", "anchor", "wall")
    }, shifts={"storm": (0, 60 * TICK), "fade": (0, 60 * TICK)})  # fmt: skip


def outside(r: Request) -> Outside:
    return Outside(lambda: Live(revision_of(r.task), r.document_sha256, r.epoch), lambda *_: "fixture")


def move(x: float, y: float, z: float) -> Candidate:
    return make((Op("move", "lantern", (x, y, z)),))


@pytest.mark.parametrize("height", [Fraction(1), Fraction(2), Fraction(5, 2), Fraction(3)])
@pytest.mark.parametrize("kind", ["x", "edge-height", "relative-height", "centre-distance", "edge-gap", "protected"])
def test_authored_minimal_pair(kind: str, height: Fraction) -> None:
    h = float(height)
    good, bad = move(h, 0.25, 0), move(h + 0.25, 0.25, 0)
    if kind == "x":
        rule = Obligation("coordinate", "lantern", SPAN, height * 100, "cm", axis="x")
    elif kind == "edge-height":
        rule = Obligation("lower-edge", "lantern", SPAN, height, "m")
        good, bad = move(0, h + 0.25, 0), move(0, h, 0)
    elif kind == "relative-height":
        rule = Obligation("height-delta", "lantern", SPAN, height, "m")
        good, bad = move(0, h + 0.25, 0), move(0, 0.25, h)
    elif kind == "centre-distance":
        rule = Obligation("centre-distance", "lantern", SPAN, height, "m", reference="anchor")
        good, bad = move(0, 0.25, 4 - h), move(0, 0.25, 4 - h - 0.25)
    elif kind == "edge-gap":
        rule = Obligation("edge-gap", "lantern", SPAN, height, "m", reference="anchor")
        good, bad = move(0, 0.25, 3.5 - h), move(0, 0.25, 3.75 - h)
    else:
        rule = Obligation("unchanged", "wall", SPAN, field="material")
        bad = make((*good.ops, Op("set material", "wall", "amber")))
    r = request(good, bad)
    q = replace(r, shifts={})
    checked = verify(q, Contract.bind(q, (rule,)), outside(q))
    assert checked.status == "proposed" and checked.proposal
    assert checked.proposal.body["candidateId"] == good.id
    just_bad = replace(q, task=replace(q.task, candidates=(bad,)))
    stopped = verify(just_bad, Contract.bind(just_bad, (rule,)), outside(just_bad))
    assert stopped.status == "abstained" and stopped.proposal is None
    assert stopped.findings and stopped.findings[0].reason in {"requirement-not-met", "protected-field-changed"}


def test_the_legacy_pipeline_can_offer_the_wrong_lantern_height() -> None:
    low = move(1, 2.5, 0)
    r = replace(request(low), shifts={})
    assert run(r, outside(r)).status == "proposed"
    requirement = Obligation("lower-edge", "lantern", SPAN, Fraction(5, 2), "m", relation="at-least")
    new = verify(r, Contract.bind(r, (requirement,)), outside(r))
    assert new.status == "abstained" and new.findings[0].measured == Fraction(9, 4)


@pytest.mark.parametrize(
    ("kwargs", "reason"),
    [
        ({"axis": None}, "missing-axis"),
        ({"value": None}, "missing-value"),
        ({"unit": "deg"}, "unsupported-unit"),
        ({"reference": "missing"}, "unknown-reference"),
        ({"target": "other"}, "unknown-target"),
        ({"tolerance": Fraction(1, 10)}, "missing-tolerance-source"),
        ({"span": (0, 500)}, "invalid-source-span"),
    ],
)
def test_one_focus_for_an_incomplete_obligation(kwargs: dict[str, Any], reason: str) -> None:
    r = replace(request(move(1, 0.25, 0)), shifts={})
    rule = replace(Obligation("coordinate", "lantern", SPAN, Fraction(1), "m", axis="x"), **kwargs)
    result = verify(r, Contract.bind(r, (rule,)), outside(r))
    assert result.status == "ask" and result.reason == reason and len(result.findings) == 1


def test_a_parent_change_cannot_claim_a_world_coordinate() -> None:
    mutation = make((Op("reparent", "lantern", "anchor"), Op("move", "lantern", (1, 0.25, 0))))
    r = replace(request(mutation), shifts={})
    rule = Obligation("coordinate", "lantern", SPAN, Fraction(1), "m", axis="x")
    result = verify(r, Contract.bind(r, (rule,)), outside(r))
    assert result.status == "abstained" and result.findings[0].reason == "world-transform-unavailable"


def test_scene_revision_timing_and_permission_are_bound() -> None:
    r = replace(request(move(1, 0.25, 0)), shifts={})
    rule = Obligation("coordinate", "lantern", SPAN, Fraction(1), "m", axis="x")
    contract = Contract.bind(r, (rule,))
    for task in (
        replace(r.task, scene=replace(r.task.scene, revision=8)),
        replace(r.task, timing=replace(r.task.timing, cues={"storm": 4 * TICK})),
    ):
        changed = replace(r, task=task)
        assert verify(changed, contract, outside(changed)).reason == "STALE_OBLIGATIONS"
    assert verify(r, contract, replace(outside(r), permitted=lambda *_: None)).reason == "NOT_PERMITTED"


def test_simultaneous_cues_are_held_with_the_whole_edit() -> None:
    move_and_cues = make(move(1, 0.25, 0).ops, {"storm": 12 * TICK, "fade": 12 * TICK})
    r = request(move_and_cues)
    task = replace(r.task, objectives=tuple(Objective("cue", (name,), 12 * TICK) for name in ("storm", "fade")))
    r = replace(r, task=task)
    rules = tuple(Obligation("cue-at", name, SPAN, Fraction(12), "s") for name in ("storm", "fade"))
    result = verify(r, Contract.bind(r, rules), outside(r))
    assert result.status == "manual" and result.proposal
    assert result.proposal.body["edit"] is None
    handoff = result.proposal.body["handoff"]
    assert isinstance(handoff, dict) and handoff["heldEdit"]
    wrong = replace(r, task=replace(task, candidates=(make(move_and_cues.ops, {"storm": 12 * TICK}),)))
    assert verify(wrong, Contract.bind(wrong, rules), outside(wrong)).proposal is None


def test_exact_gap_and_facing_survive_the_incumbent_handoff() -> None:
    world = worlds(load(check.FOLDER / "worlds.v1.json"))["gallery"]
    for words, kind in (
        ("Move the display case 0.5 m away from the locked pillar so the gap is 1 m.", "edge-gap"),
        ("Turn the statue to face the pillar.", "facing"),
    ):
        reading = ground(words, "en", world)
        assert reading.status == "proceed"
        q = read_request(reading, world, "demo", "a" * 64, 1)
        contract = from_brief(reading, world, q)
        assert [rule.relation for rule in contract.obligations if rule.kind == kind] == ["exact"]
        result = verify(q, contract, outside(q))
        assert result.status == "proposed", result


@pytest.mark.parametrize(
    ("words", "kind", "status"),
    [
        ("The gallery camera must see the statue.", "sightline", "satisfied"),
        ("The gallery camera must not see the statue.", "hidden", "abstained"),
    ],
)
def test_authored_visibility_is_checked_even_without_an_edit(words: str, kind: str, status: str) -> None:
    gallery = worlds(load(check.FOLDER / "worlds.v1.json"))["gallery"]
    objects = tuple(replace(o, parent=None) for o in gallery.scene.objects if o.id in {"o-cam", "o-statue"})
    world = World(replace(gallery.scene, objects=objects), gallery.timing)
    reading = ground(words, "en", world)
    assert reading.status == "proceed"
    q = read_request(reading, world, "demo", "a" * 64, 1)
    contract = from_brief(reading, world, q)
    assert [rule.kind for rule in contract.obligations] == [kind]
    result = verify(q, contract, outside(q))
    assert result.status == status and result.proposal is None
    if status == "satisfied":
        assert result.after_scene_sha256 == world.scene.digest()
    else:
        assert result.findings and result.findings[0].reason == "requirement-not-met"


def test_whole_object_protection_rejects_an_edited_note() -> None:
    world = worlds(load(check.FOLDER / "worlds.v1.json"))["gallery"]
    words = "Move the display case 0.5 m away from the locked pillar so the gap is 1 m. Do not change anything else."
    reading = ground(words, "en", world)
    assert reading.status == "proceed"
    q = read_request(reading, world, "demo", "a" * 64, 1)
    protected = next(i for w in reading.wants if w.kind == "protect" for i in w.ids if i in world.scene.by_id() and not world.scene.by_id()[i].locked)
    original = q.task.candidates[0]
    contract = from_brief(reading, world, q)
    control = verify(q, contract, outside(q))
    assert control.status == "proposed" and control.after_scene_sha256
    changed = make((*original.ops, Op("set notes", protected, "Changed despite the exclusion")))
    q = replace(q, task=replace(q.task, candidates=(changed,)), may_change={**q.may_change, protected: frozenset({"notes"})})
    result = verify(q, contract, outside(q))
    assert result.status == "abstained" and result.findings[0].reason == "protected-field-changed"


def test_a_protected_child_cannot_move_with_its_parent() -> None:
    q = request(make((Op("move", "anchor", (1, 0.25, 4)),)))
    scene = replace(q.task.scene, objects=tuple(replace(o, parent="anchor") if o.id == "lantern" else o for o in q.task.scene.objects))
    q = replace(q, task=replace(q.task, scene=scene))
    rule = Obligation("unchanged", "lantern", SPAN, field="position")
    result = verify(q, Contract.bind(q, (rule,)), outside(q))
    assert result.status == "abstained" and result.findings[0].reason == "protected-frame-changed"


def test_visibility_result_refuses_if_access_changes_during_the_final_check() -> None:
    gallery = worlds(load(check.FOLDER / "worlds.v1.json"))["gallery"]
    objects = tuple(o for o in gallery.scene.objects if o.id in {"o-cam", "o-statue"})
    world = World(replace(gallery.scene, objects=objects), gallery.timing)
    reading = ground("The gallery camera must see the statue.", "en", world)
    q = read_request(reading, world, "demo", "a" * 64, 1)
    permissions = iter(("fixture", None))
    result = verify(q, from_brief(reading, world, q), replace(outside(q), permitted=lambda *_: next(permissions)))
    assert result.status == "refused" and result.reason == "NOT_PERMITTED" and result.after_scene_sha256 is None


def test_a_nested_occluder_cannot_be_used_as_a_world_space_visibility_witness() -> None:
    world = worlds(load(check.FOLDER / "worlds.v1.json"))["gallery"]
    reading = ground("The gallery camera must not see the statue.", "en", world)
    q = read_request(reading, world, "demo", "a" * 64, 1)
    result = verify(q, from_brief(reading, world, q), outside(q))
    assert result.status == "abstained" and result.findings[0].reason == "measurement-unavailable"


@pytest.mark.parametrize("west_width", [4.0, 2.7])
def test_one_brief_moves_objects_in_two_rooms_or_withholds_the_whole_edit(west_width: float) -> None:
    objects = (
        replace(object_at("east-room", 4, 1, 0), kind="volume", size=(4, 4, 2)),
        replace(object_at("west-room", -4, 1, 0), kind="volume", size=(west_width, 4, 2)),
        replace(object_at("east-lantern", 5, 0.25, 0), name="east lantern"),
        replace(object_at("west-lantern", -5, 0.25, 0), name="west lantern"),
        replace(object_at("east-mark", 4, 0.25, 0), name="east mark"),
        replace(object_at("west-mark", -4, 0.25, 0), name="west mark"),
    )
    before = Scene("two-rooms", 1, "interior", (24, 24, 10), objects)
    may_change = {i: frozenset({"position"}) for i in ("east-lantern", "west-lantern")}
    world = World(before, Timing(0, {}), may_change=may_change)
    brief = "Move the east lantern 50 cm away from the east mark. Move the west lantern 250 mm away from the west mark."
    reading = ground(brief, "en", world)
    assert reading.status == "proceed"
    q = read_request(reading, world, "demo", "a" * 64, 1)
    rules = (Constraint("inside-zone", ("east-room", "east-lantern")), Constraint("inside-zone", ("west-room", "west-lantern")))
    q = replace(q, task=replace(q.task, constraints=rules))
    result = verify(q, from_brief(reading, world, q), outside(q))
    if west_width < 3:
        # The west lantern would extend to x=-5.5, past its room edge at -5.35.
        assert result.status == "abstained" and result.proposal is None and result.after_scene_sha256 is None
    else:
        expected = replace(
            before, objects=(*objects[:2], replace(objects[2], position=(5.5, 0.25, 0)), replace(objects[3], position=(-5.25, 0.25, 0)), *objects[4:])
        )
        assert result.status == "proposed" and result.after_scene_sha256 == expected.digest()
