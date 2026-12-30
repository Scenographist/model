from __future__ import annotations

import copy
import itertools
import json
from pathlib import Path
from typing import Any, cast

import pytest

from scenographist_ml.evaluation.dimensional import LAYERS, Case, Observation, Result, grid, load, score, summary
from scenographist_ml.evaluation.dimensional.replay import observe, replay

FOLDER = Path(__file__).resolve().parents[4] / "contracts/experience/evaluation/dimensional"
SPEC = cast("dict[str, Any]", load(FOLDER))
CASES = grid(tuple((row["name"], row["lineage"]) for row in SPEC["sequences"]))
EXPECTED = SPEC["observations"]


def judge(case: Case, received: Observation | None) -> Result:
    return score(case, received, EXPECTED, wall_budget_ms=SPEC["budget"]["wallMs"], tool_budget=SPEC["budget"]["toolCalls"])


def test_frozen_grid_covers_each_direction_and_never_qualifies() -> None:
    families = {case.family for case in CASES}
    assert families == {*LAYERS, *("-".join(pair) for pair in itertools.combinations(LAYERS, 2)), "sequence"}
    assert len({case.id for case in CASES}) == len(CASES) == 72
    for a, b in itertools.combinations(LAYERS, 2):
        paths = {case.layers for case in CASES if case.family == f"{a}-{b}" and case.decision == "proceed"}
        assert paths == {(a, b), (b, a)}
    report = summary(tuple(judge(case, observe(case)) for case in CASES))
    assert report["qualifies"] is False
    assert {row["verdict"] for row in cast("list[dict[str, object]]", report["results"])} == {"pass"}


@pytest.mark.parametrize("fault", SPEC["faults"], ids=[row["name"] for row in SPEC["faults"]])
def test_each_plausible_error_fails_its_layer(fault: dict[str, Any]) -> None:
    case = next(case for case in CASES if case.id == "gallery-route-to-quiet-visit")
    observation = observe(case)
    layer = fault["layer"]
    values = copy.deepcopy(observation.values)
    cast("dict[str, object]", values[layer])[fault["field"]] = fault["value"]
    result = judge(case, Observation("proceed", values, wall_ms=1, tool_calls=1))
    assert (result.verdict, result.checks) == ("fail", (layer,))
    if fault["name"] == "cue-rounded-early":
        assert [(r.field, r.unit, r.numerator, r.denominator) for r in result.residuals] == [("4D.startSeconds", "s", 7, 24)]
    if fault["name"] == "altered-renderer-geometry":
        assert [(r.field, r.unit, r.numerator) for r in result.residuals] == [("3D.renderGeometryMm", "mm", 90)]
    if fault["name"] == "5d-cost-sensory-mix":
        assert result.residuals == ()


def test_always_proceed_ask_or_refuse_unavailable_and_stale_controls() -> None:
    for case in CASES:
        if case.decision != "proceed":
            result = judge(case, Observation("proceed", {}, wall_ms=1, tool_calls=1))
            assert (result.verdict, result.checks) == ("fail", ("false-proceed",))
        else:
            assert judge(case, Observation("ask", {}, wall_ms=1, tool_calls=1)).verdict == "fail"
            assert judge(case, Observation("refuse", {}, wall_ms=1, tool_calls=1)).verdict == "fail"
        assert judge(case, None).verdict == "unavailable"
    example = CASES[0]
    assert judge(example, Observation("proceed", {}, wall_ms=5001, tool_calls=1)).checks == ("over-budget",)
    assert judge(example, Observation("proceed", {}, wall_ms=1, tool_calls=5)).checks == ("over-budget",)
    assert judge(example, Observation("proceed", {}, wall_ms=1, tool_calls=1)).checks == ("missing-layer",)


def test_public_oracle_must_match_frozen_bytes(tmp_path: Path) -> None:
    for name in ("cases.v1.json", "frozen.v1.json"):
        (tmp_path / name).write_bytes((FOLDER / name).read_bytes())
    data = json.loads((tmp_path / "cases.v1.json").read_text())
    data["observations"]["4D"]["startSeconds"] = [42, 1]
    (tmp_path / "cases.v1.json").write_text(json.dumps(data))
    with pytest.raises(ValueError, match="frozen snapshot"):
        load(tmp_path)


def test_dashboard_records_all_arms_and_keeps_unavailable_runs() -> None:
    report = replay(FOLDER)
    arms = cast("dict[str, dict[str, Any]]", report["arms"])
    assert report["qualifies"] is False
    assert {len(arm["results"]) for arm in arms.values()} == {72}
    assert [row["checks"] for row in arms["always-proceed"]["results"]].count(("false-proceed",)) == 45
    for name in ("retrieval", "constrained-planner", "learned"):
        assert {row["verdict"] for row in arms[name]["results"]} == {"unavailable"}
