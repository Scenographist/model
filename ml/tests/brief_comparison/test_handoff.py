"""One brief all the way: text, grounded request, question to the layout solver, proposal, and a look at the result.

The solver's answers are in `contracts/evaluation/brief-grounding/solver-answers.v1.json`, as the real program gave them.
With `SCENO_NATIVE=<program>` the program itself answers and has to give the same. `SCENO_RECORD=1` then writes them.
"""

import json
import os
from collections.abc import Callable, Mapping, Sequence
from dataclasses import replace
from pathlib import Path
from typing import Any

import pytest

from scenographist_ml.brief_comparison.evaluate import CONTRACTS
from scenographist_ml.brief_comparison.ground import ground
from scenographist_ml.brief_comparison.handoff import Handoff, handoff, measured, replay
from scenographist_ml.brief_comparison.intent import Brief
from scenographist_ml.canonical import sha256_hex
from scenographist_ml.errors import Refusal
from scenographist_ml.planner.baseline import Revision, revision_of
from scenographist_ml.planner.pipeline import Live, Outside, Proposal
from scenographist_ml.planner.solver import NAMES, NativeSolver

from .helpers import ASKED, brief, counted_gap, thing

ANSWERS, REPLAY = CONTRACTS / "solver-answers.v1.json", CONTRACTS / "replay.v1.json"
PROGRAM, RECORD = os.environ.get("SCENO_NATIVE"), os.environ.get("SCENO_RECORD") == "1"
DOCUMENT = "d" * 64


class Recorded:
    """The real answers to these questions. A question that is not among them fails the test."""

    name = "sceno-native"

    def __init__(self) -> None:
        self.held: dict[str, Any] = json.loads(ANSWERS.read_text()) if ANSWERS.is_file() else {"answers": {}}
        self.native = NativeSolver(Path(PROGRAM), sha256_hex(Path(PROGRAM).read_bytes())) if PROGRAM else None
        # The recorded answers carry the digest of the program that gave them, also when another build is compared.
        self.sha256 = self.native.sha256 if self.native and RECORD else self.held["programSha256"]
        self.asked = 0

    def ask(self, operation: int, texts: Sequence[bytes], check: Callable[[], None]) -> bytes:
        self.asked += 1
        check()
        key = sha256_hex(" ".join([NAMES[operation], *map(sha256_hex, texts)]).encode())
        if self.native:
            got = self.native.ask(operation, texts, check).decode()
            if RECORD:
                self.held = {
                    "about": "What sceno-native answered to the questions of ml/tests/brief_comparison/test_handoff.py",
                    "programSha256": self.sha256, "answers": dict(sorted({**self.held["answers"], key: got}.items())),
                }  # fmt: skip
                ANSWERS.write_text(json.dumps(self.held, indent=1, ensure_ascii=False) + "\n")
            assert self.held["answers"][key] == got
        return str(self.held["answers"][key]).encode()


def hand(b: Brief, **more: Any) -> Handoff:
    return handoff(b, ground(b), project="project-1", document_sha256=DOCUMENT, epoch=1, **more)


def go(b: Brief, h: Handoff, now: Callable[[], Revision] | None = None) -> tuple[Proposal, list[Any], Recorded]:
    solver = Recorded()
    scene = now or (lambda: revision_of(h.request.task))
    p, failed = replay(b, h, Outside(lambda: Live(scene(), DOCUMENT, 1), lambda *_: "grant-1", solver, clock=lambda: 2000))
    return p, failed, solver


def moved(p: Proposal) -> Mapping[str, Any]:
    edit: Any = p.body["edit"]
    (action,) = edit["body"]["actions"]
    found: Mapping[str, Any] = action["op"]
    return found


def test_from_a_sentence_to_a_proposal() -> None:
    b = brief()
    grounded, h = ground(b), hand(b)
    p, failed, solver = go(b, h)
    assert p.status == "proposed" and failed == [] and solver.asked == 2
    op = moved(p)
    assert (op["type"], op["id"], op["position"]) == ("move", "case-1", {"x": -0.1, "y": 0.55, "z": 0.0})
    # Measured by a way of counting that no part of the package uses.
    by = b.scene.by_id()
    case = replace(by["case-1"], position=(op["position"]["x"], op["position"]["y"], op["position"]["z"]))
    assert abs(counted_gap(by["pillar-1"], case) - 1) < 1e-3
    found: Any = p.to_json()
    assert found["proposalOnly"] is True and found["edit"]["intent"] == ASKED and found["edit"]["mayChange"] == {"case-1": ["position"]}
    assert found["evidence"]["solver"]["asked"] == {"rule-0": {"kind": "min-clearance", "between": ["pillar-1", "case-1"], "metres": 0.999}}
    whole = {
        "about": "The brief of #340 from its text to a proposal",
        "text": b.text,
        "grounded": grounded.to_json(),
        "unsaid": list(h.unsaid),
        "proposal": found,
    }
    if RECORD:
        REPLAY.write_text(json.dumps(whole, indent=1, ensure_ascii=False) + "\n")
    assert json.loads(REPLAY.read_text()) == whole


def test_the_solver_finds_room_that_the_words_leave_open() -> None:
    b = brief("Keep the case at least 2 m away from the pillar.")
    p, failed, _ = go(b, hand(b, reach=3.0))
    assert p.status == "proposed" and failed == [] and moved(p)["id"] == "case-1"
    case = replace(b.scene.by_id()["case-1"], position=(moved(p)["position"]["x"], 0.55, moved(p)["position"]["z"]))
    assert counted_gap(b.scene.by_id()["pillar-1"], case) >= 2 - 1e-3
    # Without a reach nothing may move, so there is nothing to propose.
    still, _, solver = go(b, hand(b))
    assert (still.status, still.reason, solver.asked) == ("abstained", "no-candidates", 0)


def test_a_place_that_is_taken_is_not_proposed() -> None:
    b = brief("Move the white plinth 1.8 m along +x.")
    assert ground(b).decision == "PROCEED"
    p, failed, _ = go(b, hand(b))
    assert p.status == "abstained" and failed == [] and p.body["edit"] is None


def test_a_cue_sends_the_whole_brief_to_a_person() -> None:
    """The product has no operation for a cue. The move goes with it, so nothing is done by halves (#342)."""
    b = brief("Move the red chair 0.5 m stage left and start the storm 10 s after dusk.", "stage")
    h = hand(b)
    p, failed, _ = go(b, h)
    assert (p.status, p.reason, p.body["edit"]) == ("abstained", "cue-needs-a-person", None)
    assert failed == [] and any(u.startswith("cue") for u in h.unsaid)
    by_hand: Any = p.body["handoff"]
    assert [(c["cueId"], c["plannedTick"]) for c in by_hand["cues"]] == [("storm", 70 * 705_600_000)]
    assert by_hand["heldEdit"]["body"]["actions"][0]["op"]["type"] == "move"


def test_a_newer_scene_stops_it() -> None:
    b = brief()
    h = hand(b)
    p, _, solver = go(b, h, lambda: replace(revision_of(h.request.task), revision=5))
    assert p.status == "refused" and p.reason == "STALE_REVISION" and solver.asked == 0


def test_a_result_that_misses_is_seen(monkeypatch: pytest.MonkeyPatch) -> None:
    b = brief()
    h = hand(b)
    p, _, _ = go(b, h)
    body = json.loads(json.dumps(p.body))
    body["edit"]["body"]["actions"][0]["op"]["position"]["x"] += 0.01
    off = replace(p, body=body)
    assert [f["kind"] for f in measured(b, h, off)] == ["gap", "position"]
    # Also when it is the planner that gives it back.
    monkeypatch.setattr("scenographist_ml.brief_comparison.handoff.run", lambda *_: off)
    assert [f["kind"] for f in go(b, h)[1]] == ["gap", "position"]


def test_what_is_not_handed_on() -> None:
    def code(b: Brief) -> str:
        with pytest.raises(Refusal) as caught:
            hand(b)
        return caught.value.code

    assert code(brief(scene="gallery-far")) == "NOT_GROUNDED"
    assert code(brief("Start the clue light at 5 s.", "forest")) == "CLOCK_UNSUPPORTED"
    turned = thing(brief("Keep at least 0.2 m clear between the case and the pillar."), "case-1", rotation=(0.0, 30.0, 0.0))
    assert code(turned) == "RULE_UNSUPPORTED"
    b = brief()
    newer = replace(b, scene=replace(b.scene, revision=5))
    with pytest.raises(Refusal, match="STALE_REVISION"):
        handoff(newer, ground(b), project="project-1", document_sha256=DOCUMENT, epoch=1)
