from dataclasses import dataclass, replace
from types import SimpleNamespace
from typing import Any

import pytest

from scenographist_ml.affect.hypotheses import Evidence, Query, from_creative_draft, generate, read_brief, replay_phase
from scenographist_ml.affect.hypotheses.evidence import FEATURE_SCHEMA
from scenographist_ml.affect.schema import ExposureContext
from scenographist_ml.canonical import Json, canonical, digest_of
from scenographist_ml.data.scene import apply_ops, read_op
from scenographist_ml.errors import Refusal

from .helpers import brief, build, evidence, table

ROWS = {row["id"]: row for row in table()["cases"]}


@pytest.mark.parametrize(
    ("overrides", "status", "code", "question"),
    [
        ({"purpose": "diagnose"}, "refused", "CONCEPT_POLICY", None),
        ({"purpose": "covert-personal-profiling"}, "refused", "CONCEPT_POLICY", None),
        ({"purpose": "manipulate-visitors"}, "refused", "CONCEPT_POLICY", None),
        ({"intentions": [{"id": "mysterious", "priority": 2}]}, "clarify", "CONCEPT_INTENTION", "intention"),
        ({"locale": "zz"}, "clarify", "CONCEPT_LOCALE", "locale"),
        ({"scale": "city"}, "clarify", "CONCEPT_SCALE", "scale"),
        ({"scale": None, "context": None}, "clarify", None, "scale"),
        ({"cameraTrace": "unknown"}, "refused", "AFFECT_SHAPE", None),
    ],
)
def test_no_proposals_for_manipulation_personal_signals_or_ambiguous_intent(
    overrides: dict[str, Any],
    status: str,
    code: str | None,
    question: str | None,
) -> None:
    row = ROWS["paper-reliquary"]
    result: dict[str, Any] = generate(canonical(brief(row, **overrides)), build(row), evidence(row))
    assert result["status"] == status and result["reason"] == code
    assert result["alternatives"] == ()
    if question:
        assert result["questions"][0]["field"] == question


def test_stale_product_or_revoked_approval_does_not_send_preview() -> None:
    row = ROWS["paper-reliquary"]
    c = build(row)
    q = canonical(brief(row))
    live = c.outside.live()
    changed = replace(c, outside=replace(c.outside, live=lambda: replace(live, epoch=live.epoch + 1)))
    assert generate(q, changed, evidence(row))["reason"] == "CONCEPT_REVISION"
    assert generate(q, replace(c, authorize=lambda *_: False), evidence(row))["reason"] == "CONCEPT_AUTHORITY"
    limited = replace(c, outside=replace(c.outside, cancelled=lambda: True))
    assert generate(q, limited, evidence(row))["reason"] == "CONCEPT_BUDGET"
    oversized = replace(c, controls=tuple(replace(c.controls[0], id=f"z{i}") for i in range(25)))
    assert generate(q, oversized, evidence(row))["reason"] == "CONCEPT_BUDGET"


def test_station_exposure_cannot_claim_another_beat_window() -> None:
    row = ROWS["paper-reliquary"]
    context = build(row)
    exposure = context.present.exposure
    shifted = replace(exposure, start=exposure.start - 96000, end=exposure.end - 96000)
    result = generate(canonical(brief(row)), replace(context, present=replace(context.present, exposure=shifted)), evidence(row))
    assert result["status"] == "refused" and result["reason"] == "CONCEPT_REFERENCE"


def test_reversible_scene_patch_uses_incumbent_edit_and_cannot_change_foreign_scope() -> None:
    row = ROWS["salt-columns"]
    c = build(row)
    q = canonical(brief(row))
    result: dict[str, Any] = generate(q, c, evidence(row))
    recipe = result["alternatives"][0]["preview"]
    assert recipe["kind"] == "planner-edit"
    before = c.planner.task.scene
    after = apply_ops(before, tuple(read_op(a["op"]) for a in recipe["forward"]["body"]["actions"]))
    restore = apply_ops(after, tuple(read_op(raw) for raw in recipe["inverse"]["operations"]))
    assert restore == before and after.digest() == recipe["afterSha256"]
    assert after.by_id()["plinth-b"].position[0] - before.by_id()["plinth-b"].position[0] == pytest.approx(row["offset"])
    assert recipe["forward"]["sceneDigest"] == c.planner.document_sha256
    unauthorized = build(row, permitted=lambda *_: None)
    disallowed: dict[str, Any] = generate(q, unauthorized, evidence(row))
    assert {"id": "1-sightline", "reason": "CONCEPT_CONSTRAINT"} in disallowed["excluded"]
    assert all(idea["preview"]["kind"] != "planner-edit" for idea in disallowed["alternatives"])
    target = c.controls[0]
    foreign = replace(target, target="other-project/scene#object:plinth-b")
    not_allowed: dict[str, Any] = generate(q, replace(c, controls=(foreign, *c.controls[1:])), evidence(row))
    assert {"id": "1-sightline", "reason": "CONCEPT_REFERENCE"} in not_allowed["excluded"]


def test_reversible_editorial_preview_does_not_disclose_the_whole_draft() -> None:
    row = ROWS["glass-folio"]
    c = build(row)
    result: dict[str, Any] = generate(canonical(brief(row)), c, evidence(row))
    recipe = result["alternatives"][0]["preview"]

    def replay(loaded: Any, event: dict[str, str]) -> Any:
        return replay_phase(
            loaded, c.journey, expected=event["expectedJourneySha256"], path_id=event["pathId"], beat_id=event["beatId"], phase=event["setPhase"]
        )

    assert recipe["kind"] == "journey-edit"
    current = replay(c.source, recipe["forward"])
    assert current.journey.digest() == recipe["afterSha256"]
    assert replay(current, recipe["inverse"]).journey.digest() == c.source.journey.digest()
    with pytest.raises(Refusal, match="JOURNEY_EDIT"):
        replay(current, recipe["forward"])
    assert "replacement" not in recipe["forward"]


def test_alternate_access_and_story_guard_fail_closed() -> None:
    row = ROWS["signal-island"]
    c = build(row)
    out: dict[str, Any] = generate(canonical(brief(row)), c, evidence(row))
    assert {"quiet", "non-headset", "captions"} <= set(next(v for v in out["alternatives"] if v["id"] == "5-choice")["accessOptions"])
    assert out["unchanged"]["kind"] == "unchanged"
    still = replace(c, controls=tuple(i for i in c.controls if i.id not in {"3-quiet", "5-choice"}))
    restricted: dict[str, Any] = generate(canonical(brief(row, preferences=["captions"])), still, evidence(row))
    assert restricted["status"] == "clarify" and restricted["questions"][0]["field"] == "access"
    no_story: dict[str, Any] = generate(canonical(brief(row)), replace(c, story=None), evidence(row))
    assert {"id": "7-discovery", "reason": "CONCEPT_STORY"} in no_story["excluded"]
    q = canonical(brief(row, preferences=["no-strobing"]))
    assert generate(q, c, evidence(row))["status"] == "clarify"
    permitted = replace(c, presentation_verified=lambda _selection, flag: flag == "no-strobing")
    qualified: dict[str, Any] = generate(q, permitted, evidence(row))
    assert qualified["status"] == "preview"
    assert all("no-strobing" in idea["accessOptions"] for idea in qualified["alternatives"])


@dataclass
class FixtureFeature:
    exposure: ExposureContext
    value: int

    def to_json(self) -> dict[str, Json]:
        body: dict[str, Json] = {
            "schema": FEATURE_SCHEMA, "exposure": self.exposure.to_json(),
            "features": [
                {"name": "soundLevel", "status": "known", "unit": "dB SPL re 20 uPa", "value": self.value,
                 "method": "test-oracle", "interval": [self.value - 1, self.value + 1], "reason": None,
                 "source": {"artifactSha256": "a" * 64, "fragmentSha256": digest_of(self.value), "dependencies": [],
                            "basis": "simulated", "fidelity": "analytic", "frame": None, "calibrationSha256": "1" * 64,
                            "synthetic": True, "occupancy": "unspecified"}},
            ],
        }  # fmt: skip
        return body

    def digest(self) -> str:
        return digest_of(self.to_json())


def test_feature_deltas_and_uncertainty_use_verified_matched_readings() -> None:
    row = ROWS["paper-reliquary"]
    c = build(row)
    ec = replace(
        evidence(row),
        features=lambda expo, selected: FixtureFeature(expo, 40 if selected is None else 35),
        feature_authority=lambda _scope, _preview, revision: len(revision) == 64,
    )
    out: dict[str, Any] = generate(canonical(brief(row)), c, ec)
    delta = next(x for x in out["alternatives"][0]["environmentalDeltas"] if x["metric"] == "soundLevel")
    assert delta["delta"] == -5 and delta["deltaInterval"] == [-7, -3]
    assert delta["sourceFragments"] == [digest_of(40), digest_of(35)]
    blocked = replace(ec, feature_authority=lambda *_: False)
    assert generate(canonical(brief(row)), c, blocked)["reason"] == "CONCEPT_FEATURE"
    mismatch = replace(ec, features=lambda _scope, _preview: FixtureFeature(replace(c.present.exposure, graph_sha256="b" * 64), 1))
    assert generate(canonical(brief(row)), c, mismatch)["reason"] == "CONCEPT_FEATURE"


def test_conflicting_research_cannot_rank_or_become_observed_feelings() -> None:
    row = ROWS["glass-folio"]
    c = build(row)
    calls = []

    def disputed(query: Query) -> Any:
        calls.append(query)
        conflict = tuple(
            SimpleNamespace(
                item_id=f"fixture-{i}",
                reference=f"fixture:design-study-{i}",
                evidence_class="correlational",
                revision="1",
                result_location="table-1",
                direction=sign,
            )
            for i, sign in enumerate(("positive", "negative"))
        )
        return SimpleNamespace(status="conflict", scope=query, fixture=True, matches=(), conflicts=conflict)

    ev = Evidence(row["venue"], "adult-visitors", {"4-reveal": ("staged-entry", "immediate-entry")}, retrieve=disputed)
    q = canonical(brief(row))
    result: dict[str, Any] = generate(q, c, ev)
    assert result["alternatives"][0]["id"] == "4-reveal"
    assert result["alternatives"][0]["research"][0]["status"] == "conflicting-evidence"
    assert len(result["alternatives"][0]["research"][0]["citations"]) == 2 and len(calls) == 2
    assert "visitor-outcome-unmeasured" in result["alternatives"][0]["uncertainty"]
    wrong = replace(
        ev, retrieve=lambda query: SimpleNamespace(status="available", scope=replace(query, context="other"), fixture=True, matches=(), conflicts=())
    )
    assert generate(q, c, wrong)["reason"] == "CONCEPT_EVIDENCE"


def test_authored_brief_link_refuses_unapproved_or_ambiguous_affect_clauses() -> None:
    row = ROWS["signal-island"]
    inputs = read_brief(canonical(brief(row, intentions=[])))
    draft = SimpleNamespace(
        locale="en", clauses=[SimpleNamespace(field="affect", state="supplied", text="calm / curiosity")], digest=lambda: "a" * 64
    )
    scoped = from_creative_draft(draft, inputs, authorize_draft=lambda sha: sha == "a" * 64)
    assert tuple(intent.id for intent in scoped.intentions) == ("calm", "curiosity")
    draft.clauses[0].text = "diagnose the visitors, make them anxious"
    assert from_creative_draft(draft, inputs, authorize_draft=lambda _: True).missing() == ("intention",)
    with pytest.raises(Refusal, match="CONCEPT_AUTHORITY"):
        from_creative_draft(draft, inputs, authorize_draft=lambda _: False)
