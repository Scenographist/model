import json
import re
from dataclasses import replace
from fractions import Fraction
from itertools import product
from math import comb
from random import Random
from typing import Any

import pytest

from scenographist_ml.affect.ratings import compare_intent, summarize
from scenographist_ml.affect.ratings.report import _collapse, _Pair, _paired_summary, _Plan, _Sample
from scenographist_ml.affect.ratings.statistics import QUARTILES, dominance, interval, quantiles
from scenographist_ml.affect.schema import AffectTarget, Reading
from scenographist_ml.affect.schema.records import Locale
from scenographist_ml.affect.study import StudyLedger, build
from scenographist_ml.canonical import canonical
from scenographist_ml.errors import Refusal
from tests.affect.study.helpers import ROOT, SECRET, FixtureClock, enroll, fixture, reading

ORACLE = json.loads((ROOT / "ratings/numerical-oracle.v1.json").read_text())


def test_independent_ordinal_and_missing_not_at_random_oracles() -> None:
    known = ORACLE["ordinal"]
    points = [Fraction(point) for point, count in known["valueCounts"] for _ in range(count)]
    assert len(points) == known["independentParticipants"]
    lo, median, hi = quantiles(points[::-1], QUARTILES)
    assert [str(lo), str(hi)] == known["iqr"]
    assert str(median) == known["median"]
    assert quantiles([Fraction(1), Fraction(5)], (Fraction(1, 2),)) == (Fraction(1),)

    expected = ORACLE["paired"]
    outcomes = [Fraction(1)] * expected["gains"] + [Fraction()] * expected["ties"] + [Fraction(-1)] * expected["losses"]
    pairs = tuple(_Pair(f"synthetic-{i}", f"family-{i % 5}", i % 2 == 0, sign) for i, sign in enumerate([*outcomes, *([None] * expected["missing"])]))
    plan = _Plan(10, Fraction(1, 4), 200, "fixed")
    report = _paired_summary(pairs, plan, seed=41)
    assert report["independentPairs"] == expected["independentPairs"]
    assert report["dominance"] == expected["dominance"]
    assert report["extremeMissingBounds"] == expected["extremeMissingBounds"]
    assert report["transitions"] == {"increase": 20, "tie": 10, "decrease": 10}
    assert _paired_summary(pairs, replace(plan, max_missing=Fraction(1, 10)), seed=41)["status"] == "insufficient-completeness"
    assert _paired_summary(pairs[1:10], plan, seed=41)["status"] == "privacy-suppressed"
    assert _paired_summary(pairs[:15], plan, seed=41)["independentPairs"] == 15
    assert _paired_summary(pairs[:8] + pairs[-2:], plan, seed=41)["independentPairs"] is None


def test_independent_family_oracle_and_naive_row_counterexample() -> None:
    control = ORACLE["balancedClusters"]
    families = {str(i): (Fraction(sign),) * control["subjectsPerSceneFamily"] for i, sign in enumerate(control["sceneFamilySigns"])}
    exact = [sum(x > 0 for x in batch) for batch in product(control["sceneFamilySigns"], repeat=4)]
    assert [exact.count(wins) for wins in range(5)] == control["allPossibleWins"]
    # One all-positive draw has probability 1/16 at family level and 1/2**24 when rows are treated as independent.
    assert Fraction(exact.count(4), len(exact)) > Fraction(1, 40)
    assert Fraction(comb(24, 24), 2**24) < Fraction(1, 40)
    produced = interval(families, dominance, rounds=4000, seed=2027, fixed=False)
    assert produced is not None
    assert [produced["low"], produced["high"]] == control["interval"]
    assert produced == interval(dict(reversed(tuple(families.items()))), dominance, rounds=4000, seed=2027, fixed=False)
    assert interval({"only": families["0"]}, dominance, rounds=200, seed=2027, fixed=False) is None


def test_synthetic_cluster_interval_coverage_control() -> None:
    # Each artificial family has a shared fair coin sign and six correlated subjects.
    # An exhaustive reference shows that a zero-excluding interval occurs only when
    # every one of six families agrees. Nominal percentiles on a discrete effect can be conservative.
    batches = list(product((-1, 1), repeat=6))
    excluded = 0
    for sequence, signs in enumerate(batches):
        groups = {str(n): (Fraction(sign),) * 6 for n, sign in enumerate(signs)}
        bounds = interval(groups, dominance, rounds=180, seed=713 + sequence, fixed=False)
        assert bounds is not None
        excluded += int(Fraction(str(bounds["low"])) > 0 or Fraction(str(bounds["high"])) < 0)
    assert excluded == 2  # 62/64 enumerated populations cover the known null.


def test_randomized_conflicting_repeats_are_not_extra_people() -> None:
    rng = Random(52)  # noqa: S311 - fixed synthetic test
    for _ in range(100):
        value = Fraction(rng.randrange(1, 6))
        one = _Sample(value, "present")
        assert _collapse([one] * rng.randrange(1, 30)) == one
        assert _collapse([one, _Sample(value + 1, "present")]) == _Sample(None, "contradictory")
        assert _collapse([one, _Sample(None, "withheld")]).value is None


@pytest.fixture(scope="module")
def populated() -> tuple[StudyLedger, FixtureClock]:
    return populate()


def populate() -> tuple[StudyLedger, FixtureClock]:
    protocol = replace(fixture(planned=32), collect_until_ms=1_000_000, retain_until_ms=2_000_000)
    study = build(protocol, secret=SECRET)
    clock = FixtureClock()
    ledger = clock.make(study)
    for index, allocation in enumerate(study.assignments):
        id = enroll(ledger, index)
        number = index % 32
        for visit in allocation.visits:
            for occasion, binding in visit.arm.exposures:
                reported: list[Reading] | None = None
                if (
                    occasion == "end"
                    and visit.arm.condition in {"reference", "candidate-a"}
                    and (allocation.block.modality == "desktop" or number < 9)
                ):
                    valence = 1 if number < 10 else 3 if number < 22 else 5
                    value = valence if visit.arm.neutral else min(5, valence + 2)
                    reported = [
                        reading(study.protocol, value),
                        reading(study.protocol, 3, "comfort"),
                        Reading("aesthetic-emotions", "present", None, ("awe",) if number < 16 else ("tension",), None, ()),
                    ]
                ledger.record(id, visit.id, occasion, actual=binding, readings=reported)
            clock.now += study.protocol.break_ms
            # One synthetic participant's exposure clock is independent of every other participant.
            # The trusted service clock only needs the four within-visit intervals.
        # Complete every assignment before collection closes without regressing the ledger clock.
    return ledger, clock


def test_closed_reports_release_only_compatible_aggregates(populated: tuple[StudyLedger, FixtureClock]) -> None:
    ledger, clock = populated
    clock.now = ledger.study.protocol.collect_until_ms
    report = summarize(ledger)
    body: dict[str, Any] = report.json()
    assert body == summarize(ledger).json()
    assert body["humanCount"] == 0 and body["synthetic"] is True
    assert re.search(r"(?:participant|response)-[0-9a-f]{32}", canonical(body)) is None
    assert clock.authorized
    control = next(
        cell
        for cell in body["cells"]
        if cell["construct"] == "valence"
        and cell["exposure"]["modality"] == "desktop"
        and cell["occasion"] == "end"
        and cell["exposure"]["scenario"]["id"] == "desktop-reference"
    )
    assert control["independentParticipants"] == 32
    assert control["median"] == "3" and control["iqr"] == ["1", "5"]
    assert control["distribution"] == [{"value": str(i), "participants": n} for i, n in enumerate((10, 0, 12, 0, 10), 1)]
    assert control["uncertainty"]["method"] == "participant-percentile"
    assert control["missingness"] == {"enrolled": 32, "reasons": {}, "total": 0}
    contrast = next(row for row in body["paired"] if row["construct"] == "valence" and row["modality"] == "desktop")
    assert contrast["summary"]["dominance"] == "11/16" and contrast["summary"]["independentPairs"] == 32
    assert contrast["orderSensitivity"] is not None
    assert contrast["summary"]["uncertaintyStatus"] == "insufficient-scene-families"
    xr = next(row for row in body["paired"] if row["construct"] == "valence" and row["modality"] == "VR")
    assert xr["summary"]["status"] == "privacy-suppressed"
    assert all(value is None for key, value in xr["summary"].items() if key not in {"status", "uncertaintyStatus"})
    assert xr["orderSensitivity"] is None

    arm = next(arm for arm in ledger.study.protocol.blocks[0].arms if arm.neutral)
    context = arm.binding("end").context
    aim = AffectTarget("authored-goal", context, Locale("en-GB", "en-GB", None), (reading(ledger.study.protocol, 4),), ())
    verdict = compare_intent(report, aim, authorize=lambda _: True)
    assert verdict["comparisons"] == [{"construct": "valence", "occasion": "end", "status": "available", "medianRelativeToTarget": "below"}]
    with pytest.raises(Refusal, match="RATINGS_INCOMPATIBLE"):
        compare_intent(report, replace(aim, exposure=replace(context, instrument=replace(context.instrument, version="2"))), authorize=lambda _: True)
    with pytest.raises(Refusal, match="RATINGS_INTENT"):
        compare_intent(report, aim, authorize=lambda _: False)
    ledger.withdraw(ledger.study.assignments[0].id)
    with pytest.raises(Refusal, match="STUDY_INVALIDATED"):
        report.json()
