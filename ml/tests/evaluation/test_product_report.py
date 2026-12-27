import json
import os
from dataclasses import replace
from pathlib import Path
from typing import Any

import pytest

from scenographist_ml.canonical import digest_of
from scenographist_ml.data.candidates import Candidate, make
from scenographist_ml.data.challenge import manifest
from scenographist_ml.data.files import frozen
from scenographist_ml.data.scene import Op
from scenographist_ml.errors import Refusal
from scenographist_ml.evaluation.product_report import RECIPE, THRESHOLDS, Observation, Plan, observe, read_plan, read_thresholds, report, summarize
from scenographist_ml.evaluation.review import RULES, observations, pairs
from scenographist_ml.planner.score import WISHES
from scenographist_ml.runtime.artifacts import pretty

from .cases import LIMITS, cases, judged

ROOT = Path(__file__).parents[3]
WHERE = ROOT / "contracts/ml/review"
PLAN = json.loads((WHERE / "plan.v1.json").read_text())
FOUND = pairs()
MINE, OTHER = observations(FOUND, WISHES), observations(FOUND, RULES)


def plan_with(second: str = "available", **product: Any) -> Plan:
    """A plan for the invented limits, in which the second baseline exists."""
    reason = None if second == "available" else "gone"
    roles = {**PLAN["comparators"], "second": {"runner": "Workers AI", "state": second, "reason": reason, "decision": "D6"}}
    return read_plan({**PLAN, "comparators": roles, "product": {**PLAN["product"], "thresholdsSha256": digest_of(LIMITS), **product}})


def measured(rows: list[Observation], runner: str, *, covered: float = 1.0) -> list[Observation]:
    """As if these rooms and answers were real, which they are not. Only for the arithmetic."""
    return [replace(r, runner=runner, evidence="model-recording", cost_usd=0.001, requested=10, covered=round(10 * covered)) for r in rows]


def test_the_cases_that_the_product_replays_are_the_committed_ones() -> None:
    made = pretty({"limits": LIMITS, "cases": cases(LIMITS)})
    if os.environ.get("SCENO_RECORD"):
        (WHERE / "release-cases.v1.json").write_bytes(made)
    assert (WHERE / "release-cases.v1.json").read_bytes() == made


def test_each_limit_holds_at_the_limit_and_not_beyond_it() -> None:
    found = {c["name"]: c["comparison"]["verdict"] for c in cases(LIMITS)}
    passes, fails, blocked = "meets-thresholds", "below-thresholds", "blocked"
    for name, good in (("coverage", "over"), ("survival", "over"), ("survival of a baseline", "over"), ("cue", "under"), ("cost", "under")):
        bad = "under" if good == "over" else "over"
        assert [found[f"{name} {k}"] for k in (good, "at", bad)] == [passes, passes, fails], name
    assert (found["hard failures 0 over"], found["hard failures 1 over"]) == (passes, fails)
    assert found["cost unknown"] == found["one brief missing"] == found["second baseline missing"] == blocked
    assert found["invented evidence among real"] == found["invented evidence of a baseline"] == blocked
    assert found["beats the rules only"] == found["no cue measured"] == found["nothing measured"] == fails
    release = {c["name"]: c["release"]["state"] for c in cases(LIMITS)}
    assert release["just enough accept"] == "ready-for-owner-decision"
    assert {release[k] for k in ("one accept too few", "one review too few", "no reviews", "invented reviews do not fill up")} == {"blocked"}
    assert all(c["withoutComparison"]["state"] == "blocked" for c in cases(LIMITS))


def test_the_sums_are_those_of_the_product() -> None:
    """`product-scores.v1.json` was written by the product's own `evaluate` (see `tests/ml/product-report.test.ts`)."""
    recorded = json.loads((WHERE / "product-scores.v1.json").read_text())
    assert len(recorded["summaries"]) >= 4
    for theirs in recorded["summaries"]:
        rows = [
            Observation(
                s["runner"], s["briefId"], "f", s["domain"], s["status"], s["evidence"], s["featuresRequested"], s["featuresCovered"],
                s["hardFailures"], s["editSurvived"], tuple(s["cueResiduals"]), s["costUsd"], s["latencyMs"],
            )
            for s in recorded["scores"] if s["runner"] == theirs["runner"]
        ]  # fmt: skip
        assert digest_of(summarize(rows)) == digest_of(theirs), theirs["runner"]


def test_a_full_comparison_ends_at_an_owner_and_never_releases() -> None:
    mine, base = measured(MINE, "a"), measured(OTHER, "b", covered=0.5)
    out: Any = report(plan_with(), LIMITS, mine, base, measured(OTHER, "c", covered=0.5), reviews=judged(5))
    assert (out["blocked"], out["comparison"]["verdict"], out["release"]["state"]) == ([], "meets-thresholds", "ready-for-owner-decision")
    assert out["releases"] is False
    assert out["families"]["coverageGainOverRules"]["mean"] == 0.5


@pytest.mark.parametrize("state", ["missing", "withdrawn"])
def test_a_comparator_that_is_not_there_blocks_by_name(state: str) -> None:
    mine, base = measured(MINE, "a"), measured(OTHER, "b", covered=0.5)
    out: Any = report(plan_with(state), LIMITS, mine, base, (), reviews=judged(5), alternative=measured(OTHER, "c", covered=0.5))
    assert out["blocked"] == [f"second comparator Workers AI is {state}: gone (D6)"]
    assert (out["comparison"]["verdict"], out["release"]["state"]) == ("blocked", "blocked")
    # The alternative would have passed. That changes nothing.
    assert (out["alternative"]["promoting"], out["alternative"]["comparison"]["verdict"]) == (False, "meets-thresholds")
    with pytest.raises(Refusal, match=state):
        report(plan_with(state), LIMITS, mine, base, base)


def test_other_rooms_or_other_choices_are_no_comparison() -> None:
    mine, base = measured(MINE, "a"), measured(OTHER, "b", covered=0.5)
    for wrong in (base[1:], [replace(base[0], family="another"), *base[1:]], [replace(base[0], candidates_sha256="0"), *base[1:]]):
        out: Any = report(plan_with(), LIMITS, mine, wrong, base, reviews=judged(5))
        assert out["comparison"]["verdict"] == "blocked"
        assert out["blocked"] == [f"rules comparator {RULES} had other briefs or other candidates"]


def test_an_answer_where_there_is_none_blocks() -> None:
    mine, base = measured(MINE, "a"), measured(OTHER, "b", covered=0.5)
    none = observations(FOUND, WISHES, answerable=False)
    fine: Any = report(plan_with(), LIMITS, mine, base, base, unanswerable=none, reviews=judged(5))
    assert (fine["blocked"], fine["unanswerable"]) == ([], {"briefs": 44, "abstained": 44})
    bold: Any = report(plan_with(), LIMITS, mine, base, base, unanswerable=[replace(none[0], status="scored"), *none[1:]], reviews=judged(5))
    assert bold["release"]["state"] == "blocked"
    assert "1 of 44" in bold["blocked"][0]


def test_a_family_that_was_trained_on_may_not_judge() -> None:
    with pytest.raises(Refusal, match="also used for training"):
        report(plan_with(), LIMITS, MINE, OTHER, OTHER, trained_on={MINE[3].family})
    entries: Any = frozen()[2]["entries"]
    train = {e["family"] for e in entries if e["split"] == "train"}
    report(plan_with(), LIMITS, MINE, OTHER, OTHER, trained_on=train)


def test_unknown_cost_stays_unknown() -> None:
    rows = [replace(MINE[0], cost_usd=0.0), MINE[1]]
    assert summarize(rows)["costUsd"] == "unknown"
    assert summarize([replace(r, cost_usd=0.0) for r in rows])["costUsd"] == 0
    with pytest.raises(Refusal, match="asks for nothing"):
        summarize([replace(MINE[0], requested=0)])
    with pytest.raises(Refusal, match="each brief once"):
        summarize([MINE[0], MINE[0]])


def test_a_room_after_an_edit_is_scored_by_its_rules() -> None:
    sample = next(s for s, _ in FOUND if s.task.constraints and s.task.objectives)
    bare = observe(sample, "r", make(()), "synthetic")
    assert bare.requested == len(sample.task.constraints) + len(sample.task.objectives)
    assert observe(sample, "r", None, "synthetic").status == "missing"
    with pytest.raises(Refusal, match="not offered"):
        observe(sample, "r", make([Op("move", sample.task.scene.objects[0].id, (0.123, 0.0, 0.0))]), "synthetic")
    gone: Candidate = replace(sample.task.candidates[0], ops=(Op("move", "nothing", (0.0, 0.0, 0.0)),))
    task = replace(sample.task, candidates=(gone,))
    assert observe(replace(sample, task=task), "r", gone, "synthetic").status == "invalid"


def product(tmp_path: Path, limits: Any = LIMITS, named: str | None = None) -> Path:
    (tmp_path / THRESHOLDS).parent.mkdir(parents=True, exist_ok=True)
    (tmp_path / THRESHOLDS).write_text(json.dumps(limits))
    (tmp_path / RECIPE).write_text(json.dumps({"thresholdsDigest": named or digest_of(LIMITS)}))
    return tmp_path


def test_limits_are_read_from_the_product_every_time(tmp_path: Path) -> None:
    plan = plan_with(thresholdsVersion="test")
    assert read_thresholds(product(tmp_path), plan) == LIMITS
    lower = {**LIMITS, "hardFailuresMax": 2}
    for limits, named in ((lower, None), (lower, digest_of(lower)), (LIMITS, "0" * 64), ({**LIMITS, "version": "2"}, None)):
        with pytest.raises(Refusal, match="product"):
            read_thresholds(product(tmp_path, limits, named), plan)
    with pytest.raises(Refusal, match="not the thresholds"):
        report(plan, lower, MINE, OTHER, OTHER)


@pytest.mark.skipif(not os.environ.get("SCENO_PRODUCT_PATH"), reason="SCENO_PRODUCT_PATH is not set")
def test_the_limits_of_the_real_product_hold_at_their_limits_too() -> None:
    real = read_thresholds(Path(os.environ["SCENO_PRODUCT_PATH"]), read_plan(PLAN))
    found = {c["name"]: c["comparison"]["verdict"] for c in cases(real)}
    for name in ("coverage", "survival", "cue", "cost"):
        assert found[f"{name} at"] == "meets-thresholds", name
        assert {found[f"{name} under"], found[f"{name} over"]} == {"meets-thresholds", "below-thresholds"}, name


def test_the_plan_names_the_frozen_rooms_and_the_open_decision() -> None:
    plan = read_plan(PLAN)
    assert plan.raw["data"]["manifestSha256"] == frozen()[2]["sha256"]
    assert plan.raw["data"]["challengeSha256"] == manifest()["sha256"]
    assert plan.comparator("second")["state"] == "withdrawn"
    assert "D6" in plan.comparator("second")["decision"]


@pytest.mark.parametrize("change", [{"schema": "x"}, {"alternative": {"runner": "u", "adopted": True}}, {"extra": 1}])
def test_a_wrong_plan_is_refused(change: dict[str, Any]) -> None:
    with pytest.raises(Refusal):
        read_plan({**PLAN, **change})
    silent = {**PLAN["comparators"], "second": {**PLAN["comparators"]["second"], "reason": None}}
    with pytest.raises(Refusal, match="reason"):
        read_plan({**PLAN, "comparators": silent})


def test_no_invented_report_ends_in_anything_but_blocked() -> None:
    kept = json.loads((WHERE / "sample-reports.v1.json").read_text())
    for name in ("complete", "incomplete", "mismatched"):
        out = kept[name]
        assert (out["comparison"]["verdict"], out["release"]["state"], out["releases"]) == ("blocked", "blocked", False)
        assert out["planSha256"] == digest_of(PLAN)
        assert any("D6" in b for b in out["blocked"])
    assert "candidate: 21 of 82 briefs not scored" in kept["incomplete"]["comparison"]["reasons"]
    assert any("other briefs" in b for b in kept["mismatched"]["blocked"])
    assert kept["study"]["blocked"] == ["synthetic-reviewers"]
