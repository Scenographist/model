"""Contract checks when the separately owned #554 and #446 modules are present."""

from importlib import import_module
from importlib.util import find_spec

import pytest

from scenographist_ml.affect.journey import CueScope, Revision, bind_journey, compare_paths, cue_review
from scenographist_ml.affect.journey.contract import Scenario
from scenographist_ml.affect.journey.inspect import DimensionalComparison
from scenographist_ml.canonical import canonical, digest_of, sha256_hex
from scenographist_ml.dimensions.projection.route import Branch
from scenographist_ml.dimensions.timeline.clock import TICKS
from scenographist_ml.evaluation import cue_proposals
from scenographist_ml.planner.baseline import Revision as SceneRevision
from tests.affect.journey.test_journey import cue_input, fixture


def test_consumes_incremental_554_report_and_full_report_identically() -> None:
    name = "scenographist_ml.evaluation.cue_incremental"
    if find_spec(name) is None:
        pytest.skip("the #554 implementation is reviewed on its own branch")
    upstream = import_module(name)
    incremental = upstream.Incremental()
    for version in (3, 4):
        ctx, data, _ = fixture(version)
        journey = bind_journey(canonical(data), ctx)
        scene, request = cue_input(version)
        revision = journey.journey.revision
        normalized = digest_of(scene)
        trusted = upstream.Scope(revision.project, revision.scene, version, normalized, sha256_hex("synthetic replay grant"), revision.policy)
        candidate = incremental.evaluate(scene, request, None, None, scope=trusted, current=lambda saved=trusted: saved)
        direct = cue_proposals.check(scene, request, None)
        assert candidate.report == direct
        bound = CueScope(revision, journey.journey.digest(), normalized, TICKS, candidate.report["sha256"])
        assert cue_review(journey, canonical(candidate.report), bound, authorize=bound.__eq__) == cue_review(
            journey,
            canonical(direct),
            bound,
            authorize=bound.__eq__,
        )


def test_dimensions_scenario_comparison_stays_contextual() -> None:
    name = "scenographist_ml.dimensions.scenarios"
    if find_spec(name) is None:
        pytest.skip("the #446 evaluator is in the dimensional workstream stack")
    dimensions = import_module(name)
    ctx, data, _ = fixture()
    journey = bind_journey(canonical(data), ctx)
    r = journey.journey.revision
    revision = SceneRevision(r.scene, r.number, r.take_digest)
    tick = 6 * TICKS
    scope = dimensions.Access(r.project, "authoring", r.take, revision, r.policy, 1_000, dimensions.INPUTS, frozenset())
    gate = dimensions.Gate(scope, lambda: scope, lambda: 10)
    source = dimensions.Authored(
        revision=revision,
        project=r.project,
        take=r.take,
        route=Branch("main", "axis-main", "scene-floor", ((-7.0, -2.0), (8.0, -2.0)), r.take_digest),
        plan=None,
        partition_mm=500,
        pace_mm_s=1_000,
        eye_height_mm=1_600,
        arrival_tick=0,
        grade="neutral",
        cue=dimensions.Cue(tick, True, "audio", "captions", ("audio", "captions")),
    )

    def compare(revision: Revision, left: Scenario, right: Scenario, at: int) -> DimensionalComparison:
        assert revision == r
        result: DimensionalComparison = dimensions.compare(
            source,
            ctx.dimensions.variants[left.variant],
            dimensions.VariantChoice(left.value),
            dimensions.VariantChoice(right.value),
            at,
            gate=gate,
        )
        return result

    report = compare_paths(journey, ("main", "main"), ("quiet", "quiet"), score_tick=tick, compare_dimensions=compare)
    assert report["dimensionalComparison"] == {
        "axis": "visitor-mode",
        "scoreTick": tick,
        "changedDimensions": ["cue-channel"],
    }
    assert report["basis"] == "authored"
