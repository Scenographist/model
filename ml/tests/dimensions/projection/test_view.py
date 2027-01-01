import math
import random
from dataclasses import replace
from typing import Any

import pytest

from scenographist_ml.dimensions.projection.chain import Chain, Point, Region, Rigid
from scenographist_ml.dimensions.projection.report import INPUT, example, load
from scenographist_ml.dimensions.projection.view import Doubt, View, at_depth, from_source, on_plane
from scenographist_ml.vision.camera import Camera, from_matrix
from scenographist_ml.vision.frame import Frame, to_source

from .test_chain import SQUARE, close, code

CASES = load("cases.v1.json")
C = CASES["camera"]
FLOOR = Rigid("floor", "scene-floor", "scene-world", ((1.0, 0.0, 0.0), (0.0, 0.0, 1.0)), 1.0, (0.0, 0.0, 0.0), INPUT)


def view(c: dict[str, Any], near: float = 0.1, doubt: Doubt | None = None) -> View:
    x, y, z = (float(v) for v in c["position"])
    camera = Camera("lens", C["fx"], C["fy"], C["cx"], C["cy"], (x, y, z), c["yaw"], c["pitch"])
    return View("photo", "scene-world", "pixels", camera, Frame(C["width"], C["height"]), (), near, INPUT, doubt or Doubt())


@pytest.mark.parametrize("c", C["seen"], ids=lambda c: str(c["pixel"]))
def test_places_fall_on_the_hand_worked_pixels(c: dict[str, Any]) -> None:
    v = view(c)
    pixel = v.forward(Point("scene-world", tuple(map(float, c["place"]))))
    assert close(pixel.at, c["pixel"], 1e-9)
    assert close(at_depth(v, pixel, v.ahead(c["place"]), 0.0).at, c["place"], 1e-9)


def test_a_pixel_alone_is_a_line_and_becomes_a_place_on_the_floor() -> None:
    c = C["floor"]
    v = view(c)
    pixel = Point("pixels", tuple(map(float, c["pixel"])))
    assert code(lambda: v.back(pixel)) == code(lambda: Chain([v]).carry(pixel, "scene-world")) == "DEPTH_NEEDED"
    there = on_plane(v, pixel, FLOOR)
    assert close(there.at, c["place"], 1e-9)
    assert v.ahead(there.at) == pytest.approx(c["ahead"])
    # The sky is not on the floor, nor is a line along it.
    assert code(lambda: on_plane(v, Point("pixels", (500.0, -0.0)), replace(FLOOR, origin=(0.0, 4.0, 0.0)))) == "BEHIND_THE_LENS"
    level = view({**c, "pitch": 0})
    assert code(lambda: on_plane(level, Point("pixels", (500.0, 410.0)), FLOOR)) == "PLANE_TOO_FLAT"


def test_a_place_on_a_floor_that_was_not_measured_is_refused() -> None:
    v, pixel = view(C["floor"]), Point("pixels", (500.0, 400.0))
    measured = replace(FLOOR, regions=(Region("hall", "measured", SQUARE),))
    assert code(lambda: on_plane(v, pixel, measured)) == "OUTSIDE_THE_SURVEY"
    seen = tuple((x, -z) for x, z in SQUARE)
    assert on_plane(v, pixel, replace(FLOOR, regions=(Region("hall", "measured", seen),))).at[2] == pytest.approx(-3)
    assert code(lambda: on_plane(v, pixel, replace(FLOOR, regions=(Region("hall", "unobserved", seen),)))) == "REGION_UNOBSERVED"


def test_every_orientation_turns_the_stored_pixel_upright_and_back() -> None:
    o = CASES["orientations"]
    stored = (float(o["stored"][0]), float(o["stored"][1]))
    for k, upright in o["upright"].items():
        frame = Frame(o["width"], o["height"], orientation=int(k))
        assert to_source(stored, frame) == tuple(upright)
        assert from_source((float(upright[0]), float(upright[1])), frame) == stored
        crop = ((4.0, 3.0, 20.0, 20.0), (1.0, 1.0, 10.0, 10.0))
        assert from_source(to_source((2.0, 7.0), frame, crop), frame, crop) == (2.0, 7.0)
        below = replace(frame, origin="bottom-left")
        assert from_source(to_source((2.0, 7.0), below, crop), below, crop) == (2.0, 7.0)
        assert code(lambda frame=frame, crop=crop: from_source((0.0, 0.0), frame, crop)) == "OUTSIDE_THE_PICTURE"  # type: ignore[misc]


def test_an_edge_is_cut_at_the_near_plane_and_never_turned_round() -> None:
    v = view(C["seen"][0], near=1.0)
    # From 10 m in front to 10 m behind, 1 m to the right. The cut is 1 m ahead: 500 + 1000.
    cut = v.segment((1.0, 0.0, -10.0), (1.0, 0.0, 10.0))
    assert cut
    assert (close(cut[0], [600, 400], 1e-9), close(cut[1], [1500, 400], 1e-9)) == (True, True)
    again = v.segment((1.0, 0.0, 10.0), (1.0, 0.0, -10.0))
    assert again
    assert (close(again[0], [1500, 400], 1e-9), close(again[1], [600, 400], 1e-9)) == (True, True)
    assert v.segment((1.0, 0.0, 0.0), (1.0, 0.0, 10.0)) is None
    assert code(lambda: v.forward(Point("scene-world", (0.0, 0.0, -0.99)))) == "BEHIND_THE_LENS"
    assert code(lambda: v.forward(Point("scene-world", (6.0, 0.0, -10.0)))) == "OUTSIDE_THE_PICTURE"


def test_cameras_that_are_not_supported_are_refused() -> None:
    s, c = math.sin(0.1), math.cos(0.1)
    rolled: list[list[float]] = [[c, -s, 0, 0], [s, c, 0, 0], [0, 0, 1, 0], [0, 0, 0, 1]]
    assert code(lambda: from_matrix("rolled", (1000.0, 1000.0, 500.0, 400.0), rolled)) == "ROLLED_CAMERA"
    v = view(C["seen"][0])
    for change in ({"fx": 0.0}, {"cy": math.nan}, {"pitch": 91.0}):
        assert code(lambda change=change: replace(v, camera=replace(v.camera, **change))) == "CAMERA_REFUSED"  # type: ignore[misc]
    assert code(lambda: replace(v, near=0.0)) == "CAMERA_REFUSED"
    for metres in (0.0, -1.0, math.nan, 1e6):
        assert code(lambda metres=metres: at_depth(v, Point("pixels", (5.0, 5.0)), metres, 0.0)) == "DEPTH_REFUSED"  # type: ignore[misc]


def test_the_stated_error_covers_a_camera_that_is_a_little_off() -> None:
    r = random.Random(5)  # noqa: S311
    doubt = Doubt(place=0.01, yaw=0.05, pitch=0.05, pixel=0.5)
    told = view({"position": [0, 3, 0], "yaw": 20, "pitch": 35}, doubt=doubt)
    worst = 0.0
    for _ in range(3000):
        c = told.camera
        x, y, z = (p + r.uniform(-1, 1) * doubt.place / math.sqrt(3) for p in c.position)
        true = replace(told, camera=replace(c, position=(x, y, z), yaw=c.yaw + r.uniform(-0.05, 0.05), pitch=c.pitch + r.uniform(-0.05, 0.05)))
        dot = (r.uniform(0, 1000), r.uniform(200, 800))
        got = on_plane(told, Point("pixels", dot), FLOOR)
        real = on_plane(
            true, Point("pixels", (min(1000.0, max(0.0, dot[0] + r.uniform(-0.35, 0.35))), min(800.0, dot[1] + r.uniform(-0.35, 0.35)))), FLOOR
        )
        off = math.dist(got.at, real.at)
        assert off <= got.error * 1.01
        worst = max(worst, off / got.error)
    assert worst > 0.4


def test_an_answer_that_could_be_anywhere_is_refused() -> None:
    low = view({"position": [0, 3, 0], "yaw": 0, "pitch": 2}, doubt=Doubt(pitch=3.0))
    assert code(lambda: on_plane(low, Point("pixels", (500.0, 400.0)), FLOOR)) == "TOO_UNCERTAIN"


def test_a_place_goes_through_a_turned_and_cropped_picture_and_back_to_the_station() -> None:
    chain, route, floor, photo = example()
    pixel = chain.carry(Point("main:station", (5.0,)), "photo-pixels")
    there = on_plane(photo, pixel, floor)
    assert close(there.at, [3, 0, 2], 1e-9)
    # A witness of a rounding error needs a little room, and says so.
    assert chain.carry(replace(there, error=1e-9), "main:station").at[0] == pytest.approx(5)
    assert [p.step for p in there.passed] == ["main", "photo", "photo", "floor"]
    moved = replace(photo, camera=replace(photo.camera, yaw=1.0))
    assert chain.with_step(moved).stale(there) == ["photo", "photo"]
    assert chain.with_step(replace(floor, input="f" * 64)).stale(there) == ["floor"]
    assert route.length == 7
