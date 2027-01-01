import json
from pathlib import Path

import pytest

from scenographist_ml.canonical import Json
from scenographist_ml.evaluation.dimensional.production import evaluate, replay

CONTRACTS = Path(__file__).resolve().parents[4] / "contracts/experience"
FIXTURE = CONTRACTS / "evaluation/dimensional/production-boundaries.v1.json"
GALLERY = CONTRACTS / "dimensions/schema/gallery.v1.json"


def test_public_challenge_replays_production_apis() -> None:
    report = replay(FIXTURE)
    results = report["results"]
    assert isinstance(results, list)
    assert len(results) == 28
    assert {row["family"] for row in results if isinstance(row, dict)} == {
        "ambiguous-scale",
        "coordinate-transform",
        "disputed-dimension",
        "incompatible-scenario",
        "missing-depth",
        "time-interpolation",
    }
    assert report["fixture"] == "f668509240866ad4e458dd05df750219efed0011adbf2923ee76f5415caa56b9"
    assert report["dimensions"] == "78848aecb86efaa95eb8d81afc401b04fce665896eea458794a4d69b33d5e625"
    assert report["passed"], [row for row in results if isinstance(row, dict) and not row["passed"]]
    assert report == replay(FIXTURE)
    assert report["independentReview"] == "pending"


def test_reference_comparison_catches_axis_sign_scale_and_uncertainty_mutants() -> None:
    reference: dict[str, Json] = {"state": "known", "value": [5, -1, 11]}
    assert evaluate({"state": "known", "value": [5, -1 + 1e-13, 11]}, reference, 1e-12)[0]
    for wrong in ([5, 1, 11], [5, 11, -1], [10, -2, 22], [5, -1]):
        assert not evaluate({"state": "known", "value": wrong}, reference, 1e-12)[0]
    assert not evaluate({"state": "known", "value": [5, -1, 11]}, {"state": "unknown", "code": "DEPTH_NEEDED"})[0]
    assert not evaluate({"state": "unknown", "code": "SCALE_UNKNOWN"}, {"state": "unknown", "code": "DEPTH_NEEDED"})[0]
    assert not evaluate({"state": "known", "value": "0.425"}, {"state": "known", "value": "17/40"})[0]


def test_empty_and_duplicate_challenges_cannot_get_a_passing_receipt(tmp_path: Path) -> None:
    fixture = tmp_path / "empty.json"
    fixture.write_text('{"schema":"scenographist-model.dimensional-production-challenges/v1","cases":[]}')
    with pytest.raises(ValueError, match="No production challenges"):
        replay(fixture, gallery_path=GALLERY)

    document = json.loads(FIXTURE.read_bytes())
    first = document["cases"][0]
    document["cases"] = [first, first]
    fixture.write_text(json.dumps(document))
    with pytest.raises(ValueError, match="Duplicate challenge"):
        replay(fixture, gallery_path=GALLERY)


def test_replay_uses_the_dimension_contract_adjacent_to_its_fixture(tmp_path: Path) -> None:
    case = tmp_path / "evaluation/dimensional/production-boundaries.v1.json"
    case.parent.mkdir(parents=True)
    case.write_bytes(FIXTURE.read_bytes())
    gallery = tmp_path / "dimensions/schema/gallery.v1.json"
    gallery.parent.mkdir(parents=True)
    document = json.loads(GALLERY.read_bytes())
    visitors = next(variant for variant in document["variants"] if variant["id"] == "visitors")
    visitors["bounds"]["most"] = "50"
    gallery.write_text(json.dumps(document))
    report = replay(case)
    results = report["results"]
    assert isinstance(results, list)
    failures = [row["id"] for row in results if isinstance(row, dict) and not row["passed"]]
    assert failures == ["scenario-outside-bounded-capacity"]
    assert replay(case, gallery_path=GALLERY)["passed"]


def test_scorer_requires_exact_status_shape_and_finite_numbers() -> None:
    zero: dict[str, Json] = {"state": "known", "value": {"tick": 0}}
    assert not evaluate({"state": "known", "value": {"tick": False}}, zero)[0]
    vector: dict[str, Json] = {"state": "known", "value": [1.0]}
    assert not evaluate({"state": "known", "value": [1.0], "unsupported": True}, vector, 1e-12)[0]
    assert not evaluate({"state": "known", "value": [float("nan")]}, vector, 1e-12)[0]
    assert not evaluate({"state": "known", "value": [True]}, vector, 1e-12)[0]
    with pytest.raises(ValueError, match="finite reference"):
        evaluate(vector, {"state": "known", "value": [float("inf")]}, 1e-12)
