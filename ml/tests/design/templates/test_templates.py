import json
import os
from collections.abc import Mapping
from copy import deepcopy
from dataclasses import replace
from pathlib import Path
from typing import Any, cast

import pytest

from scenographist_ml.canonical import Json, digest_of, parse_json, sha256_hex
from scenographist_ml.design.art_direction import Direction, ReferenceChoice, Setting, View, ViewPlan, compile_view
from scenographist_ml.design.templates import Binding, Preview, Room, adapt, read_recipe
from scenographist_ml.errors import Refusal
from scenographist_ml.planner.solver import NativeSolver
from scenographist_ml.retrieval.design_assets import AssetVersion, Reference, Request, Scope

ROOT = Path(__file__).resolve().parents[4]
DATA = ROOT / "contracts/experience/design/templates"
RECIPES: dict[str, Any] = parse_json((DATA / "benchmarks.v1.json").read_bytes())
SCENE: dict[str, Json] = parse_json((DATA.parent / "art_direction/two-room.scene.v1.json").read_bytes())
PROJECT = "tide-studio"
SCOPE = Scope(PROJECT, "author", "derive", "template-preview", "curators", "dock", "gb")
ASSET = AssetVersion(PROJECT, "air-room", "1", "1" * 64)
SOURCE = AssetVersion(PROJECT, "air-source", "7", "2" * 64)
OTHER = AssetVersion(PROJECT, "drift-room", "2", "3" * 64)
CATALOGUE = (
    Reference(
        ASSET,
        (SOURCE,),
        "sound",
        "Air in the room",
        duration_ms=8000,
        loop=True,
        attribution=("Original synthetic metadata",),
        derivative_uses=frozenset({"ambience-placement"}),
    ),
    Reference(
        OTHER,
        (OTHER,),
        "sound",
        "Drifting air",
        duration_ms=8000,
        loop=True,
        attribution=("Second synthetic source",),
        derivative_uses=frozenset({"ambience-placement"}),
    ),
)


def grants(scope: Scope, asset: AssetVersion) -> bool:
    return scope == SCOPE and asset in (ASSET, SOURCE, OTHER)


@pytest.fixture(scope="module")
def native() -> NativeSolver:
    path = Path(os.environ.get("SCENO_TEMPLATE_NATIVE", ROOT / "native/target/release/sceno-native"))
    if not path.is_file():
        pytest.skip("build native release or provide SCENO_TEMPLATE_NATIVE")
    return NativeSolver(path, sha256_hex(path.read_bytes()))


def room_of(scene: Mapping[str, Json], *, turn: int = 0, id_: str = "west") -> Room:
    return Room(id_, f"{id_}-local", digest_of(scene), "c" * 64, (0, 0, 0), (12_000, 5000, 10_000), turn, True)


def style_of(scene: Mapping[str, Json], room: Room) -> ViewPlan:
    style = Direction(PROJECT, "tidal", 1, (Setting("palette", "brand", "lock", PROJECT, "srgb:#18564f", "Synthetic approval"),))
    return compile_view(style, scene, View("design", room.id, "day", "scene", frozenset()), (), SCOPE, decide=grants)


def box(id_: str, role: str, x: float = 0, z: float = 0, *, locked: bool = False) -> dict[str, Json]:
    return {
        "id": id_,
        "parentId": None,
        "name": id_,
        "group": "set",
        "role": role,
        "kind": "box",
        "params": {},
        "position": {"x": x, "y": 1.0, "z": z},
        "rotation": {"x": 0, "y": 0, "z": 0},
        "size": {"width": 2, "height": 2, "depth": 1},
        "status": "blockout",
        "asset": None,
        "material": None,
        "notes": None,
        "visible": True,
        "locked": locked,
        "provenance": "exact",
    }


def scene_of(role: str, *other: Mapping[str, Json]) -> dict[str, Json]:
    return {
        "id": "test-space",
        "projectId": PROJECT,
        "revision": 3,
        "title": "Original box test room",
        "discipline": "stage",
        "bounds": {"width": 22, "height": 8, "depth": 22},
        "settings": {},
        "objects": [box("test-display", role), *other],
    }


def binding_of(scene: Mapping[str, Json], target: str = "test-display") -> Binding:
    return Binding(PROJECT, str(scene["id"]), "instance-one", {"display": target}, {}, {})


def bounds(value: Preview) -> bool:
    return value.proof is not None and value.instance is not None and not value.questions


@pytest.mark.parametrize(
    ("name", "at", "turned"),
    [
        ("museum-cabinet", (-1.56, 1, 2.9), (3.355, 1, 1.95)),
        ("gallery-aperture", (-1.8, 1, -2.2), (-2.51, 1, 2.25)),
        ("stage-crossing", (1.56, 1, 3.45), (3.9875, 1, -1.95)),
        ("hospitality-arrival", (2.1, 1, -2.9), (-3.315, 1, -2.625)),
        ("immersive-portal", (0.9, 1, 3.25), (3.7575, 1, -1.125)),
    ],
)
def test_three_rooms_per_original_template(
    name: str,
    at: tuple[float, ...],
    turned: tuple[float, ...],
    native: NativeSolver,
) -> None:
    raw = RECIPES[name]
    recipe = read_recipe(json.dumps(raw))
    scene = scene_of(raw["slots"][0]["role"])
    before = digest_of(scene)
    first = room_of(scene)
    second = replace(first, id="rotated", frame="rotated-local", origin_mm=(20, 0, 0), size_mm=(15_000, 6000, 11_500), turn=1)
    for room, expected in ((first, at), (second, turned)):
        result = adapt(
            recipe, scene, room, binding_of(scene), scope=SCOPE, catalogue=CATALOGUE, decide=grants, solver=native, style=style_of(scene, room)
        )
        assert bounds(result), result.questions
        assert result.instance is not None
        actual = result.instance.placed[0].pose
        assert tuple(actual.position().values()) == expected
        assert actual.turn == (int(raw["slots"][0]["turn"]) + room.turn) % 4
        assert result.media[0].status == "placeholder"
        assert result.request is not None
    blocked = replace(first, size_mm=(1000, 2000, 1000))
    result = adapt(recipe, scene, blocked, binding_of(scene), scope=SCOPE, catalogue=(), decide=grants, solver=native)
    assert result.questions == ("room dimensions below the template minimum",)
    assert result.request is None
    assert digest_of(scene) == before


def test_native_route_chooses_accessible_alternative_and_refuses_a_blocked_room(native: NativeSolver) -> None:
    recipe = read_recipe(json.dumps(RECIPES["gallery-aperture"]))
    scene = scene_of("exhibit", box("retained", "obstacle", 0, 0, locked=True))
    room = room_of(scene)
    result = adapt(recipe, scene, room, binding_of(scene), scope=SCOPE, catalogue=(), decide=grants, solver=native, style=style_of(scene, room))
    assert result.proof and result.proof.route == "side-route", result.questions
    wall = box("wall", "obstacle", 0, 1.5, locked=True) | {"size": {"width": 0.3, "height": 2, "depth": 8}}
    scene = scene_of("exhibit", wall)
    room = room_of(scene)
    refused = adapt(recipe, scene, room, binding_of(scene), scope=SCOPE, catalogue=(), decide=grants, solver=native, style=style_of(scene, room))
    assert refused.request is None and refused.proof is None
    assert len(refused.questions) == 2


def test_migration_preserves_user_position_and_refuses_changed_fixed_anchor(native: NativeSolver) -> None:
    raw = deepcopy(RECIPES["gallery-aperture"])
    scene = scene_of("exhibit")
    room = room_of(scene)
    binding = binding_of(scene)
    recipe = read_recipe(json.dumps(raw))
    first = adapt(recipe, scene, room, binding, scope=SCOPE, catalogue=(), decide=grants, solver=native, style=style_of(scene, room))
    assert first.instance
    edited: dict[str, Json] = scene_of("exhibit") | {"revision": 5, "objects": [box("test-display", "exhibit", -2.2, -2.3)]}
    edit_room = room_of(edited)
    raw = parse_json((DATA / "gallery.v2.json").read_bytes())
    v2 = read_recipe(json.dumps(raw))
    after = adapt(
        v2,
        edited,
        edit_room,
        binding,
        scope=SCOPE,
        catalogue=(),
        decide=grants,
        solver=native,
        style=style_of(edited, edit_room),
        prior=first.instance,
    )
    assert after.preserved == (("display", "position"),)
    assert after.request is None and bounds(after)
    assert after.handles == first.handles
    raw["slots"][0]["fit"] = "fixed"
    denied = adapt(
        read_recipe(json.dumps(raw)),
        edited,
        edit_room,
        binding,
        scope=SCOPE,
        catalogue=(),
        decide=grants,
        solver=native,
        style=style_of(edited, edit_room),
        prior=first.instance,
    )
    assert denied.questions == ("display: customized position conflicts with fixed anchor",)
    assert denied.request is None
    with pytest.raises(Refusal, match="instance identity mismatch"):
        adapt(
            v2,
            edited,
            edit_room,
            replace(binding, instance="different"),
            scope=SCOPE,
            catalogue=(),
            decide=grants,
            solver=native,
            prior=first.instance,
        )


def test_current_media_rights_required_on_every_preparation(native: NativeSolver) -> None:
    raw = deepcopy(RECIPES["gallery-aperture"])
    raw["slots"][1]["required"] = True
    recipe = read_recipe(json.dumps(raw))
    scene = scene_of("exhibit")
    room = room_of(scene)
    binding = replace(binding_of(scene), media={"ambience": ASSET})
    style = style_of(scene, room)
    allowed = adapt(recipe, scene, room, binding, scope=SCOPE, catalogue=CATALOGUE, decide=grants, solver=native, style=style)
    assert allowed.media[0].reference and allowed.media[0].reference.asset == ASSET

    def withdrawn(scope: Scope, asset: AssetVersion) -> bool:
        return asset != SOURCE and grants(scope, asset)

    held = adapt(recipe, scene, room, binding, scope=SCOPE, catalogue=CATALOGUE, decide=withdrawn, solver=native, style=style)
    assert held.questions == ("ambience: authorized media unavailable",) and held.request is None
    assert ASSET.asset_id not in str(held.to_json()) and SOURCE.asset_id not in str(held.to_json())
    alternative = adapt(
        recipe,
        scene,
        room,
        replace(binding, substitute=frozenset({"ambience"})),
        scope=SCOPE,
        catalogue=CATALOGUE,
        decide=withdrawn,
        solver=native,
        style=style,
    )
    assert alternative.media[0].reference and alternative.media[0].reference.asset == OTHER
    assert alternative.media[0].status == "substituted" and bounds(alternative)
    foreign = replace(binding, media={"ambience": replace(ASSET, project="other")})
    with pytest.raises(Refusal, match="foreign media"):
        adapt(recipe, scene, room, foreign, scope=SCOPE, catalogue=CATALOGUE, decide=withdrawn, solver=native, style=style)


def test_stale_dimensions_bounds_and_locked_objects(native: NativeSolver) -> None:
    recipe = read_recipe(json.dumps(RECIPES["gallery-aperture"]))
    scene = scene_of("exhibit")
    room = room_of(scene)
    bad_scene = scene | {"revision": 10}
    stale = adapt(recipe, bad_scene, room, binding_of(bad_scene), scope=SCOPE, catalogue=(), decide=grants, solver=native)
    assert stale.questions == ("room frame or calibration unavailable for this scene revision",)
    locked = scene | {"objects": [box("test-display", "exhibit", locked=True)]}
    new_room = room_of(locked)
    denied = adapt(
        recipe, locked, new_room, binding_of(locked), scope=SCOPE, catalogue=(), decide=grants, solver=native, style=style_of(locked, new_room)
    )
    assert denied.questions == ("display: locked placement would move",)
    assert denied.request is None
    bad_room = replace(room, known=False)
    assert adapt(recipe, scene, bad_room, binding_of(scene), scope=SCOPE, catalogue=(), decide=grants, solver=native).request is None


def test_declarative_recipe_rejects_executable_unknown_and_ambiguous_inputs() -> None:
    raw = RECIPES["gallery-aperture"]
    with pytest.raises(Refusal, match="unknown or missing"):
        read_recipe(json.dumps(raw | {"instructions": "import and execute"}))
    for payload in (
        raw | {"anchors": {"entry": "exit", "exit": "entry"}},
        raw | {"slots": raw["slots"] * 9},
        raw | {"minRoomMm": [1, False, 2]},
        raw | {"routes": [{"id": "cycle", "points": ["entry", "exit", "entry"]}]},
        raw | {"routes": [raw["routes"][0], {"id": "wrong", "points": ["exit", "entry"]}]},
    ):
        with pytest.raises(Refusal, match="TEMPLATE_REFUSED"):
            read_recipe(json.dumps(payload))


def example(native: NativeSolver) -> Json:
    recipe = read_recipe(json.dumps(RECIPES["gallery-aperture"]))
    room = replace(room_of(SCENE), origin_mm=(-6000, 0, 0), size_mm=(9000, 4000, 10_000))
    binding = replace(binding_of(SCENE, "clay-west"), cues={"light-change": "clay-reveal"})
    result = adapt(
        recipe,
        SCENE,
        room,
        binding,
        scope=SCOPE,
        catalogue=(),
        decide=grants,
        solver=native,
        style=style_of(SCENE, room),
    )
    assert bounds(result), result.questions
    assert result.cues == (("light-change", "clay-reveal"),)
    assert result.instance
    pose = result.instance.placed[0].pose
    objects = cast("list[dict[str, Json]]", SCENE["objects"])
    fitted: dict[str, Json] = SCENE | {
        "revision": 5,
        "objects": [o | {"position": pose.position()} if o["id"] == "clay-west" else o for o in objects],
    }
    direction = Direction(
        PROJECT,
        "tidal",
        2,
        (
            Setting("palette", "brand", "lock", PROJECT, "srgb:#18564f", "Original brand direction"),
            Setting("material", "display", "object", "clay-west", "umber", "Original approved material palette"),
            Setting("video", "motion", "project", PROJECT, "slow lateral movement", "Authored video direction"),
            Setting("sound", "ambience", "project", PROJECT, "sparse brushed-clay ambience", "Authored sound direction"),
        ),
    )
    view = View("west-aperture", "west", "day", "still", frozenset({"clay-west", "mark-west", "wall-west"}), "camera-west")
    after = compile_view(direction, fitted, view, (), SCOPE, decide=grants)
    assert not after.questions and after.request is not None
    other_room = replace(room, origin_mm=(-6000, 0, -1400))
    other = adapt(
        recipe,
        SCENE,
        other_room,
        replace(binding, instance="fresh-box", objects={}, new_boxes={"display": (1000, 1000, 1000)}),
        scope=SCOPE,
        catalogue=(),
        decide=grants,
        solver=native,
        style=style_of(SCENE, other_room),
    )
    # The existing display stays in the room. The new box must pass the same checks.
    assert bounds(other), other.questions
    return {"placement": result.request, "styleAfterPlacement": after.request, "newInstance": other.request}


def test_gallery_example_matches_product_input(native: NativeSolver) -> None:
    assert digest_of(example(native)) == digest_of(cast("Json", parse_json((DATA / "gallery.request.v1.json").read_bytes())))


def test_new_slot_boxes_get_distinct_ids_and_never_adopt_an_existing_id(native: NativeSolver) -> None:
    raw = deepcopy(RECIPES["gallery-aperture"])
    recipe = read_recipe(json.dumps(raw))
    scene: dict[str, Json] = scene_of("unused") | {"objects": []}
    room = room_of(scene)
    binding = replace(binding_of(scene), objects={}, new_boxes={"display": (1000, 1000, 1000)})
    first = adapt(recipe, scene, room, binding, scope=SCOPE, catalogue=(), decide=grants, solver=native, style=style_of(scene, room))
    second = adapt(
        recipe,
        scene,
        room,
        replace(binding, instance="different"),
        scope=SCOPE,
        catalogue=(),
        decide=grants,
        solver=native,
        style=style_of(scene, room),
    )
    assert first.instance and second.instance
    assert first.instance.placed[0].object_id != second.instance.placed[0].object_id
    assert first.request and second.request and first.handles != second.handles
    created = first.instance.placed[0].object_id
    colliding = scene | {"objects": [box(created, "exhibit")]}
    new_room = room_of(colliding)
    conflict = adapt(
        recipe, colliding, new_room, binding, scope=SCOPE, catalogue=(), decide=grants, solver=native, style=style_of(colliding, new_room)
    )
    assert conflict.questions == ("display: instance box ID already exists",)
    assert conflict.request is None


def test_native_room_and_route_labels_do_not_conflict_with_product_ids(native: NativeSolver) -> None:
    recipe = read_recipe(json.dumps(RECIPES["gallery-aperture"]))
    scene = scene_of("exhibit", box("__template_room", "case", 3, 4), box("__template_route", "case", -3, 4))
    room = room_of(scene)
    fitted = adapt(
        recipe,
        scene,
        room,
        binding_of(scene),
        scope=SCOPE,
        catalogue=(),
        decide=grants,
        solver=native,
        style=style_of(scene, room),
    )
    assert bounds(fitted), fitted.questions


def test_rechecks_approved_style_when_preparing_and_releasing_the_template(native: NativeSolver) -> None:
    recipe = read_recipe(json.dumps(RECIPES["gallery-aperture"]))
    scene = scene_of("exhibit")
    room = room_of(scene)
    choice = ReferenceChoice(ASSET, Request("sound"), "ambience-placement")
    direction = Direction(
        PROJECT, "tidal", 2,
        (
            Setting("palette", "brand", "lock", PROJECT, "srgb:#18564f", "Synthetic approval"),
            Setting("sound", "reference", "project", PROJECT, "Room tone direction", "Original reference", reference=choice),
        ),
    )  # fmt: skip
    view = compile_view(direction, scene, View("design", room.id, "day", "scene", frozenset()), CATALOGUE, SCOPE, decide=grants)
    binding = replace(binding_of(scene), media={"ambience": OTHER})

    def already_withdrawn(scope: Scope, asset: AssetVersion) -> bool:
        return asset != SOURCE and grants(scope, asset)

    held = adapt(recipe, scene, room, binding, scope=SCOPE, catalogue=CATALOGUE, decide=already_withdrawn, solver=native, style=view)
    assert held.questions == ("art-direction reference authority changed",)
    assert held.style_digest is None and held.request is None and held.instance is None

    retired = False

    def withdrawn_during_substitution(scope: Scope, asset: AssetVersion) -> bool:
        nonlocal retired
        if asset == OTHER:
            retired = True
        return grants(scope, asset) and (asset != SOURCE or not retired)

    late = adapt(recipe, scene, room, binding, scope=SCOPE, catalogue=CATALOGUE, decide=withdrawn_during_substitution, solver=native, style=view)
    assert late.questions == held.questions and late.style_digest is None and late.request is None and late.instance is None
    assert late.proof is not None and late.media[0].reference is not None
    assert late.media[0].reference.asset == OTHER
    assert SOURCE.asset_id not in str(late.to_json())


def test_withdrawal_during_later_slot_withholds_only_dependent_media(native: NativeSolver) -> None:
    raw = deepcopy(RECIPES["gallery-aperture"])
    raw["slots"][1]["required"] = True
    raw["slots"].append(raw["slots"][1] | {"id": "second-ambience"})
    recipe = read_recipe(json.dumps(raw))
    scene = scene_of("exhibit")
    room = room_of(scene)
    binding = replace(binding_of(scene), media={"ambience": ASSET, "second-ambience": OTHER})
    retired = False

    def current(scope: Scope, asset: AssetVersion) -> bool:
        nonlocal retired
        if asset == OTHER:
            retired = True
        return grants(scope, asset) and (asset != SOURCE or not retired)

    result = adapt(recipe, scene, room, binding, scope=SCOPE, catalogue=CATALOGUE, decide=current, solver=native, style=style_of(scene, room))
    retired_slot, independent = result.media
    assert retired_slot.reference is None and retired_slot.status == "placeholder"
    assert independent.reference is not None and independent.reference.asset == OTHER
    assert result.questions == ("ambience: authorized media unavailable",)
    assert result.request is None and result.instance is None and result.proof is not None


def test_template_substitution_cannot_ignore_an_authorized_derivative_conflict(native: NativeSolver) -> None:
    recipe = read_recipe(json.dumps(RECIPES["gallery-aperture"]))
    scene = scene_of("exhibit")
    room = room_of(scene)
    binding = replace(binding_of(scene), substitute=frozenset({"ambience"}))
    conflicting = replace(CATALOGUE[0], derivative_uses=frozenset())
    result = adapt(
        recipe, scene, room, binding, scope=SCOPE, catalogue=(*CATALOGUE, conflicting), decide=grants, solver=native, style=style_of(scene, room),
    )  # fmt: skip
    assert bounds(result)
    assert result.media[0].reference is not None and result.media[0].reference.asset == OTHER
    assert ASSET.asset_id not in str(result.to_json())
