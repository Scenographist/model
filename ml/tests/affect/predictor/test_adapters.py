import json
from dataclasses import replace
from typing import Any

import pytest

from scenographist_ml.affect.predictor.adapters import check_synthetic_allocation, measurements, ordinal_counts
from scenographist_ml.affect.predictor.contract import read_condition, read_packet, read_plan
from scenographist_ml.canonical import canonical, digest_of
from scenographist_ml.errors import Refusal
from tests.affect.dataset.helpers import opened

from .fixtures import ROOT, synthetic


def test_reuses_actual_aff09_allocation_split_and_withdrawal() -> None:
    dataset = opened()
    data = synthetic()
    selected = next(source for source in dataset.sources if dataset.placements[source.entry.id].partition == "validation")
    e = selected.entry
    plan = {**data[0], "project": e.exposure.project_id, "instrumentSha256": e.exposure.instrument.sha256}
    packet = {**data[2], "manifestSha256": json.loads(dataset.manifest())["sha256"], "project": plan["project"], "planSha256": digest_of(plan)}
    row = packet["cohorts"][0]
    row["condition"]["exposure"] = e.exposure.to_json()
    row.update(family=digest_of(e.family), component=dataset.placements[e.id].component, lineage=[e.source])
    packet["cohorts"] = [row]
    packed = read_packet(canonical(packet), read_plan(canonical(plan)), "calibration")
    check_synthetic_allocation(dataset, packed)
    with pytest.raises(Refusal, match="PREDICTOR_ALLOCATION"):
        check_synthetic_allocation(dataset, replace(packed, split="development"))
    dataset.revoke(e.id)
    with pytest.raises(Refusal, match="DATASET_REVOKED"):
        check_synthetic_allocation(dataset, packed)


def test_curriculum_and_relational_reference_stay_separate_from_cohort_labels() -> None:
    # Existing commits contain authored development evidence, with separate witnesses and no ratings.
    evaluation = ROOT.parents[1] / "evaluation"
    curriculum = json.loads((evaluation / "domain-curriculum/manifest.v1.json").read_text())
    relation = json.loads((evaluation / "relation-pairs/manifest.v1.json").read_text())
    domains: dict[str, dict[str, int]] = curriculum["counts"]["domains"]
    assert len(domains) == 6 and all(by_split == {"test": 18, "train": 36, "validation": 18} for by_split in domains.values())
    assert curriculum["sealed"] is False and curriculum["rights"]["training"] == "not-granted"
    assert relation["training"] == "not-granted"
    counts = relation["counts"]
    assert (
        counts["flip/compact"]["contradictory"],
        counts["flip/relation-ablated"]["contradictory"],
        counts["flip/relational"]["contradictory"],
    ) == (
        12,
        15,
        0,
    )
    assert all(family["cases"][0]["winner"] == family["cases"][2]["winner"] for family in relation["families"])
    assert all(family["cases"][0]["winner"] != family["cases"][1]["winner"] for family in relation["families"])


def test_draft_ratings_adapter_requires_one_unsuppressed_exact_scope() -> None:
    data = synthetic()
    e = read_condition(data[1]["cohorts"][0]["condition"], read_plan(canonical(data[0]))).exposure
    cell: dict[str, Any] = {
        "exposure": e.to_json(),
        "occasion": "post",
        "locale": "en",
        "construct": "comfort",
        "scale": {"step": "1"},
        "status": "available",
        "independentParticipants": 15,
        "missingness": None,
        "distribution": [{"value": str(i), "participants": 5} for i in (1, 2, 3)],
        "median": "2",
        "iqr": ["1", "3"],
        "uncertainty": None,
        "uncertaintyStatus": "unknown",
    }

    class Source:
        def json(self) -> dict[str, Any]:
            body: dict[str, Any] = {
                "schema": "scenographist-model.affect-study-ratings/v1",
                "protocolSha256": "a" * 64,
                "instrument": e.instrument.to_json(),
                "synthetic": True,
                "humanCount": 0,
                "primaryConstruct": "comfort",
                "minCohort": 8,
                "withdrawn": 0,
                "cells": [cell],
                "paired": [],
            }
            return {**body, "sha256": digest_of(body)}

    report = Source()
    args: dict[str, Any] = {
        "exposure": e,
        "construct": "comfort",
        "occasion": "post",
        "locale": "en",
        "levels": ("1", "2", "3"),
        "minimum": 10,
        "synthetic": True,
    }
    expected = ordinal_counts(report, **args, verified=lambda exposure, sha: exposure == e and sha == report.json()["sha256"])
    assert expected == ((5, 5, 5), digest_of([report.json()["sha256"], cell]))
    with pytest.raises(Refusal, match="PREDICTOR_RATINGS"):
        ordinal_counts(report, **args, verified=lambda *_: False)
    cell["distribution"] = None
    assert ordinal_counts(report, **args, verified=lambda *_: True) is None


def test_feature_projection_refuses_field_identity_and_maps_only_available_signals() -> None:
    data = synthetic()
    e = read_condition(data[1]["cohorts"][0]["condition"], read_plan(canonical(data[0]))).exposure

    class Source:
        exposure = e

        def to_json(self) -> dict[str, Any]:
            return {
                "schema": "scenographist-model.affect-features/v1",
                "exposure": e.to_json(),
                "features": [
                    {
                        "name": "soundLevel",
                        "unit": "dB SPL re 20 uPa",
                        "status": "unknown",
                        "value": None,
                        "method": None,
                        "interval": None,
                        "reason": "missing-channel",
                        "source": None,
                    },
                    {
                        "name": "illuminance",
                        "unit": "lx",
                        "status": "known",
                        "value": 85,
                        "method": "verified",
                        "interval": None,
                        "reason": None,
                        "source": {"synthetic": True},
                    },
                ],
            }

        def digest(self) -> str:
            return digest_of(self.to_json())

    feature = Source()
    values, stamp = measurements(feature, e, verified=lambda exposure, sha: exposure == e and sha == feature.digest(), synthetic=True)
    assert values == {"enclosureVolume": None, "illuminance": 85, "soundLevel": None, "cueDensity": None}
    assert stamp == feature.digest()
    with pytest.raises(Refusal, match="PREDICTOR_FEATURE"):
        measurements(feature, replace(e, revision=e.revision + 1), verified=lambda *_: True, synthetic=True)
