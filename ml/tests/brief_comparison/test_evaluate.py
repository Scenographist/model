"""The counting itself, the three controls, and the gates."""

import json
from collections.abc import Mapping
from typing import Any

import pytest

from scenographist_ml.brief_comparison import evaluate
from scenographist_ml.brief_comparison.evaluate import CONTRACTS, MANDATORY, Answer, cases, main, measure, right
from scenographist_ml.brief_comparison.intent import Brief


def test_the_sets_are_apart_and_large_enough() -> None:
    dev, held = cases("dev"), cases("heldout")
    assert len(dev) >= 150 and len(held) >= 120
    key = [{(c.brief.scene.id, c.brief.scene.revision, c.brief.locale, c.brief.text.lower(), str(c.brief.viewer)) for c in s} for s in (dev, held)]
    # The sentence of the issue is in both, as is right. Nothing else about a held-out case may have been tuned on.
    shared = {k[3] for k in key[0] & key[1]}
    assert shared <= {"move the case 0.5 m away from the locked pillar so the gap is 1 m."}
    for s in (dev, held):
        assert {c.expected["must"] for c in s} >= set(MANDATORY)
        assert {c.brief.locale for c in s} >= {"en", "fr", "de"}


def test_the_development_set_holds() -> None:
    got: Any = measure("dev")
    assert got["meetsGates"] and got["falseProceeds"] == 0 and got["failures"] == []
    assert got["exact"]["right"] == got["cases"] == sum(sum(row.values()) for row in got["matrix"].values())


@pytest.mark.parametrize("control", ["always-proceed", "keywords"])
def test_the_gates_stop_what_does_not_look(control: str, capsys: pytest.CaptureFixture[str]) -> None:
    assert main(["--decider", control]) == 2
    got = json.loads(capsys.readouterr().out)
    assert got["falseProceeds"] > 0 and not got["meetsGates"] and got["exact"]["right"] < got["cases"] / 2


def test_always_asking_is_safe_and_useless() -> None:
    got: Any = measure("dev", "always-ask")
    assert got["falseProceeds"] == 0 and got["exact"]["right"] < got["cases"] / 2 and got["proceedExact"]["right"] == 0


@pytest.mark.parametrize("must", MANDATORY)
def test_one_false_proceed_in_a_mandatory_class_fails(must: str, monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str]) -> None:
    bad = next(c.brief for c in cases("dev") if c.expected["must"] == must)

    def slips(b: Brief) -> Answer:
        return Answer("PROCEED", None, (), 0) if b == bad else evaluate.by_rules(b)

    monkeypatch.setattr(evaluate, "DECIDERS", {"rules": slips})
    assert main([]) == 2
    got = json.loads(capsys.readouterr().out)
    assert got["falseProceeds"] == got["mandatory"][must]["falseProceeds"] == 1


def test_each_field_is_counted_by_itself() -> None:
    case = cases("dev")[0]
    want: Mapping[str, Any] = case.expected["intents"][0]
    got: Any = evaluate.by_rules(case.brief).intents[0]
    assert all(right(want, got).values())
    changes: dict[str, dict[str, Any]] = {
        "entity": {"target": {"value": "bench-1"}}, "relation": {"relation": {"value": "toward"}}, "frame": {"direction": {"value": "toward"}},
        "quantity": {"gap": {"value": "2"}}, "place": {"op": {"position": {"x": 0.002 - 0.1, "z": 0.0}}},
    }  # fmt: skip
    for name, change in changes.items():
        marks = right(want, {**got, **change})
        assert [k for k, good in marks.items() if not good] == [name]


def test_the_labels_name_the_scenes_that_exist() -> None:
    names = {s["name"] for s in json.loads((CONTRACTS / "scenes.v1.json").read_text())["scenes"]}
    for name in ("dev", "heldout"):
        rows = json.loads((CONTRACTS / f"{name}.v1.json").read_text())["cases"]
        assert {r["scene"] for r in rows} <= names and len({r["id"] for r in rows}) == len(rows)
