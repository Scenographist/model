"""Drafted places: what the solver has no word for. Its answers are recorded in the same file as those of `test_pipeline`."""

import json
import math
from dataclasses import replace
from typing import Any

import pytest

from scenographist_ml.data.candidates import make
from scenographist_ml.data.challenge import challenges
from scenographist_ml.data.scene import Constraint, Op, Scene
from scenographist_ml.data.schema import Objective, Task, Timing, judge
from scenographist_ml.errors import Refusal
from scenographist_ml.planner.layout import Search, Slide, ask_about, ask_again
from scenographist_ml.planner.places import KEPT, TRIED, draft
from scenographist_ml.planner.solver import CONFIRM, SOLVE

from .test_pipeline import World, request, thing

ROOM = Scene("scene-1", 3, "stage", (12.0, 10.0, 5.0), (
    thing("red", -4, 0, kind="figure", size=(0.5, 0.3, 1.75), locked=True), thing("blue", 4, 0, kind="figure", size=(0.5, 0.3, 1.75), locked=True),
    thing("cover", 0.5, 2.5, size=(1.2, 2.2, 2.4)), thing("lamp", 2, -3, kind="fixture", size=(0.3, 0.3, 0.4)),
))  # fmt: skip


def task(*rules: Constraint, wishes: tuple[Objective, ...] = (), scene: Scene = ROOM) -> Task:
    return Task(scene, "A brief", rules, wishes, Timing(2000, {}), ())


HIDE = task(Constraint("hidden", ("red", "blue")), wishes=(Objective("distance", ("cover", "red"), 4.5),))
RAISE = task(wishes=(Objective("height", ("lamp",), 3.8), Objective("distance", ("lamp", "blue"), 2.0)))
MAY: Any = {"may_change": {"cover": frozenset({"position"})}, "slides": {"cover": Slide(4.0)}}
LIFT: Any = {"may_change": {"lamp": frozenset({"position"})}, "slides": {"lamp": Slide(4.0, None, (0.0, 5.0))}}


def test_something_has_to_hide_something() -> None:
    world = World(HIDE)
    p = world.ask(request(HIDE, **MAY))
    assert p["status"] == "proposed" and p["evidence"]["solver"]["leftToHardChecks"] == [{"kind": "hidden", "from": "red", "to": "blue"}]
    assert p["candidateId"] in p["evidence"]["drafts"]["allowed"] and p["evidence"]["drafts"]["tried"] <= TRIED
    at = p["edit"]["body"]["actions"][0]["op"]["position"]
    assert math.hypot(at["x"] + 4, at["z"]) == pytest.approx(4.5, abs=0.01)
    assert judge(HIDE, make([Op("move", "cover", (at["x"], at["y"], at["z"]))])).feasible
    # The solver was asked first, and once more about the finished room.
    assert world.solver.asked == [SOLVE, SOLVE] and len(p["evidence"]["solver"]["confirmationSha256"]) == 64


def test_a_height_needs_a_permission_of_its_own() -> None:
    p = World(RAISE).ask(request(RAISE, **LIFT))
    assert p["status"] == "proposed" and p["edit"]["body"]["actions"][0]["op"]["position"]["y"] == 3.8
    flat = World(RAISE).ask(request(RAISE, **{**LIFT, "slides": {"lamp": Slide(4.0)}}))
    assert flat["status"] == "proposed" and flat["edit"]["body"]["actions"][0]["op"]["position"]["y"] == 0.2
    for lift in ((-1.0, 2.0), (3.0, 2.0), (0.0, 5.1), (0.0, math.inf)):
        with pytest.raises(Refusal, match=r"^FREEDOM_REFUSED"):
            ask_about(RAISE, {"lamp": Slide(4.0, None, lift)}, {}, Search())


def test_no_draft_leaves_what_is_allowed() -> None:
    near = draft(HIDE, {"cover": Slide(2.0)}, lambda: None)
    assert near.kept
    for c in near.kept:
        (op,) = c.ops
        assert isinstance(op.value, tuple) and math.hypot(op.value[0] - 0.5, op.value[2] - 2.5) <= 2.0 + 1e-9
    assert not draft(HIDE, {"cover": Slide(0.4)}, lambda: None).kept
    corner = draft(HIDE, {"cover": Slide(4.0, (0.0, -5.0, 6.0, 5.0))}, lambda: None).kept
    assert corner and all(isinstance(o.value, tuple) and o.value[0] >= 0.6 - 1e-9 for c in corner for o in c.ops)


@pytest.mark.parametrize("turn", [0.0, 90.0, 30.0])
def test_all_of_a_thing_stays_in_its_area(turn: float) -> None:
    """Its middle alone is not enough (found by Session 5)."""
    scene = replace(ROOM, objects=tuple(replace(o, rotation=(0.0, turn, 0.0)) if o.id == "cover" else o for o in ROOM.objects))
    t = replace(HIDE, scene=scene)
    free = draft(t, {"cover": Slide(4.0)}, lambda: None).kept
    at = free[0].ops[0].value
    assert isinstance(at, tuple)
    # By hand: a box of 1.2 by 2.2 m, turned.
    c, s = abs(math.cos(math.radians(turn))), abs(math.sin(math.radians(turn)))
    wide, deep = (1.2 * c + 2.2 * s) / 2, (1.2 * s + 2.2 * c) / 2

    def kept(more: float) -> set[str]:
        area = (at[0] - wide - more, at[2] - deep - more, at[0] + wide + more, at[2] + deep + more)
        return {k.id for k in draft(t, {"cover": Slide(4.0, area)}, lambda: None).kept}

    assert free[0].id in kept(0.001) and free[0].id not in kept(-0.001)
    assert not draft(t, {"cover": Slide(4.0, (at[0] - 0.1, at[2] - 0.1, at[0] + 0.1, at[2] + 0.1))}, lambda: None).kept


def test_drafts_are_few_and_apart_and_never_worse_than_no_change() -> None:
    for c in challenges():
        t = c.sample.task
        free = {o.id: Slide(3.0) for o in t.scene.objects if not o.locked}
        made = draft(t, dict(list(free.items())[:3]), lambda: None)
        assert made.tried <= TRIED and len(made.kept) <= KEPT
        assert all(judge(t, d).feasible for d in made.kept)
    there = replace(RAISE, objectives=(Objective("height", ("lamp",), 0.2),))
    assert not draft(there, {"lamp": Slide(4.0, None, (0.0, 5.0))}, lambda: None).kept


def test_stops_that_have_to_move_together() -> None:
    room = replace(ROOM, objects=(thing("a", -4, 0, locked=True), thing("b", 3, 0), thing("c", 0, 0)))
    t = task(Constraint("route-order", ("a", "b", "c")), scene=room)
    both = {"b": Slide(2.5), "c": Slide(2.5)}
    assert not draft(t, {"b": Slide(2.5)}, lambda: None).kept and not draft(t, {"c": Slide(2.5)}, lambda: None).kept
    made = draft(t, both, lambda: None).kept
    assert made and all({o.target for o in c.ops} == {"b", "c"} for c in made)


def test_a_caller_who_stops_and_a_solver_that_says_no() -> None:
    def stop() -> None:
        raise Refusal("CANCELLED", "now")

    with pytest.raises(Refusal, match=r"^CANCELLED"):
        draft(HIDE, {"cover": Slide(4.0)}, stop)

    class No:
        """Answers as recorded, but finds fault with the finished room."""

        def __init__(self) -> None:
            self.real = World().solver
            self.name, self.sha256, self.asked = self.real.name, self.real.sha256, 0

        def ask(self, operation: int, texts: Any, check: Any) -> Any:
            self.asked += 1
            assert operation != CONFIRM
            answer = self.real.ask(operation, texts, check)
            if self.asked == 1:
                return answer
            proof = {"limit": "rule-0", "why": "TOO_CLOSE", "ids": []}
            said = {**json.loads(answer), "status": "infeasible", "alternatives": [], "conflicts": [proof]}
            return json.dumps(said).encode()

    p = World(HIDE, solver=No()).ask(request(HIDE, **MAY))
    assert (p["status"], p["reason"], p["edit"]) == ("refused", "SOLVER_REFUSED", None)


def test_the_finished_room_is_asked_about_without_any_freedom() -> None:
    q = ask_again(HIDE, Search())
    assert b'"freedoms":[]' in q.raw and [c.kind for c in q.left] == ["hidden"]
