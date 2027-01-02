from dataclasses import replace

import numpy as np
import pytest

from scenographist_ml.canonical import sha256_hex
from scenographist_ml.design.venue.photo import Anchor, check
from scenographist_ml.design.venue.shell import Authorization, Source
from scenographist_ml.vision.correspondence.views import Noise, View

from .fixtures import PLAN, authorization, vectors


def metric_photo(pixel: tuple[float, float], site_x: float) -> tuple[Authorization, View, Anchor]:
    source = Source("metric-photo", sha256_hex("independent planar photo fixture"), 0, "photo")
    auth = authorization(vectors(), PLAN, source)
    view = View(
        auth.scene, auth.revision, source.sha256, 4, 4, (2.0, 1.5, 1.5),
        np.eye(3), np.zeros(3), 0.1, np.full((4, 4), 2.0), np.ones((4, 4), dtype=int),
        {1: "wall", 2: "screen"}, {1: "opaque", 2: "opaque"}, Noise(), auth.purpose, auth.grant,
    )  # fmt: skip
    anchor = Anchor(source, view.camera_sha256(), pixel, (site_x, 0, -2), "staff-survey", 1, 0.02, 0.05)
    return auth, view, anchor


@pytest.mark.parametrize("neighbour_owner", [1, 2])
def test_anchor_abstains_at_a_depth_step_even_when_the_selected_pixel_matches(neighbour_owner: int) -> None:
    auth, clear, anchor = metric_photo((1.9, 1.5), 0.4)
    assert check(auth, lambda: auth, anchor, lambda: clear, clear.camera_sha256).reason is None
    depth, objects = clear.depth, clear.object
    assert depth is not None
    changed_depth, changed_objects = depth.copy(), objects.copy()
    # The next pixel centre carries 0.4 of the horizontal footprint at x=1.9.
    changed_depth[1, 2] = 1.25
    changed_objects[1, 2] = neighbour_owner
    edge = replace(clear, depth=changed_depth, object=changed_objects)
    result = check(auth, lambda: auth, anchor, lambda: edge, edge.camera_sha256)
    assert result.reason == "PHOTO_ANCHOR_EDGE"
    assert result.site_error_m is None and result.independent_witness is None


def test_a_nominal_match_stays_unqualified_when_its_metric_uncertainty_exceeds_tolerance() -> None:
    auth, nominal, anchor = metric_photo((1.5, 1.5), 0)
    noisy = replace(nominal, noise=Noise(depth_metres=0.012))
    result = check(auth, lambda: auth, anchor, lambda: noisy, noisy.camera_sha256)
    assert result.reason == "PHOTO_ANCHOR_UNCERTAIN"
    assert result.site_error_m == 0
    assert result.site_radius_m == pytest.approx(0.048)


def test_a_picture_space_uncertainty_can_refuse_a_metric_match() -> None:
    auth, nominal, anchor = metric_photo((1.5, 1.5), 0)
    noisy = replace(nominal, noise=Noise(pixels=0.02))
    result = check(auth, lambda: auth, replace(anchor, tolerance_m=0.10), lambda: noisy, noisy.camera_sha256)
    assert result.reason == "PHOTO_ANCHOR_UNCERTAIN"
    assert result.reprojection_radius_px == pytest.approx(0.08)
