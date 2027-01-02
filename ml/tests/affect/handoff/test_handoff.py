import copy
import math
from dataclasses import replace
from fractions import Fraction
from typing import Any

import pytest

from scenographist_ml.affect.handoff import Authority, Sources, assemble, compare, inspect, linked_element, linked_focus
from scenographist_ml.canonical import canonical, digest_of, parse_json
from scenographist_ml.dimensions.timeline.clock import TICKS
from scenographist_ml.errors import Refusal

from .fixture import BRIEF, STUDIO, build, item_at, live, ref, request
from .pilot import FixtureRatings, GeometryFeatures, concepts, hypothesis_fixture, replay, rich


def test_cabinet_replays_product_take_projection_preview_and_undo() -> None:
    result: dict[str, Any] = replay()
    assert result == replay()
    assert result["sha256"] == digest_of({k: v for k, v in result.items() if k != "sha256"})
    assert result["edit"]["beforePlannerSha256"] == result["edit"]["undoPlannerSha256"]
    assert item_at(4)["graph"]["sceneDigest"] == result["edit"]["reopenedTakeSha256"] != item_at(3)["graph"]["sceneDigest"]
    graph = item_at(3)["graph"]
    assert [n["label"] for n in graph["entities"] if n["kind"] == "zone"] == BRIEF["oracle"]["roomNames"]
    a, b = [item_at(now)["scene"]["objects"][3]["position"]["x"] for now in (3, 4)]
    assert [a, b] == BRIEF["oracle"]["prismCentreXMetres"]
    assert (b - a) * 1000 / BRIEF["oracle"]["planScale"] == BRIEF["oracle"]["sheetDisplacementMm"]
    rows = result["accessibleInspector"]["rows"]
    focus = next(row for row in rows if row["phase"] == "reveal")
    assert focus["views"]["route"]["station"]["axes"] == {"s": str(BRIEF["oracle"]["revealStationsM"][1])}
    assert [int(focus["views"]["plan"]["axes"][key]) for key in ("x", "z")] == BRIEF["oracle"]["revealPlanM"][1]
    assert focus["views"]["world"]["axes"] == {"x": "2", "y": "0", "z": "3"}
    assert focus["views"]["timeline"]["start"] == BRIEF["oracle"]["normalizedRevealTick"]
    assert focus["caption"]["text"] == BRIEF["reveals"]["text"]
    assert result["comparison"]["ratings"] == "separate-take-or-scenario"
    detail = next(row for row in result["comparison"]["beats"] if row["essentialId"] == "reveal")
    assert detail["measurements"][0]["change"] == pytest.approx(math.sqrt(13.25) - math.sqrt(10))


def test_review_and_linked_dimensions_keep_evidence_types_separate() -> None:
    scene = rich(3)
    auth = Authority(lambda *_: live(scene), lambda *_: True)
    packet = assemble(request(scene), viewer=STUDIO, scene=scene, authority=auth)
    view: dict[str, Any] = packet.read()
    located = next(row for row in view["beats"] if row["active"])
    assert located["location"]["revision"]["takeSha256"] == scene.journey.journey.revision.take_digest
    assert [(cue["channel"], cue["window"]["start"]) for cue in located["cues"]] == [("light", 6 * TICKS), ("audio", 6 * TICKS)]
    assert located["authored"][0]["basis"] == "authored"
    evidence = located["evidence"]
    assert evidence["measurements"][0]["basis"] == "simulated"
    assert evidence["measurements"][1]["status"] == "unknown"
    assert evidence["hypotheses"][0]["visitorOutcome"] == "unmeasured"
    assert [x["reversible"] for x in evidence["concepts"]] == [True, True, True]
    assert evidence["ratings"][0]["cohortSize"] == 12
    assert evidence["ratings"][0]["interval"]["confidence"] == "19/20"
    assert view["prediction"] == {"status": "disabled", "reason": "independent-qualification-required"}
    assert "fictional-brief" not in repr(view) and "synthetic-editor" not in repr(view)
    scope = linked_element(packet, view="plan", element_ref=ref("object", "plinth-b"), review_sha256=packet.sha256, generation=4)
    assert scope["locationSha256"] == located["locationSha256"]
    assert (
        linked_focus(packet, view="timeline", beat_id="reveal", review_sha256=packet.sha256, generation=4)["locationSha256"]
        == scope["locationSha256"]
    )
    with pytest.raises(Refusal, match="HANDOFF_FOCUS"):
        linked_element(packet, view="timeline", element_ref=ref("cue", "air-on"), review_sha256="b" * 64, generation=4)


@pytest.mark.parametrize("old", ["takeId", "graphSha256", "policySha256", "dimensionsSha256", "generation"])
def test_stale_selection_never_reads_providers(old: str) -> None:
    def fail(_x: object) -> None:
        pytest.fail("stale input reached a provider")

    scene = build(3, Sources(features=fail))
    view: dict[str, Any] = parse_json(request(scene))
    if old == "generation":
        view[old] = 3
    else:
        view["revision"][old] = "d" * 64
    with pytest.raises(Refusal, match="HANDOFF_STALE"):
        assemble(canonical(view), viewer=STUDIO, scene=scene, authority=Authority(lambda *_: live(scene), lambda *_: True))


@pytest.mark.parametrize("visibility", ["public", "shared-link", "different-workspace", "no-membership"])
def test_external_workspaces_cannot_read_private_cohorts(visibility: str) -> None:
    scene = build(3, Sources(ratings=lambda _: pytest.fail("public reference reached the ratings")))
    choice_ = (
        None
        if visibility == "no-membership"
        else (live(scene, workspace="other-workspace") if visibility == "different-workspace" else live(scene, visibility=visibility))
    )
    auth = Authority(lambda *_: choice_, lambda *_: True)
    with pytest.raises(Refusal, match="HANDOFF_RIGHTS"):
        assemble(request(scene), viewer=STUDIO, scene=scene, authority=auth)


@pytest.mark.parametrize("state", ["eligible", "opted-out", "withdrawn", "expired", "off"])
def test_voluntary_panel_provides_no_report_without_current_opt_in(state: str) -> None:
    scene = build(3, Sources(ratings=lambda _: pytest.fail("visitors did not opt in")))
    packet: dict[str, Any] = assemble(
        request(scene), viewer=STUDIO, scene=scene, authority=Authority(lambda *_: live(scene, panel=state), lambda *_: True)
    ).read()
    assert packet["panel"]["state"] == state
    evidence = packet["beats"][2]["evidence"]
    assert evidence["ratings"] == [] and evidence["ratingStatus"] == state
    assert packet["panel"]["actions"] == (["opt-in", "skip"] if state == "eligible" else [])


def test_open_packet_is_invalid_after_withdrawal_or_feature_revocation() -> None:
    scene = rich(3)
    selected = live(scene)
    blocked: set[str] = set()
    auth = Authority(lambda *_: selected, lambda _, __, kind, ___: kind not in blocked)
    packet = assemble(request(scene), viewer=STUDIO, scene=scene, authority=auth)
    assert packet.read()
    blocked.add("features")
    with pytest.raises(Refusal, match="HANDOFF_RIGHTS"):
        packet.read()
    blocked.clear()
    selected = replace(selected, epoch=8, panel="withdrawn", panel_sha=digest_of("fixture withdrawn"))
    with pytest.raises(Refusal, match="HANDOFF_STALE"):
        packet.read()
    fresh: dict[str, Any] = assemble(request(scene), viewer=STUDIO, scene=scene, authority=auth).read()
    assert fresh["beats"][2]["evidence"]["ratings"] == []


def test_missing_suppressed_and_mode_distinction() -> None:
    before = build(3)
    missing: dict[str, Any] = assemble(
        request(before), viewer=STUDIO, scene=before, authority=Authority(lambda *_: live(before), lambda *_: True)
    ).read()
    evidence = missing["beats"][2]["evidence"]
    assert evidence["ratingStatus"] == evidence["measurementStatus"] == "unavailable"
    scene = replace(before, sources=Sources(ratings=lambda scope: FixtureRatings(scope, suppressed=True)))
    a = assemble(request(scene), viewer=STUDIO, scene=scene, authority=Authority(lambda *_: live(scene), lambda *_: True))
    b = assemble(request(scene), viewer=STUDIO, scene=scene, authority=Authority(lambda *_: live(scene, immersive=False), lambda *_: True))
    data: dict[str, Any] = a.read()
    assert data["beats"][2]["evidence"]["ratings"] == [{"construct": "valence", "status": "suppressed"}]
    result: dict[str, Any] = compare(a, b)
    assert result["ratings"] == "separate-cohorts" and all(not row["measurements"] for row in result["beats"])


def test_explicit_non_immersive_fallback_requires_the_caption_grant() -> None:
    scene = build(3)
    auth = Authority(lambda *_: live(scene, immersive=False), lambda *_: True)
    packet: dict[str, Any] = assemble(request(scene, access=["quiet", "captions"]), viewer=STUDIO, scene=scene, authority=auth).read()
    assert packet["selection"]["fallback"] == "immersive-unavailable"
    assert packet["selection"]["scenario"]["modality"] == "desktop"
    assert [c["channel"] for c in packet["beats"][2]["cues"]] == ["light"]
    with pytest.raises(Refusal, match="HANDOFF_ACCESS"):
        assemble(request(scene, fallback=None), viewer=STUDIO, scene=scene, authority=auth)
    refuser = Authority(lambda *_: live(scene, immersive=False), lambda _v, _l, kind, _sha: kind != "caption")
    with pytest.raises(Refusal, match="HANDOFF_ACCESS"):
        assemble(request(scene, access=["captions"]), viewer=STUDIO, scene=scene, authority=refuser)


@pytest.mark.parametrize("component", ["features", "research", "concepts"])
def test_foreign_source_receipts_fail_even_when_host_permits_component(component: str) -> None:
    scene = build(3)
    other = scene.exposures[1].exposure
    options = {
        "features": Sources(features=lambda _: GeometryFeatures(other, 3)),
        "research": Sources(hypotheses=lambda _: (hypothesis_fixture(other),)),
        "concepts": Sources(concepts=lambda _: concepts(build(4))),
    }
    with pytest.raises(Refusal, match="HANDOFF_EXPOSURE"):
        assemble(
            request(scene),
            viewer=STUDIO,
            scene=replace(scene, sources=options[component]),
            authority=Authority(lambda *_: live(scene), lambda *_: True),
        )


def test_changed_bound_evidence_cannot_be_read_back() -> None:
    source = rich(3)
    original = source.sources.features
    change = False

    def features(exposure: Any) -> Any:
        return GeometryFeatures(exposure, 4) if change else original(exposure)

    scene = replace(source, sources=replace(source.sources, features=features))
    packet = assemble(request(scene), viewer=STUDIO, scene=scene, authority=Authority(lambda *_: live(scene), lambda *_: True))
    assert inspect(packet)
    change = True
    with pytest.raises(Refusal, match="HANDOFF_STALE"):
        inspect(packet)


def test_limits_bad_variant_and_replayed_exposure_intervals() -> None:
    scene = build(3)
    auth = Authority(lambda *_: live(scene), lambda *_: True)
    oversized = request(scene, unused="x" * (17 * 1024))
    with pytest.raises(Refusal):
        assemble(oversized, viewer=STUDIO, scene=scene, authority=auth)
    with pytest.raises(Refusal, match="HANDOFF_CLOCK"):
        assemble(request(scene, tick=12 * TICKS), viewer=STUDIO, scene=scene, authority=auth)
    first, other = scene.exposures
    earlier = replace(first.exposure, start=Fraction(TICKS), end=Fraction(2 * TICKS))
    with pytest.raises(Refusal, match="HANDOFF_EXPOSURE"):
        assemble(request(scene), viewer=STUDIO, scene=replace(scene, exposures=(replace(first, exposure=earlier), other)), authority=auth)


def test_invalid_or_private_small_rating_bins_refuse() -> None:
    scene = build(3)

    class BadRatings(FixtureRatings):
        def json(self) -> dict[str, Any]:
            raw: dict[str, Any] = copy.deepcopy(super().json())
            raw["cells"][0]["distribution"][0]["participants"] = 1
            body = {k: v for k, v in raw.items() if k != "sha256"}
            return {**body, "sha256": digest_of(body)}

    with pytest.raises(Refusal, match="HANDOFF_RATINGS"):
        assemble(
            request(scene),
            viewer=STUDIO,
            scene=replace(scene, sources=Sources(ratings=BadRatings)),
            authority=Authority(lambda *_: live(scene), lambda *_: True),
        )


def test_stale_preview_and_unqualified_prediction_cannot_be_released() -> None:
    scene = rich(3)
    blocked: set[str] = set()
    auth = Authority(lambda *_: live(scene), lambda _v, _l, kind, _sha: kind not in blocked)
    packet = assemble(request(scene), viewer=STUDIO, scene=scene, authority=auth)
    assert packet.read()["prediction"] == {"status": "disabled", "reason": "independent-qualification-required"}
    blocked.add("concepts")
    with pytest.raises(Refusal, match="HANDOFF_RIGHTS"):
        packet.read()
    with pytest.raises(Refusal, match="AFFECT_SHAPE"):
        assemble(request(scene, prediction={"qualificationSha256": "a" * 64}), viewer=STUDIO, scene=scene, authority=auth)
    fresh: dict[str, Any] = assemble(request(scene), viewer=STUDIO, scene=scene, authority=auth).read()
    assert fresh["beats"][2]["evidence"]["concepts"] == []
