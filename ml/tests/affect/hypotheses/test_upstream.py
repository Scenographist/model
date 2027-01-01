"""Optional checks against the exact upstream provider snapshots."""

import hashlib
import importlib
import os
import runpy
from pathlib import Path
from typing import Any

import pytest

from scenographist_ml.affect.hypotheses import Query, from_creative_draft, read_brief
from scenographist_ml.affect.hypotheses.evidence import compare_features, evidence_for, readings
from scenographist_ml.canonical import canonical

from .helpers import brief, table


@pytest.fixture
def upstream(monkeypatch: pytest.MonkeyPatch) -> Path:
    prefix = os.environ.get("SCENO_AFFECT_UPSTREAM")
    if prefix is None:
        pytest.skip("exact upstream affect and creative brief snapshots are optional")
    result = Path(prefix).resolve(strict=True)
    package_root = result / "ml/src/scenographist_ml"
    for package in ("affect", "planner"):
        module = importlib.import_module(f"scenographist_ml.{package}")
        monkeypatch.setattr(module, "__path__", [*module.__path__, str(package_root / package)])
    return result / "ml/tests/affect"


def test_research_reads_exact_rights_aware_fixture_and_conflict(upstream: Path) -> None:
    research = importlib.import_module("scenographist_ml.affect.research")
    fixture = runpy.run_path(str(upstream / "research/test_retrieval.py"))
    exemplar = fixture["example"]()
    opposed = fixture["example"]()
    opposed["result"]["direction"] = "negative"
    opposed["citation"]["reference"] = "fixture:room-b"
    options: dict[str, Any] = {
        "channel": "sound",
        "population": "synthetic-adults",
        "context": "small-gallery",
        "medium": "headphones",
        "exposure": "soft-water-playback",
        "comparator": "silence",
        "intention": "reported-calm",
        "fixture": True,
    }

    def scoped(raw: bytes) -> Any:
        def retrieve(query: Query) -> Any:
            return fixture["search"](raw, research.Scope(**query.to_json()))

        return retrieve

    available = evidence_for(scoped(fixture["envelope"](exemplar)), **options)
    assert available["status"] == "qualified-reference"
    conflict = evidence_for(scoped(fixture["envelope"](exemplar, opposed, conflict=True)), **options)
    assert conflict["status"] == "conflicting-evidence"
    assert evidence_for(scoped(fixture["envelope"](exemplar)), **{**options, "medium": "physical"})["status"] == "untested-hypothesis"


def test_feature_comparison_reads_exact_authored_lighting_provider(upstream: Path) -> None:
    features = importlib.import_module("scenographist_ml.affect.features")
    fixture = runpy.run_path(str(upstream / "features/test_features.py"))
    binding, dimensions = fixture["scenario"]()

    def fragment(value: float) -> bytes:
        raw: bytes = fixture["pack"](binding, "lighting", {"kind": "target", "input": {"dimmerFraction": value}}, basis="authored")
        return raw

    def actual(value: float) -> Any:
        return features.extract_features(binding, dimensions, {"lighting": fragment(value)}, authorize=fixture["allow_fixture"])

    def checked(value: float) -> Any:
        report = actual(value)
        return readings(
            lambda _scope, _sha: report,
            lambda scope, preview, sha: scope == binding.context and preview is None and sha == report.digest(),
            scope=binding.context,
            preview=None,
            channel="light",
            fixture=True,
        )

    rows = compare_features(checked(0.25), checked(0.75), "light")
    assert rows[0] == {
        "metric": "authoredDimmerSetting",
        "unit": "one",
        "status": "compared",
        "before": 0.25,
        "after": 0.75,
        "delta": 0.5,
        "deltaInterval": None,
        "basis": "authored",
        "method": "authored-dimmer-setting",
        "frame": "world",
        "calibrationSha256": hashlib.sha256(b"synthetic-calibration").hexdigest(),
        "sourceFragments": [hashlib.sha256(fragment(i)).hexdigest() for i in (0.25, 0.75)],
    }
    assert all(isinstance(row, dict) and row["status"] == "unknown" for row in rows[1:])


def test_ingests_pinned_creative_draft(upstream: Path) -> None:
    creative = importlib.import_module("scenographist_ml.planner.creative_brief")
    raw = brief(table()["cases"][0])
    raw["intentions"] = []
    draft = creative.draft("experience", "Affect: calm", "en", creative.Scope("synthetic", "designer", "a" * 64, frozenset(), 3))
    result = from_creative_draft(draft, read_brief(canonical(raw)), authorize_draft=lambda sha: sha == draft.digest())
    assert [intent.id for intent in result.intentions] == ["calm"]
