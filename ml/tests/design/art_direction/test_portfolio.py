from collections.abc import Mapping
from dataclasses import replace
from typing import cast

import pytest

from scenographist_ml.canonical import Json, digest_of, parse_json
from scenographist_ml.design.art_direction import Channel, Observation, ReferenceChoice
from scenographist_ml.design.art_direction.portfolio import Deliverable, Portfolio, assemble, review_deliverables
from scenographist_ml.errors import Refusal
from scenographist_ml.retrieval.design_assets import AssetVersion, Request, Scope

from .test_direction import ASSET, CATALOGUE, EAST, FIXTURE, PROJECT, SCENE, SCOPE, SOURCE, STUDIO, WEST, allows

COMPANION: dict[str, Json] = SCENE | {"id": "tideline-study", "title": "Tide and Clay companion study", "revision": 0}
WEST_ALT = replace(WEST, id="west-alt", camera="camera-west-alt")
EAST_SOUND = replace(EAST, id="east-audio", camera=None, medium="sound")
STUDY = replace(WEST, medium="video")
DELIVERABLES = (
    Deliverable(SCENE, WEST),
    Deliverable(SCENE, WEST_ALT),
    Deliverable(SCENE, EAST),
    Deliverable(SCENE, EAST_SOUND),
    Deliverable(COMPANION, STUDY),
)


def example() -> Portfolio:
    return assemble(STUDIO, DELIVERABLES, CATALOGUE, SCOPE, decide=allows)


def test_portfolio_fixture_is_editable_and_separates_scene_revisions() -> None:
    bundle = example()
    assert digest_of(bundle.to_json()) == digest_of(parse_json(FIXTURE.with_name("two-room.portfolio.v1.json").read_bytes()))
    assert not any(plan.questions for _, plan in bundle.entries)
    requests = [cast("Mapping[str, Json]", plan.request) for _, plan in bundle.entries if plan.request is not None]
    assert [request["sceneId"] for request in requests] == ["tideline", "tideline", "tideline", "tideline-study"]
    assert [request["baseRevision"] for request in requests] == [4, 4, 4, 0]
    assert [plan.view.medium for _, plan in bundle.entries] == ["still", "still", "video", "sound", "video"]
    assert all(plan.style_digest == STUDIO.digest for _, plan in bundle.entries)


def test_render_metadata_must_match_its_scene_and_view() -> None:
    bundle = example()
    scene, plan = bundle.entries[0]
    registration = "5" * 64
    key, second_key = (scene, plan.view.id), ("tideline-study", STUDY.id)
    palette: tuple[Channel, str, str] = ("palette", "brand", PROJECT)
    measured = {(s.channel, s.role, s.subject or s.target): s.value for s in plan.settings}
    observed = Observation(plan.digest, registration, WEST.subjects, measured)
    same = review_deliverables(bundle, {key: observed}, {key: registration})
    assert same[key] == ()
    assert same[second_key] == ("missing registered observation",)
    edited = replace(observed, values={**measured, palette: "srgb:#000000"}, subjects=WEST.subjects - {"wall-west"})
    reviewed = review_deliverables(bundle, {key: edited, second_key: edited}, {key: registration, second_key: registration})
    assert {"inconsistent palette/brand", "subject identities differ"} <= set(reviewed[key])
    assert reviewed[second_key] == ("unregistered or stale observation",)


def test_portfolio_rechecks_earlier_references_before_handoff() -> None:
    second_asset = replace(ASSET, asset_id="east-control")
    second_source = replace(SOURCE, asset_id="east-parent")
    second = replace(CATALOGUE[0], asset=second_asset, sources=(second_source,))
    alternate_settings = tuple(
        replace(setting, reference=ReferenceChoice(second_asset, Request("material"), "material-substitution"))
        if setting.channel == "material" and setting.target == "clay-east" else setting
        for setting in STUDIO.settings
    )  # fmt: skip
    direction = replace(STUDIO, settings=alternate_settings)
    retired = False

    def current(scope: Scope, asset: AssetVersion) -> bool:
        nonlocal retired
        if asset == second_asset:
            retired = True
        return scope == SCOPE and asset in (ASSET, SOURCE, second_asset, second_source) and (asset != SOURCE or not retired)

    bundle = assemble(direction, (Deliverable(SCENE, WEST), Deliverable(SCENE, EAST)), (*CATALOGUE, second), SCOPE, decide=current)
    west, east = [plan for _, plan in bundle.entries]
    assert west.request is None and west.questions == ("reference authority changed; prepare the view again",)
    assert ASSET.asset_id not in str(west.to_json()) and SOURCE.asset_id not in str(west.to_json())
    assert east.request is not None and not east.questions


@pytest.mark.parametrize(
    ("second", "reason"),
    [
        (Deliverable(SCENE, WEST), "repeats a scene and view"),
        (Deliverable(SCENE | {"revision": 5}, EAST), "mixed revisions"),
        (Deliverable(SCENE, replace(EAST, camera=None)), "named camera"),
    ],
)
def test_invalid_deliverable_bindings_refuse(second: Deliverable, reason: str) -> None:
    with pytest.raises(Refusal, match=reason):
        assemble(STUDIO, (Deliverable(SCENE, WEST), second), CATALOGUE, SCOPE, decide=allows)
