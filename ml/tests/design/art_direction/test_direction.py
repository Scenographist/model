from dataclasses import replace
from pathlib import Path
from typing import cast

import pytest

from scenographist_ml.canonical import Json, digest_of, parse_json
from scenographist_ml.design.art_direction import (
    Channel,
    Direction,
    Observation,
    ReferenceChoice,
    Setting,
    View,
    compare_view,
    compile_view,
)
from scenographist_ml.errors import Refusal
from scenographist_ml.retrieval.design_assets import AssetVersion, Reference, Request, Scope

FIXTURE = Path(__file__).resolve().parents[4] / "contracts/experience/design/art_direction/two-room.scene.v1.json"
SCENE = cast("dict[str, Json]", parse_json(FIXTURE.read_bytes()))
PROJECT = "tide-studio"
SCOPE = Scope(PROJECT, "author", "derive", "exhibition-preview", "curators", "dock", "gb")
ASSET = AssetVersion(PROJECT, "clay-swatch", "3", "a" * 64)
SOURCE = AssetVersion(PROJECT, "clay-source", "7", "b" * 64)
CATALOGUE = (
    Reference(
        ASSET, (SOURCE,), "material", "Clay swatch", attribution=("Original synthetic swatch",), derivative_uses=frozenset({"material-substitution"})
    ),
)
CHOICE = ReferenceChoice(ASSET, Request("material"), "material-substitution")
WEST = View("west-aperture", "west", "day", "still", frozenset({"clay-west", "wall-west", "mark-west"}), "camera-west")
EAST = View("east-aperture", "east", "night", "video", frozenset({"clay-east", "wall-east", "mark-east", "lamp-east"}), "camera-east")
STUDIO = Direction(
    PROJECT,
    "tidal",
    2,
    (
        Setting("palette", "brand", "project", PROJECT, "srgb:#002233", "Studio draft"),
        Setting("palette", "brand", "shot", EAST.id, "srgb:#ffffff", "Shot draft"),
        Setting("palette", "brand", "lock", PROJECT, "srgb:#18564f", "Brand approval"),
        Setting("scene-paint", "wall", "lock", "wall-west", "chalk", "Existing white wall"),
        Setting("scene-paint", "wall", "lock", "wall-east", "chalk", "Existing white wall"),
        Setting("material", "display", "object", "clay-west", "umber", "Approved palette", reference=CHOICE, fallback="stone"),
        Setting("material", "display", "object", "clay-east", "umber", "Approved palette"),
        Setting("fixture-light", "accent", "object", "lamp-east", "srgb:#ffd1a2", "Warm focus", variant="night"),
        Setting("grade", "balance", "project", PROJECT, "warm mids, neutral highlights", "Authored grade"),
        Setting("grade", "balance", "space", "east", "keep deep teal neutral", "East grade"),
        Setting("grade", "balance", "shot", EAST.id, "retain white wall as neutral reference", "East film grade"),
        Setting("shape", "motif", "project", PROJECT, "round apertures", "Authored shapes"),
        Setting("finish", "display", "project", PROJECT, "unglazed matte", "Authored finish"),
        Setting("roughness", "display", "project", PROJECT, 600, "Authored target in thousandths"),
        Setting("texture-scale", "grain", "project", PROJECT, 40, "Authored scale in mm"),
        Setting("texture", "grain", "project", PROJECT, "fine unglazed striations", "Authored texture"),
        Setting("typography", "label", "project", PROJECT, "humanist sans, flush left", "Authored typography direction"),
        Setting("composition", "subject", "project", PROJECT, "centre clay beneath the aperture", "Authored composition"),
        Setting("video", "motion", "project", PROJECT, "slow lateral movement", "Authored video direction"),
        Setting("sound", "ambience", "project", PROJECT, "sparse brushed-clay ambience", "Authored sound direction"),
    ),
    ("Preserve signage and marks", "Keep cue durations and physical dimensions"),
)


def allows(scope: Scope, asset: AssetVersion) -> bool:
    return scope == SCOPE and asset in (ASSET, SOURCE)


@pytest.mark.parametrize(
    "view",
    [
        WEST,
        replace(WEST, id="west-alt", camera="camera-west-alt"),
        EAST,
        replace(EAST, id="east-day", variant="day", medium="scene"),
        replace(EAST, id="east-audio", camera=None, medium="sound"),
    ],
)
def test_one_style_across_room_view_time_and_media(view: View) -> None:
    plan = compile_view(STUDIO, SCENE, view, CATALOGUE, SCOPE, decide=allows)
    assert plan.scene_digest == digest_of(SCENE)
    assert plan.style_digest == STUDIO.digest
    assert not plan.questions
    colors = {s.role: s.value for s in plan.settings if s.channel in {"palette", "scene-paint", "fixture-light"}}
    assert colors["brand"] == "srgb:#18564f"
    assert colors["wall"] == "chalk"
    assert colors.get("accent") == ("srgb:#ffd1a2" if view.variant == "night" else None)
    if view == EAST:
        assert {s.value for s in plan.settings if s.channel == "grade"} == {"retain white wall as neutral reference"}
    measured = {(s.channel, s.role, s.subject or s.target): s.value for s in plan.settings}
    observed = Observation(plan.digest, "1" * 64, view.subjects, measured)
    assert compare_view(plan, observed, "1" * 64) == ()
    assert "subject identities differ" in compare_view(plan, replace(observed, subjects=frozenset({"wall-west", "replacement"})), "1" * 64)
    assert compare_view(plan, replace(observed, plan_digest="0" * 64), "1" * 64) == ("unregistered or stale observation",)
    brand_key: tuple[Channel, str, str] = ("palette", "brand", PROJECT)
    bad = replace(observed, values={k: v for k, v in measured.items() if k != brand_key})
    assert "unverified palette/brand" in compare_view(plan, bad, "1" * 64)
    assert "inconsistent palette/brand" in compare_view(plan, replace(observed, values={**measured, brand_key: "srgb:#ffffff"}), "1" * 64)


def test_revocation_falls_back_without_revealing_ids_and_leaves_other_room_intact() -> None:
    def withdrawn(_: Scope, asset: AssetVersion) -> bool:
        return asset == ASSET

    west = compile_view(STUDIO, SCENE, WEST, CATALOGUE, SCOPE, decide=withdrawn)
    display = next(s for s in west.settings if s.channel == "material")
    assert display.reference is None and display.value == "stone" and display.fallback
    assert west.request is None and west.questions == ()
    assert ASSET.asset_id not in str(west.to_json()) and SOURCE.asset_id not in str(west.to_json())
    assert compile_view(STUDIO, SCENE, EAST, CATALOGUE, SCOPE, decide=withdrawn).request is not None
    no_fallback = replace(STUDIO, settings=(replace(STUDIO.settings[5], fallback=None),))
    assert compile_view(no_fallback, SCENE, WEST, CATALOGUE, SCOPE, decide=withdrawn).questions == ("reference unavailable for material/display",)


def test_locked_palette_conflict_and_physical_protections() -> None:
    conflict = replace(STUDIO, settings=(*STUDIO.settings, replace(STUDIO.settings[2], value="srgb:#eeeeee", variant="day")))
    assert compile_view(conflict, SCENE, WEST, CATALOGUE, SCOPE, decide=allows).request is None
    wall = Setting("scene-paint", "wall", "lock", "wall-west", "umber", "Wrong paint")
    locked = compile_view(replace(STUDIO, settings=(wall,)), SCENE, WEST, CATALOGUE, SCOPE, decide=allows)
    assert locked.questions == ("locked material differs for wall-west",)
    assert compile_view(STUDIO, SCENE, WEST, CATALOGUE, SCOPE, decide=allows).request is not None
    with pytest.raises(Refusal, match="required subject missing"):
        compile_view(STUDIO, SCENE, replace(WEST, subjects=frozenset({"substitute"})), CATALOGUE, SCOPE, decide=allows)
    with pytest.raises(Refusal, match="wrong project"):
        compile_view(STUDIO, SCENE, WEST, CATALOGUE, replace(SCOPE, project="elsewhere"), decide=allows)
    with pytest.raises(Refusal, match="invalid value"):
        Setting("palette", "brand", "lock", PROJECT, "hex:#123456", "Untyped colour")
    with pytest.raises(Refusal, match="invalid value"):
        Setting("roughness", "metal", "project", PROJECT, 1001, "Over range")


def replay() -> dict[str, Json]:
    return {
        view.id: compile_view(STUDIO, SCENE, view, CATALOGUE, SCOPE, decide=allows).to_json()
        for view in (
            WEST,
            replace(WEST, id="west-alt", camera="camera-west-alt"),
            EAST,
            replace(EAST, id="east-day", variant="day", medium="scene"),
            replace(EAST, id="east-audio", camera=None, medium="sound"),
        )
    }


def test_checked_in_example_reproduces() -> None:
    assert digest_of(replay()) == digest_of(parse_json(FIXTURE.with_name("two-room.review.v1.json").read_bytes()))


def test_per_subject_values_and_shot_precedence_without_ambiguous_names() -> None:
    view = replace(WEST, subjects=WEST.subjects | {"clay-east"})
    shape = (
        Setting("finish", "vessel", "project", PROJECT, "matte", "Default"),
        Setting("finish", "vessel", "object", "clay-west", "gloss", "View sample"),
        Setting("finish", "vessel", "object", "clay-east", "satin", "View sample"),
    )
    direction = replace(STUDIO, settings=shape)
    two = compile_view(direction, SCENE, view, (), SCOPE, decide=allows)
    assert two.questions == ()
    assert {s.subject: s.value for s in two.settings} == {None: "matte", "clay-west": "gloss", "clay-east": "satin"}
    shot = Setting("finish", "vessel", "shot", view.id, "diffuse", "Photographic direction")
    lock = Setting("finish", "vessel", "lock", "clay-west", "gloss", "Keep west vessel")
    direction = replace(direction, settings=(*shape, shot, lock))
    layered = compile_view(direction, SCENE, view, (), SCOPE, decide=allows)
    assert {s.subject: s.value for s in layered.settings} == {None: "diffuse", "clay-west": "gloss", "clay-east": "diffuse"}
