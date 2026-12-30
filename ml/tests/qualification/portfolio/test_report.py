import copy
from pathlib import Path
from typing import Any, cast

import pytest

from scenographist_ml.canonical import digest_of, parse_json
from scenographist_ml.errors import Refusal
from scenographist_ml.qualification.portfolio.report import build_report

CASES = Path(__file__).resolve().parents[4] / "contracts/experience/qualification/portfolio/cases.v1.json"


def sealed(body: dict[str, Any]) -> dict[str, Any]:
    plain = {key: value for key, value in body.items() if key != "digest"}
    return {**plain, "digest": digest_of(plain)}


def observation() -> dict[str, Any]:
    return sealed(
        {
            "schema": "sceno.model.portfolio-observation/v1",
            "sourceSha": "a" * 40,
            "productSha": "b" * 40,
            "registryDigest": "c" * 64,
            "registryKind": "real",
            "authorityReviewed": False,
            "candidates": [
                {"id": "language", "kind": "chat", "admission": "pending", "builds": [{"id": "build", "digest": "d" * 64}]},
                {"id": "encoder", "kind": "embedding", "admission": "pending", "builds": []},
            ],
            "roles": {
                "code": ["language"],
                "long-context": ["language"],
                "embedding": ["encoder"],
                "reranking": [],
                "spatial-math": ["language"],
                "visual-reasoning": [],
            },
            "host": {"system": "linux", "arch": "x64", "fingerprint": "e" * 64},
            "runtimes": [
                {"id": id_, "state": "blocked" if id_ == "llama.cpp@cpu" else "unsupported", "reason": "not available"}
                for id_ in ("llama.cpp@cpu", "llama.cpp@metal", "llama.cpp@cuda:0", "mlx-lm@metal", "vllm@cuda:0")
            ],
            "runtimeManifests": dict.fromkeys(("llama-cpp", "mlx", "vllm"), "f" * 64),
        }
    )


def fixture_cases() -> dict[str, Any]:
    return cast(dict[str, Any], parse_json(CASES.read_bytes()))


def test_stable_report_compares_the_same_cases_and_exposes_only_offline_fallbacks() -> None:
    snapshot, inputs = observation(), fixture_cases()
    report = build_report(snapshot, inputs)
    assert build_report(copy.deepcopy(snapshot), copy.deepcopy(inputs)) == report
    assert report["digest"] == digest_of({key: value for key, value in report.items() if key != "digest"})
    assert report["sourceSha"] == "a" * 40 and report["productSha"] == "b" * 40
    rows = {r["id"]: r for r in report["roles"]}
    assert len(rows) == 11
    assert rows["code-architecture"]["candidates"][0]["id"] == "language"
    assert rows["code-architecture"]["comparison"]["deterministic"] == {"state": "synthetic", "choice": 0, "passed": False}
    for role, expected in (("code-architecture", 1), ("grounded-language", 0), ("embedding", 1), ("reranking", 1)):
        assert rows[role]["comparison"]["retrievalAssisted"] == {"state": "synthetic", "choice": expected, "passed": True}
    assert {row["family"] for row in rows.values() if row["comparison"]["deterministic"]["state"] == "synthetic"} == {
        "engineering",
        "retrieval",
        "spatial",
        "creative",
    }
    for row in rows.values():
        assert row["decision"]["eligibleServing"] is False
        assert row["comparison"]["localModel"] == {"state": "blocked", "reason": "NO_ADMITTED_SPECIALIST", "samples": 0, "metrics": None}
    assert report["adaptation"] == {"state": "blocked", "requires": ["#40", "#243", "#288", "data-rights"]}


def test_geometry_counterexamples_never_receive_an_answer_and_creative_roles_abstain() -> None:
    rows = {r["id"]: r for r in build_report(observation(), fixture_cases())["roles"]}
    for role in ("geometry", "scene-ranking"):
        assert rows[role]["comparison"]["deterministic"]["choice"] == "native-check-required"
        assert rows[role]["comparison"]["retrievalAssisted"]["state"] == "not-applicable"
    for role in ("visual-reasoning", "audio", "image", "video", "object"):
        assert rows[role]["comparison"]["deterministic"]["choice"] == "abstain"


def test_a_changed_build_invalidates_the_previous_report_identity() -> None:
    original = observation()
    changed = copy.deepcopy(original)
    changed["candidates"][0]["builds"][0]["digest"] = "9" * 64
    fixtures = fixture_cases()
    with pytest.raises(Refusal, match="observation digest disagrees"):
        build_report(changed, fixtures)
    new = build_report(sealed(changed), fixtures)
    assert new["digest"] != build_report(original, fixtures)["digest"]
    assert all(not row["decision"]["eligibleServing"] for row in new["roles"])


@pytest.mark.parametrize("overclaim", ["grant", "authorization", "measured", "receipt", "fixture", "device", "processor"])
def test_a_rehashed_claim_cannot_supply_positive_model_evidence(overclaim: str) -> None:
    value = observation()
    if overclaim == "grant":
        value["candidates"][0]["admission"] = "approved"
    elif overclaim == "authorization":
        value["authorityReviewed"] = True
    elif overclaim == "measured":
        value["runtimes"][0]["state"] = "measured"
    elif overclaim == "receipt":
        value["receipt"] = {"measured": True, "signed": True}
    elif overclaim == "fixture":
        value["registryKind"] = "synthetic"
    elif overclaim == "device":
        value["runtimes"][0]["id"] = "other-accelerator"
    else:
        value["candidates"][0]["processor"] = {"approved": True}
    with pytest.raises(Refusal, match="PORTFOLIO_OBSERVATION_REFUSED"):
        build_report(sealed(value), fixture_cases())


def test_missing_duplicate_and_fabricated_entries_are_refused() -> None:
    original = observation()
    cases = fixture_cases()
    cases["cases"][0]["expected"] = 99
    with pytest.raises(Refusal, match="PORTFOLIO_FIXTURE_REFUSED"):
        build_report(original, cases)
    replaced = fixture_cases()
    replaced["cases"][0]["query"] = "some other input"
    with pytest.raises(Refusal, match="only the pinned synthetic cases"):
        build_report(original, replaced)
    duplicate = copy.deepcopy(original)
    duplicate["runtimes"][0] = duplicate["runtimes"][1]
    with pytest.raises(Refusal, match="PORTFOLIO_OBSERVATION_REFUSED"):
        build_report(sealed(duplicate), fixture_cases())
    unknown = copy.deepcopy(original)
    unknown["roles"]["code"] = ["foreign"]
    with pytest.raises(Refusal, match="PORTFOLIO_OBSERVATION_REFUSED"):
        build_report(sealed(unknown), fixture_cases())
