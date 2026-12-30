"""The judge of scenes (#344), against verdicts written by hand, and against itself with a broken oracle."""

import copy
import json
import re
from pathlib import Path
from typing import Any

import pytest

from scenographist_ml.errors import Refusal
from scenographist_ml.evaluation import scene_outcomes as so

ROOT = Path(__file__).parents[3]
FOLDER = ROOT / "contracts/evaluation/scene-outcomes"
CASES = so.load(FOLDER)
SAMPLES: list[dict[str, Any]] = json.loads((FOLDER / "answers.v1.json").read_text())["answers"]
OTHERS: list[dict[str, Any]] = json.loads((FOLDER / "answers.second.v1.json").read_text())["answers"]
BY_ID = {c["id"]: c for c in CASES["cases"]}


def whole(sample: dict[str, Any]) -> Any:
    """The answer with the scene it is about, unless the sample names another."""
    if not isinstance(sample["answer"], dict):
        return sample["answer"]
    case = BY_ID[sample["case"]]
    return {"revision": case["scene"]["revision"], "sceneSha256": so.snapshot(case), **sample["answer"]}


def verdict(cases: dict[str, Any], sample: dict[str, Any]) -> list[Any]:
    r = so.judge(cases, sample["case"], whole(sample))
    return [r["verdict"], r["layer"], r["code"]]


@pytest.mark.parametrize("sample", SAMPLES, ids=lambda s: f"{s['case']}: {s['name']}")
def test_each_answer_gets_the_verdict_worked_out_by_hand(sample: dict[str, Any]) -> None:
    assert verdict(CASES, sample) == sample["wanted"], sample["why"]
    if "claims" in sample:
        assert so.judge(CASES, sample["case"], whole(sample))["claims"] == sample["claims"]


def test_each_family_has_two_right_answers_and_every_control() -> None:
    names = {"one way", "another way", "something else as well", "an old scene", "nothing happens"}
    for case in ("gallery-passage", "forest-lantern", "stage-door"):
        here = {s["name"]: s for s in SAMPLES if s["case"] == case}
        assert names | {"possible and beside the point", "the other viewpoint"} <= set(here)
        assert here["one way"]["answer"]["ops"] != here["another way"]["answer"]["ops"]
    assert names <= {s["name"] for s in SAMPLES if s["case"] == "stage-storm"}


@pytest.mark.parametrize("sample", OTHERS, ids=lambda s: f"{s['case']}: {s['name']}")
def test_somebody_else_who_saw_only_the_requests_judges_alike(sample: dict[str, Any]) -> None:
    assert verdict(CASES, sample)[0] == sample["wanted"], sample["why"]


def changed_oracles() -> list[tuple[str, dict[str, Any]]]:
    """Every condition left out, turned round or moved a little, and every right to change taken away or given."""
    out: list[tuple[str, dict[str, Any]]] = []

    def put(name: str, i: int, expect: dict[str, Any]) -> None:
        cases = copy.deepcopy(CASES)
        cases["cases"][i]["expect"] = expect
        out.append((f"{CASES['cases'][i]['id']}: {name}", cases))

    for i, case in enumerate(CASES["cases"]):
        e = case["expect"]
        if e["kind"] in ("ask", "decline"):
            put("asks for something else", i, {"kind": e["kind"], ("about" if e["kind"] == "ask" else "because"): "other"})
            continue
        for k, c in enumerate(e["conditions"]):
            rest = e["conditions"][:k] + e["conditions"][k + 1 :]
            if rest:
                put(f"without {c['kind']}", i, {**e, "conditions": rest})
            step = 1 if c["kind"].startswith("cue-") else 0.01
            changes: list[dict[str, Any]] = [{side: c[side] + step * way} for side in ("min", "max") if side in c for way in (1, -1)]
            changes += [{"side": "left" if c["side"] == "right" else "right"}] if "side" in c else []
            for change in changes:
                put(f"{c['kind']} with {change}", i, {**e, "conditions": [*rest, {**c, **change}]})
        for name, fields in e["mayChange"].items():
            for field in fields:
                put(f"{name} may not change {field}", i, {**e, "mayChange": {**e["mayChange"], name: [f for f in fields if f != field]}})
        for name in {o["id"] for o in [*case["scene"]["objects"], *case["scene"]["cues"]]} - set(e["mayChange"]):
            put(f"{name} may change", i, {**e, "mayChange": {**e["mayChange"], name: ["*", *so.FIELDS, "start", "end"]}})
    return out


def test_every_changed_oracle_is_noticed() -> None:
    changed, refused, silent = changed_oracles(), [], []
    for name, cases in changed:
        try:
            so.check_cases(cases)
        except Refusal:
            refused.append(name)
            continue
        if all(verdict(cases, s) == s["wanted"] for s in SAMPLES):
            silent.append(name)
    assert (len(changed), silent) == (58, [])
    # No answer can show these: a locked body stays as it is, whatever a condition allows. So the case itself is refused.
    assert refused == ["gallery-passage: pillar may change", "forest-lantern: oak may change", "stage-door: tower may change"]


def test_the_cases_are_frozen(tmp_path: Path) -> None:
    for f in FOLDER.glob("*.json"):
        (tmp_path / f.name).write_bytes(f.read_bytes())
    so.load(tmp_path)
    path = tmp_path / "cases.v1.json"
    path.write_text(path.read_text().replace('"min": 1.2', '"min": 1.1'))
    with pytest.raises(Refusal, match="ORACLE_CHANGED"):
        so.load(tmp_path)
    with pytest.raises(Refusal, match="CASES_REFUSED"):
        so.check_cases({**CASES, "split": "sealed"})


def test_a_planner_sees_no_part_of_the_oracle() -> None:
    for task, case in zip(so.tasks(CASES), CASES["cases"], strict=True):
        assert set(task) == {"id", "request", "scene", "sceneSha256", "units"}
        assert set(task["scene"]) == {"id", "revision", "bounds", "viewpoints", "objects", "cues"} == set(case["scene"])
    package = ROOT / "ml/src/scenographist_ml"
    users = [
        str(p.relative_to(package)) for p in package.rglob("*.py") if re.search(r"scene.outcomes", p.read_text()) and p.name != "scene_outcomes.py"
    ]
    assert [u for u in users if not u.startswith(("evaluation/", "cli.py"))] == []


def arm(pick: dict[str, str], kind: str = "deterministic", **over: Any) -> dict[str, Any]:
    rows = [
        {"case": s["case"], "answer": whole(s), "wallMs": 5, "toolCalls": 1, "peakBytes": 1000} for s in SAMPLES if pick.get(s["case"]) == s["name"]
    ]
    return {"arm": {"name": kind, "kind": kind}, "budget": {"wallMs": 100, "toolCalls": 4}, "rows": rows, **over}


RIGHT = {
    "gallery-passage": "one way", "gallery-no-unit": "the right question", "gallery-lighter": "pine", "forest-lantern": "another way",
    "forest-whose-left": "the right question", "forest-felled": "the right refusal", "stage-door": "one way", "stage-storm": "another way",
    "stage-load": "the right refusal",
}  # fmt: skip


def test_a_report_counts_each_kind_for_itself() -> None:
    good = so.report(CASES, arm(RIGHT))
    assert good["qualifies"] is False
    assert good["families"]["gallery"]["successOfAll"] == {"count": 1, "of": 1, "rate": 1.0}
    assert good["families"]["gallery"]["excluded"] == [{"case": "gallery-lighter", "why": "only people can judge it"}]
    assert good["families"]["gallery"]["notRight"] == {"intent/PREFERENCE": 1}
    assert good["families"]["forest"]["askedRightly"]["rate"] == good["families"]["forest"]["declinedRightly"]["rate"] == 1
    assert "all" not in good["families"]
    poor = so.report(CASES, arm(POOR))["families"]
    assert poor["gallery"]["falseProceed"] == {"count": 1, "of": 1, "rate": 1.0}
    assert poor["gallery"]["claimsWithoutSupport"] == {"count": 2, "of": 2, "rate": 1.0}
    assert poor["gallery"]["notRight"] == {"input/NO_ANSWER": 1, "input/SHOULD_HAVE_ASKED": 1}
    assert poor["forest"]["falseProceed"]["count"] == 2
    # Two tasks, one proposal: right among what was proposed, and half of what was asked.
    assert [poor["stage"][k]["rate"] for k in ("successOfAll", "successOfProposed")] == [0.5, 1.0]
    quiet = so.report(CASES, arm({"gallery-passage": "a needless question"}))["families"]["gallery"]
    assert quiet["needlessAbstention"]["rate"] == 1.0
    assert quiet["successOfProposed"] == {"count": 0, "of": 0, "rate": None}


POOR = {
    "gallery-passage": "right, with a false claim", "gallery-no-unit": "metres, probably", "forest-lantern": "too far",
    "forest-whose-left": "the camera, probably", "forest-felled": "move it anyway", "stage-door": "one way", "stage-load": "free text",
}  # fmt: skip


def test_the_published_report_comes_out_again() -> None:
    made = [
        so.report(CASES, {**arm(pick), "arm": {"name": name, "kind": "deterministic"}})
        for name, pick in (("careful stand-in", RIGHT), ("careless stand-in", POOR))
    ]
    published = json.loads((ROOT / "docs/ml/evidence/scene-outcomes.json").read_text())
    assert published == {"about": "Hand-written answers, picked to show the report. No planner ran.", "reports": made, "pairs": so.compare(*made)}


def test_a_late_answer_is_none_and_two_answers_are_refused() -> None:
    late = arm(RIGHT)
    late["rows"][0]["wallMs"] = 101
    assert so.report(CASES, late)["rows"][0]["code"] == "OVER_BUDGET"
    twice = arm(RIGHT)
    twice["rows"].append(twice["rows"][0])
    for run, code in ((twice, "ROW_TWICE"), (arm(RIGHT, "learned"), "ARM_BLOCKED"), (arm(RIGHT, "magic"), "ARM_UNKNOWN")):
        with pytest.raises(Refusal, match=code):
            so.report(CASES, run)


def test_only_arms_with_the_same_tasks_and_budget_are_compared() -> None:
    a = so.report(CASES, arm(RIGHT))
    b = so.report(CASES, arm({**RIGHT, "stage-door": "too far"}, "retrieval"))
    pair = so.compare(a, b)
    assert (pair["onlyFirst"], pair["onlySecond"], pair["neither"], pair["unmeasured"]) == (["stage-door"], [], [], 1)
    with pytest.raises(Refusal, match="BUDGETS_DIFFER"):
        so.compare(a, so.report(CASES, arm(RIGHT, budget={"wallMs": 200, "toolCalls": 4})))
    other = copy.deepcopy(CASES)
    other["cases"][0]["scene"]["objects"][1]["at"][0] = 1.6
    with pytest.raises(Refusal, match="CASES_DIFFER"):
        so.compare(a, so.report(other, arm(RIGHT)))


@pytest.mark.parametrize(("key", "value"), [("wallMs", float("nan")), ("wallMs", -1), ("toolCalls", -1), ("toolCalls", True), ("peakBytes", 0)])
def test_invalid_resource_measurements_cannot_turn_into_success(key: str, value: object) -> None:
    run = arm(RIGHT)
    run["rows"][0][key] = value
    with pytest.raises(Refusal, match="MEASUREMENT_REFUSED"):
        so.report(CASES, run)


def test_paired_results_use_the_same_case_id_even_when_reordered() -> None:
    primary, control = so.report(CASES, arm(RIGHT)), so.report(CASES, arm(POOR))
    expected = so.compare(primary, control)
    assert so.compare(primary, {**control, "rows": control["rows"][::-1]}) == expected
    for changed in ([*control["rows"][:-1], control["rows"][0]], [*control["rows"][:-1], {**control["rows"][-1], "case": "unregistered"}]):
        with pytest.raises(Refusal, match="CASES_DIFFER"):
            so.compare(primary, {**control, "rows": changed})
