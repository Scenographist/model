"""The brief reader still says what the recorded comparison of #399 holds. The rest of it is tested in TypeScript."""

import json
from pathlib import Path
from typing import Any

import pytest

from scenographist_ml.brief.cases import load, worlds
from scenographist_ml.evaluation import request_routing as rr

EVAL = Path(__file__).parents[3] / "contracts/evaluation"
FILES = [EVAL / "request-routing/cases.v1.json", EVAL / "request-routing/plain.v1.json"]
WORLDS = [EVAL / "brief-grounding/worlds.v1.json", EVAL / "request-routing/worlds.v1.json"]
KNOWN = {k: w for path in WORLDS for k, w in worlds(load(path)).items()}
CASES: list[dict[str, Any]] = [c for path in FILES for c in load(path)["cases"]]
RECORDED = {a["id"]: a["model"] for a in load(EVAL / "request-routing/report.f8e349a0.json")["answers"]}


@pytest.mark.parametrize("case", CASES, ids=lambda c: c["id"])
def test_reader_still_answers_the_same(case: dict[str, Any]) -> None:
    now = json.loads(json.dumps(rr.answer(case, KNOWN)))
    assert {k: v for k, v in now.items() if k not in ("id", "ms")} == RECORDED[case["id"]]
    assert len(now["ms"]) == (rr.TIMES if case["world"] else 0)


def test_what_was_expected_does_not_reach_the_reader() -> None:
    case = {k: v for k, v in CASES[0].items() if k not in ("expect", "why", "tests")}
    assert rr.answer(case, KNOWN)["digest"] == RECORDED[case["id"]]["digest"]


def test_the_command_prints_one_answer_for_each_case(capsys: pytest.CaptureFixture[str]) -> None:
    assert rr.main([str(FILES[1]), *map(str, WORLDS)]) == 0
    assert [a["id"] for a in json.loads(capsys.readouterr().out)] == [c["id"] for c in load(FILES[1])["cases"]]
