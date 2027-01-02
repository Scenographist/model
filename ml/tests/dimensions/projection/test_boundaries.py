"""Independent survey, clip and frame round-trip witnesses."""

from dataclasses import replace
from math import dist as math_dist
from math import hypot
from random import Random

import pytest

from scenographist_ml.dimensions.projection.chain import Point, Region, Rigid
from scenographist_ml.dimensions.projection.view import Doubt, View, at_depth, on_plane
from scenographist_ml.vision.camera import Camera
from scenographist_ml.vision.frame import Frame

from .test_chain import code

SOURCE = "ab" * 32
SURVEY = Region("surveyed", "measured", ((0.0, 0.0), (4.0, 0.0), (4.0, 3.0), (0.0, 3.0)))
GAP = Region("unknown", "unobserved", ((2.0, 1.0), (2.5, 1.0), (2.5, 2.0), (2.0, 2.0)))
SHEET = Rigid("survey", "sheet", "world", ((0.0, -1.0, 0.0), (1.0, 0.0, 0.0)), 2.0, (10.0, 20.0, 3.0), SOURCE, regions=(SURVEY, GAP))


def test_measurement_requires_the_whole_uncertainty_disc() -> None:
    assert SHEET.forward(Point("sheet", (1.5, 1.5), 0.49)).at == (13.0, 17.0, 3.0)
    # The unobserved edge is exactly half a sheet unit away.
    assert code(lambda: SHEET.forward(Point("sheet", (1.5, 1.5), 0.5))) == "REGION_UNCERTAIN"
    # The surveyed boundary is one quarter sheet unit away.
    assert code(lambda: SHEET.forward(Point("sheet", (0.25, 1.0), 0.26))) == "REGION_UNCERTAIN"
    assert code(lambda: SHEET.back(Point("world", (12.0, 19.5, 3.0), 0.51))) == "REGION_UNCERTAIN"
    # A displacement in the world and a calibration error are both in world units.
    uncertain = replace(SHEET, error=0.2)
    assert code(lambda: uncertain.back(Point("world", (12.0, 19.5, 3.0), 0.31))) == "REGION_UNCERTAIN"


def test_round_trip_residual_preserves_the_forward_survey_bound() -> None:
    uncertain = replace(SHEET, error=0.2)
    on_edge = Point("sheet", (0.0, 1.5))
    projected, residual = uncertain.forward_with_residual(on_edge)
    assert projected.at == (13.0, 20.0, 3.0)
    assert projected.error == 0.2
    assert residual == 0
    assert code(lambda: uncertain.back(projected)) == "REGION_UNCERTAIN"
    assert code(lambda: uncertain.forward_with_residual(replace(on_edge, error=0.1))) == "REGION_UNCERTAIN"
    assert code(lambda: uncertain.forward_with_residual(Point("sheet", (-0.1, 1.5)))) == "OUTSIDE_THE_SURVEY"


def camera() -> View:
    return View("registered", "world", "pixels", Camera("fixture", 600, 800, 360, 280, (0.0, 0.0, 0.0), 0.0, 0.0), Frame(800, 640), (), 1.0, SOURCE)


def test_plane_witness_bounds_triangles_and_cannot_bypass_purpose() -> None:
    lens = camera()
    plane = replace(SHEET, origin=(0.0, 0.0, -5.0), axes=((1.0, 0.0, 0.0), (0.0, 1.0, 0.0)), error=0.2, regions=(), purposes=("review",))
    pixel = Point("pixels", (480.0, 360.0))
    assert code(lambda: on_plane(lens, pixel, plane)) == "PURPOSE_REFUSED"
    answer = on_plane(lens, pixel, plane, purpose="review")
    # Pixel offsets are one fifth right and one tenth down for each metre of depth.
    assert answer.at == pytest.approx((1.0, -0.5, -5.0))
    assert answer.error == pytest.approx(0.2 * hypot(1, 0.2, 0.1))
    assert answer.passed[-1].digest == plane.digest
    assert code(lambda: on_plane(lens, pixel, plane, steepest=0, purpose="review")) == "PLANE_REFUSED"
    assert code(lambda: at_depth(lens, pixel, 1.1, 0.2)) == "TOO_UNCERTAIN"
    assert code(lambda: at_depth(replace(lens, purposes=("review",)), pixel, 5, 0)) == "PURPOSE_REFUSED"


def test_clip_touching_the_near_plane_has_no_behind_endpoint() -> None:
    lens = camera()
    in_plane = (0.2, -0.1, -1.0)
    clipped = lens.segment(in_plane, (0.2, -0.1, 1.0))
    assert clipped == ((480.0, 360.0), (480.0, 360.0))
    assert lens.segment((0.2, -0.1, 1.0), in_plane) == clipped


@pytest.mark.parametrize("orientation", range(1, 9))
def test_seeded_pinhole_round_trip_through_oriented_nested_crops(orientation: int) -> None:
    rng = Random(444)  # noqa: S311 - reproducible geometry inputs
    lens = replace(camera(), frame=Frame(800, 640, orientation=orientation), crops=((15, 20, 765, 600), (11, 12, 735, 570)))
    w, h = 800, 640
    # Inverse image orientations authored as an origin and signed axes. The
    # expected upright location uses the pinhole ratios below, independently.
    mapping = (
        (0, 0, 1, 0, 0, 1), (w, 0, -1, 0, 0, 1), (w, h, -1, 0, 0, -1), (0, h, 1, 0, 0, -1),
        (0, 0, 0, 1, 1, 0), (0, h, 0, 1, -1, 0), (w, h, 0, -1, -1, 0), (w, 0, 0, -1, 1, 0),
    )  # fmt: skip
    ox, oy, ax, bx, ay, by = mapping[orientation - 1]
    for _ in range(32):
        depth = rng.uniform(2, 50)
        horizontal, vertical = rng.uniform(-0.15, 0.15), rng.uniform(-0.10, 0.10)
        point = Point("world", (depth * horizontal, depth * vertical, -depth))
        upright_x, upright_y = (360 + 600 * horizontal, 280 - 800 * vertical)
        expected = (ox + ax * upright_x + bx * upright_y - 26, oy + ay * upright_x + by * upright_y - 32)
        pixel = lens.forward(point)
        assert pixel.at == pytest.approx(expected, abs=1e-10)
        assert at_depth(lens, pixel, depth, 0).at == pytest.approx(point.at, abs=1e-11)


def test_combined_position_uncertainty_can_cross_the_camera_near_plane() -> None:
    lens = replace(camera(), doubt=Doubt(place=0.08))
    # Each radius is smaller than the 0.15 m clearance. Together they can put
    # the point at depth 1.15 - 0.08 - 0.08 = 0.99 m, before the near plane.
    assert code(lambda: lens.forward(Point("world", (0.0, 0.0, -1.15), 0.08))) == "TOO_UNCERTAIN"


def test_projected_and_inverse_uncertainty_need_the_registered_crop() -> None:
    lens = replace(camera(), crops=((355.0, 275.0, 20.0, 20.0),))
    assert lens.forward(Point("world", (0.0, 0.0, -5.0))).at == (5.0, 5.0)
    # A shift of 0.05 m at 5 m depth is six horizontal pixels.
    assert code(lambda: lens.forward(Point("world", (0.0, 0.0, -5.0), 0.05))) == "TOO_UNCERTAIN"
    assert code(lambda: at_depth(lens, Point("pixels", (5.0, 5.0), 5.01), 5.0, 0.0)) == "TOO_UNCERTAIN"
    assert at_depth(lens, Point("pixels", (5.0, 5.0), 5.0), 5.0, 0.0).error == pytest.approx(5 * 5 / 600)


def test_perspective_bound_covers_simultaneous_lateral_and_depth_changes() -> None:
    lens = replace(camera(), doubt=Doubt(place=0.1))
    point = Point("world", (1.0, 0.0, -5.0), 0.1)
    projected = lens.forward(point)
    # Move the camera left by 0.1 m and the point forward by 0.1 m
    # simultaneously. The independent pinhole calculation uses x/z.
    expected = 360 + 600 * 1.1 / 4.9
    assert abs(expected - projected.at[0]) <= projected.error


def test_depth_and_plane_bounds_include_joint_pixel_position_and_depth_error() -> None:
    lens = replace(camera(), doubt=Doubt(place=0.1, pixel=1.0))
    pixel = Point("pixels", (480.0, 360.0), 2.0)
    depth = at_depth(lens, pixel, 5.0, 0.1)
    # Choose the allowed end of each interval. Actual x gains 0.1 m from
    # camera translation plus (123/600) * 5.1 m from the displaced pixel.
    true_depth_point = (0.1 + (123 / 600) * 5.1, -0.51, -5.1)
    assert math_dist(depth.at, true_depth_point) <= depth.error
    plane = replace(SHEET, origin=(0.0, 0.0, -5.0), axes=((1.0, 0.0, 0.0), (0.0, 1.0, 0.0)), regions=())
    hit = on_plane(lens, pixel, plane, error=0.1)
    assert math_dist(hit.at, true_depth_point) <= hit.error
