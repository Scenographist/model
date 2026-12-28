"""Exact answers come from the shared cases, which were worked out by hand. TypeScript runs the same file."""

import json
from pathlib import Path
from typing import Any

import pytest

from scenographist_ml.errors import Refusal
from scenographist_ml.planner.tools import Budget, ToolSession, call_tool, read_frozen

CASES = json.loads((Path(__file__).resolve().parents[3] / "contracts/model-service/cases.v1.json").read_text())
SCENE = read_frozen(next(c["text"] for c in json.loads(CASES["request"]["text"])["context"] if c["kind"] == "scene"))


def refused(code: str) -> Any:
    return pytest.raises(Refusal, match=f"^{code}:")


@pytest.mark.parametrize("case", CASES["tools"]["cases"], ids=lambda c: f"{c['tool']} {json.dumps(c['input'])}")
def test_shared_cases(case: dict[str, Any]) -> None:
    if case["result"] is None:
        with refused("INVALID_TOOL_ARGUMENTS"):
            call_tool(SCENE, case["tool"], case["input"])
    else:
        assert call_tool(SCENE, case["tool"], case["input"]) == case["result"]


@pytest.mark.parametrize("given", [None, [], "bench", {"id": ""}, {"id": 5}, {"id": "x" * 101}, {"id": None}])
def test_arguments_of_another_shape(given: object) -> None:
    with refused("INVALID_TOOL_ARGUMENTS"):
        call_tool(SCENE, "scene.object", given)


@pytest.mark.parametrize("tool", ["scene.move", "shell", "", "scene.summary "])
def test_tools_that_do_not_exist(tool: str) -> None:
    with refused("TOOL_REFUSED"):
        call_tool(SCENE, tool, {})


@pytest.mark.parametrize("text", [
    "{", "[]", '{"bounds":{},"objects":[{"id":"a"}]}', '{"bounds":{},"objects":[],"objects":[]}',
    '{"bounds":{},"objects":[{"id":"a","name":"a","kind":"a","position":{"x":0,"y":0},"rotation":{"x":0,"y":0,"z":0},"size":{}}]}',
])  # fmt: skip
def test_scenes_that_cannot_be_read(text: str) -> None:
    with refused("SCENE_UNREADABLE"):
        read_frozen(text)


def test_a_session_keeps_to_its_budget_and_its_list() -> None:
    s = ToolSession(SCENE, Budget(max_tool_calls=1), ("scene.summary",))
    with refused("TOOL_REFUSED"):
        s.call("scene.object", {"id": "bench"})
    s.call("scene.summary", {})
    with refused("BUDGET_EXCEEDED"):
        s.call("scene.summary", {})
    assert [e["tool"] for e in s.evidence] == ["scene.summary"]
    ticks = iter([0.0, 5.0, 21.0])
    late = ToolSession(SCENE, Budget(), clock=lambda: next(ticks))
    late.call("scene.summary", {})
    with refused("BUDGET_EXCEEDED"):
        late.call("scene.summary", {})
    with refused("CANCELLED"):
        ToolSession(SCENE, Budget(), cancelled=lambda: True).call("scene.summary", {})
    with refused("BUDGET_REFUSED"):
        Budget(max_tool_calls=17)
