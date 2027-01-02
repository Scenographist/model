from collections.abc import Callable
from dataclasses import replace

import pytest

from scenographist_ml.dimensions.inspect import Edit, Element, InspectionScene, Request, Selection, inspect, preview, summary
from scenographist_ml.dimensions.projection.route import Branch
from scenographist_ml.dimensions.projection.view import View
from scenographist_ml.dimensions.scenarios import Gate
from scenographist_ml.errors import Refusal
from scenographist_ml.vision.camera import Camera
from scenographist_ml.vision.frame import Frame

from ..scenarios.test_compare import ACCESS, AT, AXIS, SOURCE, authored

FIXTURE = authored()
DOOR = Element("door", (2_000, 0, 0), False, "arrival", AT, footprint_mm=(200, 200))
WALL = Element("wall", (1_000, 100, 0), False, "reveal", AT, footprint_mm=(200, 200), clearance_to="door")
ROUTE = Branch("visit", "visit:station", "world", ((0.0, 0.0, 0.0), (4.0, 0.0, 0.0), (0.0, 0.0, 0.0)), SOURCE)
assert FIXTURE.plan is not None
PLAN = replace(FIXTURE.plan, reach=(3.0, -3.0))
PHOTO = View(
    "photo", "world", "photo-pixels", Camera("lens", 1400.0, 1400.0, 960.0, 540.0, (1.5, 1.7, 9.0), 0.0, 10.0),
    Frame(1080, 1920, orientation=6), ((40.0, 60.0, 1000.0, 1800.0),), 0.05, SOURCE,
)  # fmt: skip
SCENARIO = replace(FIXTURE, route=ROUTE, plan=PLAN, partition_yz_mm=(100, 0))
SCENE = InspectionScene(FIXTURE.project, FIXTURE.take, FIXTURE.revision, ROUTE, PLAN, FIXTURE.section, (DOOR, WALL), AXIS, SCENARIO, "wall", PHOTO)
PERMISSION = replace(ACCESS, readable=ACCESS.readable | {"door", "wall", "arrival", "reveal", "camera"}, editable=ACCESS.editable | {"wall"})
GATE = Gate(PERMISSION, lambda: PERMISSION, lambda: 100)


def ask(kind: str, element: str, occurrence: int | None = None) -> Request:
    return Request("take-1", 7, 1, Selection(kind, element, occurrence), AT, "standard")


def present(request: Request) -> Callable[[], Request]:
    return lambda: request


def test_linked_selection_is_the_same_doorway_and_keeps_each_pass() -> None:
    for kind, key in (("plan", "door"), ("world", "door"), ("timeline", "arrival")):
        request = ask(kind, key)
        info = inspect(SCENE, request, GATE, current=present(request))
        assert info.element == "door" and info.world_mm == (2_000, 0, 0)
        assert info.plan_mm == (40.0, 0.0)
        assert info.section_mm == (40.0, 0.0)
        assert info.cue_id == "arrival" and info.cue_tick == AT
        assert [(hit.occurrence, hit.metres) for hit in info.route] == [(1, 2.0), (2, 6.0)]
        assert "Occurrence 1" in summary(info) and "Occurrence 2" in summary(info)
    for occurrence in (1, 2):
        request = ask("route", "door", occurrence)
        reopened = inspect(SCENE, request, GATE, current=present(request))
        assert reopened.selected_occurrence == occurrence
        changed = replace(request, tick=AT + 10, variant="quiet", generation=2)
        scrubbing = inspect(SCENE, changed, GATE, current=present(changed))
        assert (scrubbing.world_mm, scrubbing.plan_mm, scrubbing.route, scrubbing.cue_tick) == (
            reopened.world_mm,
            reopened.plan_mm,
            reopened.route,
            reopened.cue_tick,
        )
    ambiguous = ask("route", "door")
    assert inspect(SCENE, ambiguous, GATE, current=lambda: ambiguous).selected_occurrence is None


def test_plan_edit_previews_half_a_metre_and_preserves_cue() -> None:
    request = ask("plan", "wall")
    moved = preview(SCENE, request, Edit("translate-plan", (10.0, 0.0)), GATE, current=lambda: request)
    assert moved.before.world_mm == (1_000, 100, 0)
    assert moved.after.world_mm == (1_500, 100, 0)
    assert moved.before.plan_mm == (20.0, 0.0) and moved.after.plan_mm == (30.0, 0.0)
    assert moved.before.cue_tick == moved.after.cue_tick == AT
    assert moved.before.photo_px is not None and moved.after.photo_px is not None
    assert moved.before.photo_px != moved.after.photo_px
    assert moved.operations == ({"type": "move", "id": "wall", "position": {"x": 1.5, "y": 0.1, "z": 0.0}},)
    assert (moved.before.pair_gap_mm, moved.after.pair_gap_mm) == (800.0, 300.0)
    assert moved.effects is not None and moved.effects.after["acoustics"].status == "unavailable"
    assert moved.effects.before["sightline"].value is False and moved.effects.after["sightline"].value is True
    assert SCENE.elements[1] == WALL
    for kind in ("display-zoom", "annotation", "grade", "camera"):
        viewed = preview(SCENE, request, Edit(kind), GATE, current=lambda: request)
        assert viewed.before == viewed.after and viewed.operations == ()


def test_missing_depth_restricted_and_locked_elements_are_refused() -> None:
    picture = ask("image", "wall")
    with pytest.raises(Refusal, match="DEPTH_NEEDED"):
        inspect(SCENE, picture, GATE, current=lambda: picture)
    request = ask("plan", "wall")
    hidden = replace(PERMISSION, readable=PERMISSION.readable - {"wall"})
    with pytest.raises(Refusal, match="TARGET_UNAVAILABLE"):
        inspect(SCENE, request, Gate(hidden, lambda: hidden, lambda: 100), current=lambda: request)
    locked = replace(SCENE, elements=(DOOR, replace(WALL, locked=True)))
    with pytest.raises(Refusal, match="PREVIEW_REFUSED"):
        preview(locked, request, Edit("translate-plan", (10.0, 0.0)), GATE, current=lambda: request)
    with pytest.raises(Refusal, match="SCALE_NEEDED"):
        preview(replace(SCENE, plan=None), request, Edit("translate-plan", (10.0, 0.0)), GATE, current=lambda: request)


def test_changed_selection_deleted_target_and_revoked_permission_end_preview() -> None:
    request = ask("plan", "wall")
    later = replace(request, generation=2)
    readings = iter((request, later))
    with pytest.raises(Refusal, match="STALE_SELECTION"):
        preview(SCENE, request, Edit("translate-plan", (10.0, 0.0)), GATE, current=lambda: next(readings))
    with pytest.raises(Refusal, match="STALE_SELECTION"):
        inspect(SCENE, request, GATE, current=lambda: None)
    with pytest.raises(Refusal, match="TARGET_UNAVAILABLE"):
        inspect(replace(SCENE, elements=(DOOR,)), request, GATE, current=lambda: request)
    calls = iter((PERMISSION, replace(PERMISSION, policy="0" * 64)))
    with pytest.raises(Refusal, match="STALE_SCOPE"):
        inspect(SCENE, request, Gate(PERMISSION, lambda: next(calls), lambda: 100), current=lambda: request)


def test_unknown_world_point_remains_available_as_a_named_manual_selection() -> None:
    request = ask("timeline", "arrival")
    info = inspect(replace(SCENE, elements=(replace(DOOR, world_mm=None), WALL)), request, GATE, current=lambda: request)
    assert info.element == "door" and info.world_mm is None and info.plan_mm is None
    assert info.route == () and info.cue_tick == AT
    assert "unavailable" in summary(info)


def test_image_with_an_independent_depth_reopens_the_same_doorway() -> None:
    world = ask("world", "door")
    projected = inspect(SCENE, world, GATE, current=lambda: world)
    assert projected.photo_px is not None
    depth = PHOTO.ahead((2.0, 0.0, 0.0))
    picture = replace(world, selection=Selection("image", "door", pixel=projected.photo_px, depth_m=depth))
    opened = inspect(SCENE, picture, GATE, current=lambda: picture)
    assert opened.element == "door" and opened.route == projected.route
    wrong = replace(picture, selection=replace(picture.selection, depth_m=depth / 2))
    with pytest.raises(Refusal, match="TARGET_UNAVAILABLE"):
        inspect(SCENE, wrong, GATE, current=lambda: wrong)


def test_withheld_views_and_cues_do_not_leak_through_a_known_element() -> None:
    allowed = replace(PERMISSION, readable=PERMISSION.readable - {"plan-frame", "route", "reveal"})
    gate = Gate(allowed, lambda: allowed, lambda: 100)
    request = ask("world", "wall")
    info = inspect(SCENE, request, gate, current=lambda: request)
    assert info.world_mm == (1_000, 100, 0)
    assert (info.plan_mm, info.plan_error_mm, info.route, info.cue_id, info.cue_tick) == (None, None, (), None, None)
    by_cue = ask("timeline", "reveal")
    with pytest.raises(Refusal, match="TARGET_UNAVAILABLE"):
        inspect(SCENE, by_cue, gate, current=lambda: by_cue)


def test_route_purpose_restricts_occurrences_in_other_views() -> None:
    scene = replace(SCENE, route=replace(ROUTE, purposes=("survey",)))
    by_world = ask("world", "door")
    info = inspect(scene, by_world, GATE, current=lambda: by_world)
    assert info.world_mm == (2_000, 0, 0)
    assert info.route == ()
    by_route = ask("route", "door", 1)
    with pytest.raises(Refusal, match="PURPOSE_REFUSED"):
        inspect(scene, by_route, GATE, current=lambda: by_route)


def test_scoped_camera_can_resolve_pixels_and_requires_the_scene_frame() -> None:
    request = ask("world", "door")
    camera = replace(PHOTO, purposes=("inspect",))
    scene = replace(SCENE, camera=camera)
    info = inspect(scene, request, GATE, current=lambda: request)
    assert info.photo_px is not None
    depth = camera.ahead((2, 0, 0))
    image = replace(request, selection=Selection("image", "door", pixel=info.photo_px, depth_m=depth))
    assert inspect(scene, image, GATE, current=lambda: image).element == "door"
    other = replace(scene, camera=replace(camera, source="gltf:local"))
    with pytest.raises(Refusal, match="WRONG_FRAME"):
        inspect(other, image, GATE, current=lambda: image)


def test_preview_refuses_a_plan_whose_source_is_the_world_name() -> None:
    request = ask("plan", "wall")
    other = replace(SCENE, plan=replace(PLAN, source="world", target="gltf:local"))
    assert inspect(other, request, GATE, current=lambda: request).plan_mm is None
    with pytest.raises(Refusal, match="WRONG_FRAME"):
        preview(other, request, Edit("translate-plan", (10.0, 0.0)), GATE, current=lambda: request)


def test_preview_refuses_a_scenario_with_a_different_projection() -> None:
    request = ask("plan", "wall")
    assert SCENE.scenario is not None
    stale = replace(SCENE.scenario, plan=replace(PLAN, scale=100.0))
    with pytest.raises(Refusal, match="REFERENCE_MISMATCH"):
        preview(replace(SCENE, scenario=stale), request, Edit("translate-plan", (10.0, 0.0)), GATE, current=lambda: request)
