import copy
from collections.abc import Callable
from fractions import Fraction
from typing import Any

import numpy as np
import pytest

from scenographist_ml.affect.predictor import evaluate
from scenographist_ml.affect.predictor.adapters import reachable_fraction
from scenographist_ml.affect.predictor.components import clusters
from scenographist_ml.affect.predictor.contract import PARTITIONS, read_condition, read_packet, read_plan
from scenographist_ml.affect.predictor.evaluation import _estimate, _qualifies
from scenographist_ml.affect.predictor.metrics import Estimate, loss, paired, summarize
from scenographist_ml.canonical import canonical, digest_of
from scenographist_ml.errors import Refusal

from .fixtures import encoded, fixture_authority, synthetic


def test_signal_improves_but_never_qualifies_and_replays() -> None:
    data = synthetic()
    digest = evaluate(*encoded(data), authorize=fixture_authority(*data))
    again = evaluate(*encoded(data), authorize=fixture_authority(*data))
    result: dict[str, Any] = digest.report()
    assert result == again.report()
    assert result["sha256"] == digest_of({k: v for k, v in result.items() if k != "sha256"})
    assert result["reason"] == "SYNTHETIC_EVIDENCE_ONLY" and result["state"] == "blocked"
    assert result["arms"]["relational"]["coverage"] == 1
    assert result["improvements"]["ordinal"]["interval"][0] > 0.015
    assert result["improvements"]["context"]["interval"][0] > 0.015
    assert result["arms"]["relational"]["rps"] < result["arms"]["empirical"]["rps"]
    assert result["arms"]["relational"]["intervalCoverage"] == 1
    coords = data[-1]["cohorts"][0]["condition"]
    assert digest.predict(canonical(coords)) == {
        "schema": "scenographist-model.affect-cohort-estimate/v1",
        "status": "unknown",
        "aggregateOnly": True,
        "reason": "NO_APPROVED_HUMAN_HOLDOUT",
    }
    assert data[-1]["cohorts"][0]["participants"][0] not in canonical(result)


@pytest.mark.parametrize("kind", ["null", "shuffle"])
def test_negative_diagnostics_never_meet_improvement_margin(kind: str) -> None:
    data = synthetic(kind)
    result: dict[str, Any] = evaluate(*encoded(data), authorize=fixture_authority(*data)).report()
    assert "NO_CONFIDENT_IMPROVEMENT" in result["contexts"][0]["gateReasons"]
    band = result["improvements"]["ordinal"]["interval"]
    assert band is None or band[0] < data[0]["margin"]
    assert result["state"] == "blocked"


@pytest.mark.parametrize("field", ["family", "component", "lineage", "participants", "sceneId", "takeSha256", "graphSha256"])
def test_cross_split_leakage_fails_even_with_authorized_changed_bytes(field: str) -> None:
    data = synthetic()
    before = data[1]["cohorts"][0]
    after = data[-1]["cohorts"][1]
    if field in before:
        after[field] = copy.deepcopy(before[field])
    else:
        after["condition"]["exposure"][field] = before["condition"]["exposure"][field]
    with pytest.raises(Refusal, match="PREDICTOR_LEAKAGE"):
        evaluate(*encoded(data), authorize=fixture_authority(*data))


@pytest.mark.parametrize(
    "mutate",
    [
        lambda row: row["participants"].__setitem__(1, row["participants"][0]),
        lambda row: row["counts"].__setitem__(0, 100),
        lambda row: row["counts"].__setitem__(0, 2.5),
        lambda row: row["condition"].__setitem__("emotion", "personal"),
        lambda row: row["condition"]["features"].__setitem__("targetReachability", 2),
        lambda row: row["condition"].__setitem__("relationSha256", None),
    ],
)
def test_packet_rejects_personal_fields_and_invalid_aggregates(mutate: Callable[[dict[str, Any]], None]) -> None:
    data = synthetic()
    mutate(data[1]["cohorts"][0])
    with pytest.raises(Refusal):
        evaluate(*encoded(data), authorize=fixture_authority(*data))


@pytest.mark.parametrize("action", ["preregister", "synthetic-fit", "calibrate", "held-out", "independent-custody", "features", "rating-provenance"])
def test_requires_every_live_scope(action: str) -> None:
    data = synthetic()
    allowed = fixture_authority(*data)
    with pytest.raises(Refusal, match="PREDICTOR_AUTHORITY"):
        evaluate(*encoded(data), authorize=lambda a, p, d: a != action and allowed(a, p, d))


def test_source_feature_withdrawal_invalidates_readback() -> None:
    data = synthetic()
    allowed = fixture_authority(*data)
    stale: set[str] = set()
    result = evaluate(*encoded(data), authorize=lambda a, p, d: d not in stale and allowed(a, p, d))
    result.report()
    stale.add(digest_of(data[1]["cohorts"][0]["condition"]))
    with pytest.raises(Refusal, match="PREDICTOR_AUTHORITY"):
        result.report()


def test_holdout_only_passes_after_exact_preregistration() -> None:
    data = synthetic()
    prior = fixture_authority(*data)
    data[0]["margin"] = 0.002
    with pytest.raises(Refusal, match="PREDICTOR_AUTHORITY"):
        evaluate(*encoded(data), authorize=prior)


def test_fixture_approval_cannot_admit_training_or_a_human_packet() -> None:
    data = synthetic()
    allowed = fixture_authority(*data)
    data[0].update(synthetic=False, minClusters=20, minCohort=15)
    prereg = digest_of(data[0])
    for packet in data[1:]:
        packet.update(synthetic=False, planSha256=prereg)
    with pytest.raises(Refusal, match="PREDICTOR_AUTHORITY"):
        evaluate(*encoded(data), authorize=lambda a, p, d: (a, d) == ("preregister", prereg) or allowed(a, p, d))


@pytest.mark.parametrize(
    ("which", "reason"),
    [
        ("modality", "OUTSIDE_COMPARABLE_CONTEXT"),
        ("locale", "OUTSIDE_COMPARABLE_CONTEXT"),
        ("population", "OUTSIDE_COMPARABLE_CONTEXT"),
        ("scenario", "OUTSIDE_COMPARABLE_CONTEXT"),
        ("missing", "MISSING_OR_UNCALIBRATED_CHANNELS"),
        ("range", "OUTSIDE_FEATURE_SUPPORT"),
        ("covariance", "OUTSIDE_FEATURE_SUPPORT"),
        ("protocol", "OUTSIDE_COMPARABLE_CONTEXT"),
    ],
)
def test_unseen_context_masks_and_feature_values_abstain(which: str, reason: str) -> None:
    data = synthetic()
    result = evaluate(*encoded(data), authorize=fixture_authority(*data))
    item = copy.deepcopy(data[-1]["cohorts"][0]["condition"])
    if which == "modality":
        item["exposure"]["modality"] = "desktop"
    elif which == "locale":
        item["locale"] = "fr"
    elif which == "population":
        item["population"] = "other-cohort"
    elif which == "scenario":
        item["exposure"]["scenario"]["value"] = "alternate"
    elif which == "missing":
        item["features"]["illuminance"] = None
    elif which == "covariance":
        item["features"]["illuminance"] = 30
    elif which == "protocol":
        item["featureProtocolSha256"] = "0" * 64
    else:
        item["features"]["illuminance"] = 100000
    point = read_condition(item, result._plan)
    assert _estimate("relational", point, result._models, result._plan) == (None, reason)


def test_independent_ordinal_score_and_dependency_cluster_oracle() -> None:
    data = synthetic()
    plan = read_plan(canonical(data[0]))
    fixture = data[-1]
    row_a, row_b, row_c = fixture["cohorts"][:3]
    row_b["participants"][0] = row_a["participants"][0]
    row_c["lineage"] = row_b["lineage"]
    fixture["cohorts"] = [row_a, row_b, row_c]
    rows = read_packet(canonical(fixture), plan, PARTITIONS[-1]).cohorts
    assert clusters(rows) == ((0, 1, 2),)
    predicted = np.asarray([0.1, 0.2, 0.3, 0.3, 0.1])
    target = np.asarray([0.5, 0.0, 0.0, 0.0, 0.5])
    expected = sum((x - Fraction(1, 2)) ** 2 for x in map(Fraction, ("0.1", "0.3", "0.6", "0.9"))) / 4
    assert loss(predicted, target) == pytest.approx(float(expected))
    both = (Estimate(predicted, 0.02),) * 3
    comparison = paired(rows, both, both, seed=3, alpha=0.1)
    assert comparison == {"pairs": 3, "clusters": 1, "gain": 0.0, "interval": None}
    metrics = summarize(rows, both)
    assert metrics["clusters"] == 1 and metrics["coverage"] == pytest.approx(1.0)
    assert "CALIBRATION_FAILED" in _qualifies(plan, rows, {**metrics, "cdfCalibrationError": 0.3}, comparison, both)


def test_relation_permutation_direction_and_missing_endpoint() -> None:
    nodes = ("entrance", "gallery", "interior")
    edges = (("entrance", "gallery"), ("gallery", "interior"))
    assert reachable_fraction(nodes, edges, "entrance", ("interior",)) == 1
    assert reachable_fraction(nodes[::-1], edges[::-1], "entrance", ("interior",)) == 1
    assert reachable_fraction(nodes, edges, "interior", ("entrance",)) == 0
    with pytest.raises(Refusal, match="PREDICTOR_RELATION"):
        reachable_fraction(nodes, (("entrance", "foreign"),), "entrance", ("interior",))


def test_repeated_missing_mask_uses_only_its_supported_fit_and_calibration() -> None:
    data = synthetic()
    for packet in data[1:]:
        for row in packet["cohorts"][::2]:
            row["condition"]["features"]["illuminance"] = None
    outcome = evaluate(*encoded(data), authorize=fixture_authority(*data))
    report: dict[str, Any] = outcome.report()
    assert report["arms"]["relational"]["predicted"] == 32
    assert len(report["contexts"]) == 2


def test_preregistered_numeric_ordinal_scale_accepts_negative_and_fractional_levels() -> None:
    plan = synthetic()[0]
    plan["levels"] = ["-1", "-0.5", "0", "1/2", "1"]
    assert read_plan(canonical(plan)).levels == ("-1", "-1/2", "0", "1/2", "1")
    plan["levels"][-1] = "0.5"
    with pytest.raises(Refusal, match="PREDICTOR_SHAPE"):
        read_plan(canonical(plan))


def test_holdout_label_changes_cannot_change_coefficients_or_calibration() -> None:
    data = synthetic()
    selected = evaluate(*encoded(data), authorize=fixture_authority(*data)).report()
    hold = data[-1]
    for row in hold["cohorts"]:
        row["counts"] = row["counts"][::-1]
        row["ratingSha256"] = digest_of(["reversed-synthetic-criterion", row["ratingSha256"]])
    perturbed = evaluate(*encoded(data), authorize=fixture_authority(*data)).report()
    assert perturbed["modelSha256"] == selected["modelSha256"]
    assert perturbed["holdoutSha256"] != selected["holdoutSha256"]
    assert perturbed["arms"] != selected["arms"]
