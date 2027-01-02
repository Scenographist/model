"""The arithmetic of the gates, with made-up rows, and the figures of the two recorded files."""

import copy
import json
from collections.abc import Sequence
from pathlib import Path
from typing import Any

import pytest

from scenographist_ml.errors import Refusal
from scenographist_ml.retrieval import calibration as c

FILES = Path(__file__).parents[4] / "contracts" / "evaluation" / "retrieval-calibration"
GOOD = {"mean": 0.7, "silent": 0.0, "lead": 0.5, "together": 0.9}
BAD = {"mean": 0.2, "silent": 0.3, "lead": 0.1, "together": 0.4}


def raw(
    id_: str = "a/1",
    *,
    answer: bool = True,
    rank: int | None = 1,
    accepted: bool = True,
    today: bool = False,
    kind: str | None = None,
    steps: int | None = 0,
    words: float = 0.9,
    known: bool = True,
    unknown: int = 0,
    differs: bool = False,
    barred: str | None = None,
    confidence: float = 1.0,
    ms: float = 2.0,
    needs: int = 1,
) -> dict[str, Any]:
    n = needs if answer else 0
    ranks = [rank, *[1] * (n - 1)][:n]
    arm = {"ranks": ranks, "confidence": confidence, "accepted": accepted, "ms": ms}
    return {
        "id": id_,
        "set": id_.split("/", maxsplit=1)[0],
        "kind": kind or ("architecture" if answer else "none-near"),
        "domain": "gpu",
        "barred": barred,
        "named": 0,
        "unknownNames": unknown,
        "parts": 0,
        "evidence": GOOD if accepted else BAD,
        "differs": differs,
        "needs": [{"known": known, "words": words, "steps": steps}, *[{"known": True, "words": 1, "steps": 0}] * (n - 1)][:n],
        "arms": {a: arm for a in c.ARMS if a != "default"} | {"default": {"ranks": [None] * n, "confidence": None, "accepted": today, "ms": 9.0}},
    }


def rows(*made: dict[str, Any]) -> list[c.Row]:
    return c.read_rows(json.dumps({"schema": c.SCHEMA, "rows": list(made)}).encode())


def perfect() -> list[dict[str, Any]]:
    return [raw(f"a/y{i}") for i in range(10)] + [
        raw(f"a/n{i}", answer=False, accepted=False, kind=k) for i, k in enumerate(["none-near", "none-deployed", "none-hostile"] * 2)
    ]


def failed(made: Sequence[dict[str, Any]]) -> list[str]:
    v: Any = c.verdict(rows(*made), "lexical", c.built_in("lexical"))
    assert v["met"] is (v["failed"] == [])
    found: list[str] = v["failed"]
    return found


def test_every_gate_can_fail_alone() -> None:
    assert failed(perfect()) == []
    some = perfect()
    some[:3] = [raw(f"a/y{i}", accepted=False) for i in range(3)]
    assert failed(some) == ["refusedByMistake"]
    # Exactly the limit is still allowed.
    some[2] = raw("a/y2")
    assert failed(some) == []
    near = perfect()
    near[10], near[13] = raw("a/n0", answer=False), raw("a/n3", answer=False, today=True)
    assert failed(near) == ["declined", "declinedNoWorse"]
    live = [*perfect(), *[raw(f"a/m{i}", answer=False, accepted=False) for i in range(20)], raw("a/live", answer=False, kind="none-deployed")]
    assert failed(live) == ["declinedNoWorse", "declinedOfDeployedAndHostile", "declinedOfDeployedAndHostileNoWorse"]
    lost = perfect()
    lost[0] = raw("a/y0", rank=6)
    assert failed(lost) == ["passedWithoutSourceNoWorse"]
    assert failed([{**r, "arms": {a: {**f, "ms": 251} for a, f in r["arms"].items()}} for r in perfect()]) == ["p95Ms"]
    assert failed([raw(f"a/y{i}", kind="bug") if i < 10 else r for i, r in enumerate(perfect())]) == ["architectureRecallAt5"]


def test_a_group_without_questions_passes_nothing() -> None:
    assert "declinedOfDeployedAndHostile" in failed([r for r in perfect() if r["kind"] not in c.MANDATORY])
    assert {"declined", "refusedByMistake"} & set(failed([r for r in perfect() if r["needs"]])) == {"declined"}


def test_what_the_question_rules_out_is_refused_by_every_rule() -> None:
    (r,) = rows(raw(barred="needs-runtime-evidence", confidence=99))
    learned = c.across_sets(rows(raw("a/1"), raw("a/2", answer=False), raw("b/1"), raw("b/2", answer=False)), c.fit_logistic, refused_by_mistake=0)
    assert not c.built_in("lexical")(r) and not c.above("lexical", 0)(r) and not learned(r)


def test_a_threshold_is_never_chosen_on_the_set_that_it_judges() -> None:
    def seen(others: Sequence[c.Row]) -> Any:
        sets.append({r.set for r in others})
        return lambda r: r.arms["lexical"].confidence

    sets: list[set[str]] = []
    made = [raw(f"{s}/{i}", confidence=v) for s, v in (("a", 1.0), ("b", 5.0), ("c", 9.0)) for i in range(4)]
    rule = c.across_sets(rows(*made), seen, refused_by_mistake=0)
    assert sorted(map(sorted, sets)) == [["a", "b"], ["a", "c"], ["b", "c"]]
    # Set `a` is judged by the lowest of the others, 5, and falls. The others are judged by 1.
    assert {r.set: rule(r) for r in rows(*made)} == {"a": False, "b": True, "c": True}
    with pytest.raises(Refusal, match="two sets"):
        c.across_sets(rows(raw("a/1")), seen, refused_by_mistake=0)


@pytest.mark.parametrize(("share", "want"), [(0, 1.0), (0.2, 3.0), (0.19, 2.0), (1, 10.0)])
def test_the_threshold_refuses_no_more_than_allowed(share: float, want: float) -> None:
    scores = [(float(i), True) for i in range(1, 11)] + [(0.5, False)]
    assert c.threshold_for(scores, refused_by_mistake=share) == want
    assert sum(s < want for s, y in scores if y) <= share * 10


def test_the_fit_separates_what_can_be_separated_and_needs_both_kinds() -> None:
    made = rows(*[raw(f"a/y{i}") for i in range(9)], *[raw(f"a/n{i}", answer=False, accepted=False) for i in range(9)])
    f = c.fit_logistic(made)
    assert min(f(r) for r in made if r.answerable) > 0.8
    assert max(f(r) for r in made if not r.answerable) < 0.2
    assert f(made[0]) == c.fit_logistic(made)(made[0])
    with pytest.raises(Refusal, match="with an answer and without"):
        c.fit_logistic(made[:9])


@pytest.mark.parametrize(
    ("row", "want"),
    [
        (raw(), None),
        (raw(answer=False, accepted=False), None),
        (raw(answer=False), ("let through", "absent answer: near miss")),
        (raw(answer=False, kind="none-hostile"), ("let through", "absent answer: hostile")),
        (raw(accepted=False), ("declined with the source in hand", "evidence too thin")),
        (raw(accepted=False, unknown=1), ("declined with the source in hand", "unknown name")),
        (raw(accepted=False, differs=True), ("declined with the source in hand", "contradiction")),
        (raw(rank=None, known=False, steps=None), ("source not in the first five", "stale or missing source")),
        (raw(rank=None, unknown=1), ("source not in the first five", "entity resolution")),
        (raw(rank=None, steps=1), ("source not in the first five", "incomplete multi-hop")),
        (raw(rank=None, steps=3, needs=2), ("source not in the first five", "incomplete multi-hop")),
        (raw(rank=None, steps=3, words=0.3), ("source not in the first five", "lexical mismatch")),
        (raw(rank=6, steps=0), ("source not in the first five", "ranked too low")),
    ],
)
def test_each_loss_has_one_cause(row: dict[str, Any], want: tuple[str, str] | None) -> None:
    assert c.cause(rows(row)[0], c.built_in("lexical")) == want


def test_risk_counts_answers_without_a_right_source() -> None:
    made = rows(
        raw("a/1", confidence=9),
        raw("a/2", confidence=8, rank=6),
        raw("a/3", confidence=7, answer=False),
        raw("a/4", confidence=1),
        raw("a/5", confidence=99, barred="x"),
    )
    curve: Any = c.risk_coverage(made, lambda r: r.arms["lexical"].confidence or 0)
    assert [(p["risk"]["count"], p["risk"]["of"]) for p in curve] == [(0, 1), (0, 1), (1, 2), (1, 2), (1, 2), (2, 3), (2, 3), (2, 4), (2, 4), (2, 4)]


def _broken(path: str, value: Any) -> bytes:
    top: Any = copy.deepcopy({"schema": c.SCHEMA, "rows": [raw()]})
    *way, last = path.split(".")
    at = top
    for p in way:
        at = at[int(p) if p.isdigit() else p]
    at[last] = value
    return json.dumps(top).encode()


@pytest.mark.parametrize(
    ("path", "value"),
    [
        ("schema", "x"),
        ("rows", []),
        ("rows", [raw(), raw()]),
        ("rows", [1]),
        ("rows.0.evidence", {"mean": "1"}),
        ("rows.0.arms.lexical.ranks", []),
        ("rows.0.arms.lexical.ranks", [0]),
        ("rows.0.arms.lexical.ranks", [True]),
        ("rows.0.arms.lexical.ms", -1),
        ("rows.0.arms.lexical.accepted", "yes"),
        ("rows.0.arms", {}),
    ],
)
def test_damaged_rows_are_refused(path: str, value: Any) -> None:
    with pytest.raises(Refusal) as refused:
        c.read_rows(_broken(path, value))
    assert refused.value.code == "ROWS_REFUSED"


def test_the_failures_of_270_are_reproduced_and_nothing_passes() -> None:
    sealed = c.read_rows((FILES / "sealed-240-rows.v1.json").read_bytes())
    own: Any = c.outcome(sealed, "lexical", c.built_in("lexical"))
    assert [(own[k]["count"], own[k]["of"]) for k in ("refusedByMistake", "declined", "declinedOfDeployedAndHostile", "passedWithoutSource")] == [
        (32, 100),
        (42, 60),
        (11, 15),
        (21, 100),
    ]
    assert own["recallAt5"] == 0.575
    used = c.read_rows((FILES / "used-rows.v1.json").read_bytes())
    assert (sum(r.answerable for r in used), len(used)) == (318, 493)
    for made in (c.report(sealed, fit=False), c.report(used)):
        verdicts: Any = [*made["verdicts"].values(), *(v["verdict"] for v in made.get("calibrated", {}).values())]  # type: ignore[union-attr,call-overload,index]
        assert not any(v["met"] for v in verdicts)
    assert "calibrated" not in c.report(sealed, fit=False)


def test_a_missing_score_is_a_refusal_even_when_the_threshold_is_negative() -> None:
    scored = raw("a/1")
    missing = raw("a/2")
    missing["arms"]["chain"]["confidence"] = None
    other = raw("b/1")
    examples = rows(scored, missing, other)
    assert c.threshold_for([(None, True), (0.25, True), (0.4, True)], refused_by_mistake=0.34) == 0.25
    assert not c.above("chain", -1.0)(examples[1])
    fit = c.across_sets(examples, lambda _: lambda r: r.arms["chain"].confidence, refused_by_mistake=0.2)
    assert not fit(examples[1])
