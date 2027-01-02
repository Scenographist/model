"""Independent geometric and exact-time expectations for a single preview."""

from dataclasses import replace
from fractions import Fraction

import pytest

from scenographist_ml.dimensions.fields.forms import Length, extrude, profile
from scenographist_ml.dimensions.inspect import Edit, Selection, inspect, preview
from scenographist_ml.dimensions.scenarios import SightProbe, VariantChoice, compare
from scenographist_ml.dimensions.timeline.clock import TICKS, Grid, TimeMap
from scenographist_ml.dimensions.timeline.moment import Thing, Visitor, Wall, sight, when
from scenographist_ml.dimensions.timeline.recording import recording
from scenographist_ml.dimensions.timeline.score import read
from scenographist_ml.dimensions.timeline.walk import Walk
from scenographist_ml.errors import Refusal
from scenographist_ml.evaluation.cue_time import Rate
from scenographist_ml.vision.camera import Camera
from scenographist_ml.vision.frame import Frame

from .test_inspect import GATE, PHOTO, PLAN, ROUTE, SCENARIO, SCENE, WALL, ask, present

# Frame 301 starts at 301 * 1001/30000 seconds. The score clock is 705,600,000 ticks/s.
REVEAL = 7_086_599_520


def test_a_mirrored_plan_edit_reaches_the_same_route_world_cue_and_variant() -> None:
    plan = replace(PLAN, axes=((-1.0, 0, 0), (0, 0, 1.0)), origin=(3.0, 0, 0))
    route = replace(ROUTE, corners=((0, 0.1, 0), (4, 0.1, 0), (0, 0.1, 0)))
    scenario = replace(
        SCENARIO, route=route, plan=plan, cue=replace(SCENARIO.cue, tick=REVEAL),
        probe=SightProbe(2_000, 800, 0, 1_100),
    )  # fmt: skip
    wall = replace(WALL, cue_tick=REVEAL)
    scene = replace(SCENE, route=route, plan=plan, scenario=scenario, elements=(SCENE.elements[0], wall))
    request = replace(ask("plan", "wall"), tick=REVEAL)
    moved = preview(scene, request, Edit("translate-plan", (-10.0, 0.0)), GATE, current=lambda: request)

    # Sheet x=(3-world x)/50. The 4 m outbound leg and its return meet this station twice.
    assert (moved.before.plan_mm, moved.after.plan_mm) == ((40, 0), (30, 0))
    assert (moved.before.section_mm, moved.after.section_mm) == ((20, 2), (30, 2))
    assert (moved.before.world_mm, moved.after.world_mm) == ((1_000, 100, 0), (1_500, 100, 0))
    assert [hit.metres for hit in moved.before.route] == [1, 7]
    assert [hit.metres for hit in moved.after.route] == [1.5, 6.5]
    assert moved.operations == ({"type": "move", "id": "wall", "position": {"x": 1.5, "y": 0.1, "z": 0.0}},)
    assert scene.elements[1] == wall

    # Authored bay width is bounded by the partition. Its depth is 2 m and its height is 2.4 m.
    assert moved.before.world_mm is not None and moved.after.world_mm is not None
    volumes = []
    for width in (moved.before.world_mm[0], moved.after.world_mm[0]):
        outline = profile(((0, 0), (width, 0), (width, 2_000), (0, 2_000), (0, 0)), "mm", frame="world-floor")
        solid = extrude(outline, Length("240", "cm"))
        section = solid.section(Length("1200", "mm"))
        assert section is not None and section.area_m2 == Fraction(width, 500)
        volumes.append(solid.volume_m3)
    assert volumes == [Fraction(24, 5), Fraction(36, 5)]

    doc = {
        "schema": "scenographist.timeline/v1",
        "score": {
            "version": 1,
            "frameRate": {"num": 30_000, "den": 1_001},
            "durationTicks": REVEAL + TICKS,
            "loop": None,
            "tracks": [{"id": "visible", "target": {"kind": "object", "id": "panel"}, "param": "visible", "base": 0}],
            "cues": [{
                "id": "reveal", "order": 0, "trigger": {"type": "time", "at": REVEAL},
                "changes": [{"trackId": "visible", "curve": "step", "points": [{"at": 0, "value": 1}]}],
            }],
        },
    }  # fmt: skip
    run = recording(read(doc), [{"id": "play", "kind": "play", "at": 0}])
    before_cue, show = run.at(REVEAL), run.at(REVEAL + 1)
    clock = TimeMap(Grid(Rate(30_000, 1_001)), Grid(Rate(48_000, 1)))
    assert clock.read(REVEAL) == {
        "tick": REVEAL, "seconds": "301301/30000", "frame": 301, "afterFrame": "0", "sample": 482_081, "afterSample": "0.0000125",
    }  # fmt: skip
    assert clock.read(REVEAL - 1)["frame"] == 300
    # The wall-clock replay consumes the half-open interval before the requested tick.
    with pytest.raises(Refusal, match="NOT_FIRED"):
        when(before_cue, "reveal")
    assert when(show, "reveal").tick == moved.before.cue_tick == moved.after.cue_tick == REVEAL

    # At x=1 the sightline height is 1.2 m, above the 1.1 m partition. At x=1.5 it is 1.0 m.
    walk = Walk("visitor", route.id, ((Fraction(0), Fraction(0)), (Fraction(20), Fraction(0))))
    visitor = Visitor(walk, route, 1.5)
    things = {"panel": Thing("panel", (2.0, 0.8, 0.0), visible=False)}
    assert sight(before_cue, things, "panel", visitor, [], error=0).status == "off"
    walls = [Wall("wall", (width, -1), (width, 1), 1.1) for width in (moved.before.world_mm[0] / 1_000, moved.after.world_mm[0] / 1_000)]
    assert [sight(show, things, "panel", visitor, [wall], error=0).status for wall in walls] == ["clear", "hidden"]
    assert moved.effects is not None
    assert [side["sightline"].value for side in (moved.effects.before, moved.effects.after)] == [True, False]
    assert moved.effects.after["acoustics"].status == moved.effects.after["volume"].status == "unavailable"

    mode = compare(scenario, scene.axis, VariantChoice("standard"), VariantChoice("quiet"), REVEAL, gate=GATE)
    assert [effect.target for effect in mode.trace] == ["cue-channel"]
    assert mode.after["cue-channel"].value == "caption"
    assert mode.before["world"] == mode.after["world"]
    assert mode.after["absolute-cue"].value == REVEAL

    # This digest names a different take of the same numbered revision.
    stale = replace(scene, scenario=replace(scenario, revision=replace(scene.revision, sha256="0" * 64)))
    with pytest.raises(Refusal, match="WRONG_REVISION"):
        preview(stale, request, Edit("translate-plan", (-10.0, 0.0)), GATE, current=lambda: request)


def test_doubled_raster_resolution_keeps_the_same_world_anchor() -> None:
    request = ask("world", "wall")
    for factor, pixel in ((1, (440, 298)), (2, (880, 596))):
        lens = Camera("lens", 400 * factor, 200 * factor, 400 * factor, 300 * factor, (0, 0, 10), 0, 0)
        camera = replace(PHOTO, camera=lens, frame=Frame(800 * factor, 600 * factor), crops=(), purposes=("inspect",))
        scene = replace(SCENE, camera=camera)
        anchor = inspect(scene, request, GATE, current=lambda: request)
        assert anchor.photo_px == pixel
        image = replace(request, selection=Selection("image", "wall", pixel=pixel, depth_m=10))
        assert inspect(scene, image, GATE, current=present(image)).world_mm == (1_000, 100, 0)
