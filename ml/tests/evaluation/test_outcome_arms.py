"""The arm around the planner: what it answers without asking a solver, and that it can't see the judge."""

import ast
import json
from pathlib import Path
from types import SimpleNamespace
from typing import Any

import pytest

from scenographist_ml.errors import Refusal
from scenographist_ml.evaluation import outcome_arms as arms
from scenographist_ml.evaluation import scene_outcomes as so

ROOT = Path(__file__).resolve().parents[3]
FOLDER = ROOT / "contracts/evaluation/scene-outcomes"
TASKS = {t["id"]: t for t in so.tasks(so.load(FOLDER))}
TYPED = {t["id"]: t for t in json.loads((FOLDER / "typed.v1.json").read_text())["requests"]}


class Nobody:
    name, sha256 = "nobody", "0" * 64

    def ask(self, *_: Any) -> bytes:
        raise Refusal("SOLVER_FAILED", "nobody answers here")


def ask(case: str, policy: str, **more: Any) -> dict[str, Any]:
    question = {"task": TASKS[case], "typed": TYPED[case], "policy": policy, "context": None, **more}
    return arms.answer(question, Nobody())


def test_it_never_imports_the_judge_or_reads_the_cases() -> None:
    source = Path(str(arms.__file__)).read_text()
    names = {a.name for n in ast.walk(ast.parse(source)) if isinstance(n, ast.Import | ast.ImportFrom) for a in n.names}
    modules = {n.module for n in ast.walk(ast.parse(source)) if isinstance(n, ast.ImportFrom)}
    assert not {"scene_outcomes", "load", "judge"} & names and "scene_outcomes" not in modules
    assert "contracts" not in source and "cases.v1" not in source


def test_what_could_not_be_typed_is_a_question_and_no_guess() -> None:
    assert ask("stage-door", "careful")["because"] == "not all of the request could be typed"
    assert ask("gallery-no-unit", "willing")["answer"]["kind"] == "ask"
    # With something to plan it needs the solver, and without one there is no edit.
    assert ask("stage-door", "willing") == {
        "answer": {"kind": "ask", "about": "other", "revision": 12, "sceneSha256": TASKS["stage-door"]["sceneSha256"]}, "because": "SOLVER_FAILED",
    }  # fmt: skip


def test_a_shift_becomes_the_time_at_which_the_cue_may_start() -> None:
    q = arms.request_of(TASKS["stage-storm"], TYPED["stage-storm"], "0" * 64)
    # By hand: the storm starts at 4 s and may go to between 5 s, where the door is over, and 6 s.
    assert dict(q.shifts) == {"storm": (5 * 705_600_000, 6 * 705_600_000)} and q.may_change == {}


def test_a_cue_for_a_person_reads_the_same_in_both_forms_of_the_planner(monkeypatch: pytest.MonkeyPatch) -> None:
    second = 705_600_000
    cues = [{"cueId": "storm", "fromTick": 4 * second, "toTick": 5 * second}]
    before = {"status": "proposed", "reason": None, "edit": None, "candidateId": "cand-1", "cues": cues}
    # The form of #349, where the product has no operation for a cue.
    handed: dict[str, Any] = {"candidateId": "cand-1", "heldEdit": None}
    after = {**before, "status": "abstained", "reason": "cue-needs-a-person", "candidateId": None, "handoff": handed}
    said = []
    for p in (before, after):
        monkeypatch.setattr(arms, "run", lambda *_, p=p, **__: SimpleNamespace(to_json=lambda: p))
        said.append(ask("stage-storm", "willing"))
    # By hand: the storm of 4 to 8 s starts at 5 s and keeps its length.
    end = 5 * second + next(c["end"] - c["start"] for c in TASKS["stage-storm"]["scene"]["cues"] if c["id"] == "storm")
    assert said[0] == said[1] and said[0]["because"] == "cand-1"
    assert (said[0]["answer"]["kind"], said[0]["answer"]["cues"]) == ("handoff", [{"id": "storm", "start": 5 * second, "end": end}])
    # With a move beside the cue there is no form for it, in neither.
    handed["heldEdit"] = {"body": {"actions": []}}
    with pytest.raises(Refusal, match="ARM_INPUT"):
        ask("stage-storm", "willing")


@pytest.mark.parametrize("change", [{"policy": "bold"}, {"task": {**TASKS["stage-door"], "sceneSha256": "0" * 64}}, {"typed": TYPED["stage-load"]}])
def test_a_wrong_input_ends_it(change: dict[str, Any]) -> None:
    question = {"task": TASKS["stage-door"], "typed": TYPED["stage-door"], "policy": "willing", "context": None, **change}
    if "typed" in change:
        assert arms.answer(question, Nobody())["because"] == "ARM_INPUT"
        return
    with pytest.raises(Refusal, match="ARM_INPUT"):
        arms.answer(question, Nobody())
