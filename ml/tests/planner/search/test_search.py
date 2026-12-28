"""One search: what it may choose, what ends it, and that nothing but the problem decides the answer."""

import json
import os
from collections.abc import Callable, Mapping, Sequence
from dataclasses import dataclass, replace
from pathlib import Path
from typing import Any

import pytest

from scenographist_ml.canonical import canonical, sha256_hex
from scenographist_ml.data.candidates import Candidate, make
from scenographist_ml.data.generate import Dice
from scenographist_ml.data.scene import Constraint, Op
from scenographist_ml.data.schema import Objective, Task
from scenographist_ml.errors import Refusal
from scenographist_ml.planner.baseline import Revision, revision_of
from scenographist_ml.planner.pipeline import Live
from scenographist_ml.planner.search.bench import turned
from scenographist_ml.planner.search.problem import PRICES, Ask, Limits, Problem, Step
from scenographist_ml.planner.search.run import Outside, plan
from scenographist_ml.planner.search.tasks import DOCUMENT, Room, distance, ticks
from scenographist_ml.planner.search.truth import explore, wrong_with
from scenographist_ml.planner.solver import CONTRACT, NativeSolver

PROGRAM = os.environ.get("SCENO_NATIVE")


def outside(p: Problem, **more: Any) -> Outside:
    live = Live(revision_of(p.task), p.document_sha256, p.epoch)
    return Outside(**{"live": lambda: live, "enabled": True, **more})


def ask(p: Problem, limits: Limits = Limits(), **more: Any) -> dict[str, Any]:  # noqa: B008 - frozen
    made: dict[str, Any] = json.loads(json.dumps(plan(p, outside(p, **more), limits).to_json()))
    return made


def ended(answer: Mapping[str, Any]) -> tuple[str, str | None]:
    return answer["status"], answer["reason"]


def chosen(answer: Mapping[str, Any]) -> list[tuple[str, dict[str, Any]]]:
    return [(s["step"], s["candidate"]) for s in answer["steps"]]


def room() -> Room:
    """A post in the middle, and three boxes at the back wall."""
    r = Room("stage", (10, 10, 4))
    r.add("post", (0, 0), (0.4, 0.4, 3), "column", locked=True)
    for i, x in (("a", -3), ("b", 0), ("c", 3)):
        r.add(i, (x, -4.4), (1, 1, 1))
    return r


def trap() -> Room:
    """The best place for `a` is the only one for `b`."""
    r = room()
    r.place("a", [(2, 0), (4, 0)])
    r.place("b", [(2, 0)])
    r.wishes = [distance("a", "post", 2)]
    return r


def fuzz(d: Dice) -> Room:
    r = room()
    names = ["a", "b", "c"][: d.whole(2, 3)]
    r.rules = r.apart(names, d.between(0.2, 1.5))
    for n, i in enumerate(names):
        needs = [f"place-{names[n - 1]}"] if n and d.whole(0, 1) else []
        rule = Constraint(d.one_of(("sightline", "hidden")), ("post", i)) if d.whole(0, 2) == 0 else Constraint("min-clearance", ("post", i), 0.5)
        r.place(i, [(d.between(-2.5, 2.5), d.between(-2.5, 2.5)) for _ in range(d.whole(1, 4))], needs, [rule])
    r.wishes = [distance(i, "post", d.between(0.5, 3)) for i in names]
    return r


GREEDY = Limits(breadth=1, sweeps=1)


def test_the_best_first_step_can_be_a_trap() -> None:
    p = trap().problem("trap")
    assert explore(p).trap
    assert ended(ask(p, GREEDY)) == ("exhausted", "BREADTH")
    answer = ask(p)
    assert answer["status"] == "planned" and answer["proposalOnly"] is True and wrong_with(p, chosen(answer)) is None
    assert {s: c["ops"][0]["position"]["x"] for s, c in chosen(answer)} == {"place-a": 4, "place-b": 2}


def test_no_broken_rule_is_ever_accepted() -> None:
    """Against every combination, for 60 rooms: a plan is right, no plan means that there is none."""
    seen = {"planned": 0, "infeasible": 0}
    for n in range(60):
        p = fuzz(Dice(f"fuzz/{n}")).problem(f"fuzz-{n}")
        finished = explore(p).finished
        answer = ask(p, Limits(nodes=5000, cost=10**6, sweeps=5000))
        seen[answer["status"]] += 1
        assert answer["status"] == ("planned" if finished else "infeasible")
        if finished:
            assert wrong_with(p, chosen(answer)) is None
        # With little to spend it may give up, and it may not claim anything.
        short = ask(p, Limits(nodes=8, breadth=2))
        assert short["status"] != "infeasible" or not finished
        assert short["status"] != "planned" or wrong_with(p, chosen(short)) is None
    assert min(seen.values()) >= 5


def test_the_order_of_arrival_changes_nothing() -> None:
    for n in range(15):
        p = fuzz(Dice(f"order/{n}")).problem(f"order-{n}")
        assert canonical(ask(p)) == canonical(ask(turned(p))) == canonical(ask(p))


def test_the_order_of_the_steps_is_searched_too() -> None:
    r = room()
    # `a` may only go where `b` stands now, so `b` has to go first. Nobody wrote that down.
    r.place("a", [(0, -4.4)])
    r.place("b", [(0, 2)])
    assert [s for s, _ in chosen(ask(r.problem("swap")))] == ["place-b", "place-a"]


def test_a_state_is_expanded_once() -> None:
    r = room()
    for i in "abc":
        r.place(i, [({"a": -3, "b": 0, "c": 3}[i], 2)])
    answer = ask(r.problem("free"), Limits(breadth=20))
    # 3 orders of the first, 3 pairs and not 6, one end and not 3.
    assert answer["search"]["nodes"] == 3 + 6 + 3 and answer["search"]["repeatedStates"] == 3 + 2


def step(p: Problem, n: int, **changes: Any) -> Problem:
    return replace(p, steps=tuple(replace(s, **changes) if k == n else s for k, s in enumerate(p.steps)))


BAD: list[tuple[str, str, Callable[[Problem], Problem]]] = [
    ("blocked", "NO_STEPS", lambda p: replace(p, steps=())),
    ("blocked", "DUPLICATE_STEP", lambda p: replace(p, steps=(*p.steps, p.steps[0]))),
    ("blocked", "MISSING_DEPENDENCY", lambda p: step(p, 0, needs=("nowhere",))),
    ("blocked", "DEPENDENCY_CYCLE", lambda p: step(step(p, 0, needs=("place-b",)), 1, needs=("place-a",))),
    ("blocked", "DEPENDENCY_CYCLE", lambda p: step(p, 0, needs=("place-a",))),
    ("blocked", "UNKNOWN_REFERENCE", lambda p: step(p, 0, rules=(Constraint("camera-inside", ("ghost",)),))),
    ("blocked", "UNKNOWN_REFERENCE", lambda p: replace(p, task=replace(p.task, objectives=(Objective("cue", ("a",), 1),)))),
    ("blocked", "NO_CANDIDATES", lambda p: step(p, 0, allowed=())),
    ("blocked", "UNKNOWN_CANDIDATE", lambda p: step(p, 0, allowed=("cand-0000000000000000",))),
    ("blocked", "UNKNOWN_CANDIDATE", lambda p: step(p, 0, allowed=(), generator="nobody")),
    ("blocked", "UNKNOWN_CANDIDATE", lambda p: replace(p, task=replace(p.task, candidates=tuple(replace(c, ops=()) for c in p.task.candidates)))),
    ("blocked", "FACT_WITHDRAWN", lambda p: replace(step(p, 1, sources={p.steps[1].allowed[0]: ("survey",)}), withdrawn=frozenset({"survey"}))),
    ("asked", "UNRESOLVED_SLOT", lambda p: step(p, 0, unresolved=("material",))),
    ("asked", "UNKNOWN_REQUIREMENT", lambda p: step(p, 0, rules=(Constraint("min-clearance", ("post", "b")),))),
    ("refused", "NOT_PERMITTED", lambda p: replace(p, may_change={"a": frozenset({"position"})})),
    ("refused", "NOT_PERMITTED", lambda p: replace(p, may_change={"a": frozenset({"size"}), "b": frozenset({"position"})})),
    ("refused", "OBJECT_LOCKED", lambda p: replace(p, task=replace(p.task, scene=replace(p.task.scene, objects=tuple(
        replace(o, locked=True) for o in p.task.scene.objects))))),
]  # fmt: skip


@pytest.mark.parametrize(("status", "reason", "change"), BAD, ids=[f"{r}-{n}" for n, (_, r, _) in enumerate(BAD)])
def test_what_blocks_a_search_does_so_before_it_starts(status: str, reason: str, change: Callable[[Problem], Problem]) -> None:
    answer = ask(change(trap().problem("trap")))
    assert ended(answer) == (status, reason) and answer["about"]
    assert answer["search"]["nodes"] == answer["search"]["toolCalls"] == 0 and answer["steps"] == []


def test_a_muted_cue_stays() -> None:
    r = room()
    r.timing = replace(r.timing, cues={"dusk": 0}, muted=frozenset({"dusk"}))
    r.time("dusk", [4])
    assert ended(ask(r.problem("muted"))) == ("refused", "CUE_MUTED")


def test_it_is_off_until_somebody_turns_it_on() -> None:
    p = trap().problem("trap")
    assert ended(ask(p, enabled=False)) == ("refused", "SEARCH_DISABLED")
    assert Outside(lambda: pytest.fail("not even asked")).enabled is False


@pytest.mark.parametrize(
    ("limits", "reason"),
    [
        (Limits(breadth=1, sweeps=1), "BREADTH"),
        (Limits(depth=1), "DEPTH"),
        (Limits(nodes=4), "NODES"),
        (Limits(cost=4 * PRICES["nodes"]), "COST"),
        (Limits(tokens=10), "TOKENS"),
        (Limits(tool_calls=1), "TOOL_CALLS"),
        (Limits(seconds=5), "TIME"),
    ],
)
def test_a_limit_is_hard_and_says_nothing_about_what_is_possible(limits: Limits, reason: str) -> None:
    r = trap()
    if reason == "TOOL_CALLS":
        r.follow("c", "a", [(0, 2)])
    p, now = r.problem("trap"), iter(range(1000))
    answer = ask(p, limits, clock=lambda: next(now) if reason == "TIME" else 0, **({"scorer": Costly(7)} if reason == "TOKENS" else {}))
    s = answer["search"]
    assert ended(answer) == ("exhausted", reason) and answer["steps"] == []
    assert s["nodes"] <= limits.nodes and s["toolCalls"] <= limits.tool_calls and s["tokens"] <= limits.tokens and s["cost"] <= limits.cost
    # The very same question can be answered.
    assert ask(p)["status"] == "planned"


def test_the_smallest_budget_that_is_enough_is_enough() -> None:
    p = trap().problem("trap")
    spent = ask(p)["search"]
    exact = Limits(nodes=spent["nodes"], cost=spent["cost"])
    assert ask(p, exact)["status"] == "planned"
    assert ended(ask(p, replace(exact, nodes=exact.nodes - 1))) == ("exhausted", "NODES")
    assert ended(ask(p, replace(exact, cost=exact.cost - 1))) == ("exhausted", "COST")


@pytest.mark.parametrize("wrong", [{"nodes": 0}, {"breadth": 65}, {"seconds": float("nan")}, {"tokens": -1}, {"depth": True}])
def test_limits_have_limits(wrong: dict[str, Any]) -> None:
    with pytest.raises(Refusal, match="BUDGET_REFUSED"):
        Limits(**wrong)


def test_a_caller_can_stop_in_the_middle() -> None:
    p = fuzz(Dice("order/1")).problem("stop")
    whole = ask(p)["search"]["nodes"]
    for n in range(whole):
        left = iter([False] * (n + 1))
        answer = ask(p, cancelled=lambda left=left: next(left, True))
        assert ended(answer) == ("cancelled", "CANCELLED") and answer["search"]["nodes"] == n and answer["steps"] == []


def test_a_scene_or_a_right_that_changes_meanwhile_gives_no_plan() -> None:
    p = trap().problem("trap")
    fine = outside(p).live()
    other = Revision(p.task.scene.id, 2, p.task.scene.digest())
    for changed, reason in ((replace(fine, scene=other), "STALE_REVISION"), (replace(fine, document_sha256="e" * 64), "STALE_REVISION"),
                            (replace(fine, epoch=1), "PERMISSION_CHANGED")):  # fmt: skip
        for before in ([], [fine]):
            said = iter(before)
            answer = ask(p, live=lambda said=said, changed=changed: next(said, changed))
            assert ended(answer) == ("refused", reason) and answer["steps"] == []


@dataclass
class Costly:
    """Likes what the written scorer likes, or the opposite, and uses tokens."""

    each: int = 0
    sign: float = 1.0
    id: str = "costly"
    learned: bool = False

    def score(self, task: Task, candidates: Sequence[Candidate], tokens_left: int) -> tuple[Sequence[float], int]:
        return [self.sign * sum(o.value[0] for o in c.ops if isinstance(o.value, tuple)) for c in candidates], self.each


def test_a_scorer_changes_the_order_and_never_what_is_allowed() -> None:
    different = 0
    for n in range(20):
        p = fuzz(Dice(f"scorer/{n}")).problem("scored")
        left, right = (ask(p, Limits(nodes=5000, cost=10**6, sweeps=5000), scorer=Costly(1, s)) for s in (-1.0, 1.0))
        assert left["status"] == right["status"] == ("planned" if explore(p).finished else "infeasible")
        if left["status"] == "planned":
            assert wrong_with(p, chosen(left)) is wrong_with(p, chosen(right)) is None
            different += left["steps"] != right["steps"]
    assert different


def test_a_scorer_without_a_number_ends_the_search() -> None:
    for scorer in (Costly(sign=float("nan")), Costly(each=-1)):
        assert ended(ask(trap().problem("trap"), scorer=scorer)) == ("refused", "SCORE_REFUSED")


def generated(make_them: Callable[[Ask], list[Candidate]], **more: Any) -> Problem:
    p = trap().problem("made")
    return replace(p, steps=(Step("made", generator="g"),), generators={"g": make_them}, **more)


def beside(tool: str, x: float = 2) -> Callable[[Ask], list[Candidate]]:
    def g(ask: Ask) -> list[Candidate]:
        ask(tool, {"id": "a"} if tool == "scene.object" else {})
        return [make([Op("move", "a", (x, 0.5, 2))])]

    return g


def test_a_generator_uses_the_tools_on_the_list_and_nothing_else() -> None:
    answer = ask(generated(beside("scene.object")))
    assert answer["status"] == "planned" and answer["search"]["toolCalls"] == 1 and "object:a" in answer["steps"][0]["reads"]
    assert ended(ask(generated(beside("scene.write")))) == ("refused", "TOOL_REFUSED")
    assert ended(ask(generated(beside("scene.object"), tools=frozenset({"scene.summary"})))) == ("refused", "TOOL_REFUSED")
    assert ended(ask(generated(lambda _: [make([Op("move", "post", (1, 1.5, 1))])]))) == ("refused", "OBJECT_LOCKED")
    assert ended(ask(generated(lambda _: [make([Op("rotate", "a", (0, 5, 0))])]))) == ("refused", "NOT_PERMITTED")
    assert ended(ask(generated(lambda _: [replace(make([Op("move", "a", (1, 0.5, 1))]), id="mine")]))) == ("refused", "UNKNOWN_CANDIDATE")
    many = [make([Op("move", "a", (n / 100, 0.5, 2))]) for n in range(65)]
    assert ended(ask(generated(lambda _: many))) == ("refused", "LIMIT_REFUSED")


def test_a_generator_sees_what_the_step_before_it_did() -> None:
    r = room()
    r.place("a", [(2, 2)])
    r.follow("b", "a", [(-2, 0)])
    assert chosen(ask(r.problem("follow")))[1][1]["ops"][0]["position"] == {"x": 0, "y": 0.5, "z": 2}


class Says:
    """A solver that gives one status and counts how often it was asked."""

    name, sha256 = "says", "0" * 64

    def __init__(self, *statuses: str) -> None:
        self.statuses, self.asked = list(statuses), 0

    def ask(self, operation: int, texts: Sequence[bytes], check: Callable[[], None]) -> bytes:
        self.asked += 1
        check()
        status = self.statuses.pop(0) if len(self.statuses) > 1 else self.statuses[0]
        more: dict[str, Any] = {"alternatives": [{"id": "unchanged", "moves": []}]} if status == "alternatives" else {}
        more |= {"conflicts": [{"limit": "x", "why": "y", "ids": []}]} if status == "infeasible" else {}
        return json.dumps({"contract": CONTRACT, "problem": sha256_hex(texts[0]), "status": status, **more}).encode()


def test_the_solver_has_to_agree_to_the_finished_scene() -> None:
    p = trap().problem("trap")
    agrees, second, never = Says("alternatives"), Says("infeasible", "alternatives"), Says("infeasible")
    answer = ask(p, solver=agrees)
    assert answer["status"] == "planned" and answer["solver"]["status"] == "alternatives" and answer["search"]["toolCalls"] == 1
    r = room()
    r.place("a", [(2, 0), (4, 0)])
    assert ask(r.problem("two"), solver=second)["status"] == "planned" and second.asked == 2
    # The hard checks found a plan, so this is a disagreement and no proof.
    answer = ask(p, solver=never)
    assert ended(answer) == ("refused", "SOLVER_REFUSED") and answer["steps"] == []
    assert ended(ask(p, Limits(tool_calls=0), solver=agrees)) == ("exhausted", "TOOL_CALLS")


@pytest.mark.skipif(not PROGRAM, reason="SCENO_NATIVE names no solver")
def test_the_real_solver_agrees_and_says_what_it_left_to_others() -> None:
    assert PROGRAM
    solver = NativeSolver(Path(PROGRAM), sha256_hex(Path(PROGRAM).read_bytes()))
    r = trap()
    r.place("c", [(-2, 2)], (), [Constraint("route-order", ("c", "b"))])
    r.timing = replace(r.timing, cues={"dusk": 0})
    r.time("dusk", [4])
    answer = ask(r.problem("real"), solver=solver)
    assert answer["status"] == "planned" and answer["solver"]["leftToHardChecks"] == [{"kind": "route-order", "stops": ["c", "b"]}]
    assert next(c for s, c in chosen(answer) if s == "time-dusk")["cues"] == {"dusk": ticks(4)}


def test_nothing_of_the_input_is_missing_in_the_digest() -> None:
    p = trap().problem("trap")
    others = [replace(p, document_sha256="e" * 64), replace(p, epoch=1), step(p, 0, allowed=p.steps[0].allowed[:1]), replace(p, project="other"),
              replace(p, withdrawn=frozenset({"x"})), replace(p, task=replace(p.task, brief="other"))]  # fmt: skip
    digests = {ask(x)["problemSha256"] for x in (p, *others)}
    assert len(digests) == 1 + len(others) and p.document_sha256 == DOCUMENT
