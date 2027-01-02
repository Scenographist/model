"""Every authored scenario has its own immutable take and independent first-choice oracle."""

import json
import os
from collections import Counter
from pathlib import Path
from typing import Any

import pytest

from scenographist_ml.affect.hypotheses import generate
from scenographist_ml.affect.hypotheses.qualification import Case, portfolio_extension, qualify
from scenographist_ml.canonical import canonical, digest_of
from scenographist_ml.qualification.portfolio.report import REPORT

from .helpers import ROOT, brief, build, evidence, scene_data, table

CASES: list[dict[str, Any]] = table()["cases"]
ORACLE = json.loads((ROOT / "benchmark-oracle.v1.json").read_bytes())["cases"]


@pytest.mark.parametrize("row", CASES, ids=[row["id"] for row in CASES])
def test_synthetic_candidate_references_unchanged_and_reversible_handoffs(row: dict[str, Any]) -> None:
    context = build(row)
    result: dict[str, Any] = generate(canonical(brief(row)), context, evidence(row))
    assert result["status"] == "preview", result
    assert result["unchanged"]["status"] == "preflight-passed"
    assert result["unchanged"]["kind"] == "unchanged"
    assert len(result["alternatives"]) >= 2
    assert ORACLE[row["id"]]["preferred"] in {idea["id"] for idea in result["alternatives"][:2]}, result["routing"]
    graph = scene_data(row["venue"])[row["id"]]["graph"]
    references = {node["ref"] for node in graph["entities"]}
    for option in result["alternatives"]:
        assert set(option["preview"]["targetRefs"]) <= references
        assert option["preview"]["inverse"] and option["preview"]["forward"]
        assert option["preview"]["beforeSha256"] != option["preview"]["afterSha256"]
        assert option["research"] and all(e["status"] == "untested-hypothesis" for e in option["research"])
        assert "visitor-outcome-unmeasured" in option["uncertainty"]
    assert result["sha256"] == digest_of({k: v for k, v in result.items() if k != "sha256"})
    assert result == generate(canonical(brief(row)), context, evidence(row))


def test_diverse_hypothesis_benchmark_has_original_frozen_scenes() -> None:
    assert len(CASES) >= 24 and set(ORACLE) == {row["id"] for row in CASES}
    assert Counter(row["venue"] for row in CASES) == dict.fromkeys(("gallery", "stage", "retail", "hospitality", "festival", "film-game-vr"), 4)
    graphs = [scene_data(row["venue"])[row["id"]]["graph"] for row in CASES]
    assert len({g["sceneId"] for g in graphs}) == len(graphs)
    assert len({g["sceneDigest"] for g in graphs}) == len(graphs)
    for graph in graphs:
        assert digest_of({k: v for k, v in graph.items() if k != "digest"}) == graph["digest"]


def test_qualification_checks_all_three_routings_and_portfolio_receipt() -> None:
    fixtures = table()
    oracle = json.loads((ROOT / "benchmark-oracle.v1.json").read_bytes())
    cases = [
        Case(row["id"], row["venue"], ORACLE[row["id"]]["preferred"], generate(canonical(brief(row)), build(row), evidence(row))) for row in CASES
    ]
    qualification = qualify(cases, fixtures=digest_of(fixtures), oracle=digest_of(oracle))
    if output := os.environ.get("SCENO_AFFECT_QUALIFICATION_OUTPUT"):
        Path(output).write_text(canonical(qualification) + "\n")
    else:
        assert canonical(qualification) == canonical(json.loads((ROOT / "qualification.v1.json").read_text()))
    base = {"schema": REPORT, "roles": []}
    sidecar = portfolio_extension({**base, "digest": digest_of(base)}, qualification)
    assert sidecar["basePortfolioSha256"] == digest_of(base)
    assert sidecar["qualificationSha256"] == qualification["sha256"]
    assert isinstance(sidecar["role"], dict) and sidecar["role"]["eligibleServing"] is False
