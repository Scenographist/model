"""Checks against the programme providers on the same Model checkout."""

import hashlib
from collections.abc import Callable
from typing import Any

from scenographist_ml.affect import features, research
from scenographist_ml.affect.hypotheses import Query, from_creative_draft, read_brief
from scenographist_ml.affect.hypotheses.evidence import compare_features, evidence_for, readings
from scenographist_ml.canonical import canonical
from scenographist_ml.planner import creative_brief

from ..features import test_features as feature_fixture
from ..research import test_retrieval as research_fixture
from .helpers import brief, table


def test_research_reads_exact_rights_aware_fixture_and_conflict() -> None:
    exemplar = research_fixture.example()
    opposed = research_fixture.example()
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

    def scoped(raw: bytes) -> Callable[[Query], research.ResearchResult]:
        def retrieve(query: Query) -> research.ResearchResult:
            scope = research.Scope(query.domain, query.population, query.context, query.medium, query.exposure, query.comparator, query.construct)
            return research_fixture.search(raw, scope)

        return retrieve

    available = evidence_for(scoped(research_fixture.envelope(exemplar)), **options)
    assert available["status"] == "qualified-reference"
    conflict = evidence_for(scoped(research_fixture.envelope(exemplar, opposed, conflict=True)), **options)
    assert conflict["status"] == "conflicting-evidence"
    assert evidence_for(scoped(research_fixture.envelope(exemplar)), **{**options, "medium": "physical"})["status"] == "untested-hypothesis"


def test_feature_comparison_reads_exact_authored_lighting_provider() -> None:
    binding, dimensions = feature_fixture.scenario()

    def fragment(value: float) -> bytes:
        raw: bytes = feature_fixture.pack(binding, "lighting", {"kind": "target", "input": {"dimmerFraction": value}}, basis="authored")
        return raw

    def actual(value: float) -> features.FeatureReport:
        return features.extract_features(binding, dimensions, {"lighting": fragment(value)}, authorize=feature_fixture.allow_fixture)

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


def test_ingests_pinned_creative_draft() -> None:
    raw = brief(table()["cases"][0])
    raw["intentions"] = []
    draft = creative_brief.draft("experience", "Affect: calm", "en", creative_brief.Scope("synthetic", "designer", "a" * 64, frozenset(), 3))
    result = from_creative_draft(draft, read_brief(canonical(raw)), authorize_draft=lambda sha: sha == draft.digest())
    assert [intent.id for intent in result.intentions] == ["calm"]
