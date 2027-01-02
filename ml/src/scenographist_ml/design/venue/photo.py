"""Check one independently measured site anchor against an admitted metric image."""

import math
from collections.abc import Callable
from dataclasses import dataclass

import numpy as np

from ...errors import need
from ...vision.correspondence.footprint import SUPPORT
from ...vision.correspondence.geometry import Points, index, to_view, to_world
from ...vision.correspondence.match import DEPTH_DEVIATIONS, DEPTH_LEAST
from ...vision.correspondence.views import Array, View
from .shell import Authorization, Rights, Source, _sha


@dataclass(frozen=True, slots=True)
class Anchor:
    source: Source
    camera_sha256: str | None
    pixel: tuple[float, float]
    independent_site_m: tuple[float, float, float]
    independent_witness: str
    object_id: int
    tolerance_m: float
    tolerance_px: float


@dataclass(frozen=True, slots=True)
class AnchorCheck:
    reason: str | None
    site_error_m: float | None = None
    reprojection_error_px: float | None = None
    camera_sha256: str | None = None
    independent_witness: str | None = None
    site_radius_m: float | None = None
    reprojection_radius_px: float | None = None


def _radius(covariance: Array) -> float | None:
    if not np.isfinite(covariance).all():
        return None
    widest = float(np.linalg.eigvalsh(covariance)[-1])
    radius = DEPTH_DEVIATIONS * math.sqrt(max(widest, 0.0))
    return radius if math.isfinite(radius) else None


def _edge(view: View, anchor: Anchor, depth: float, deviation: float) -> bool:
    """Check support for this fixed anchor in the four neighbouring pixel centres."""
    if view.depth is None:
        return True
    column, row = anchor.pixel
    x, y = math.floor(column - 0.5), math.floor(row - 0.5)
    u, v = column - (x + 0.5), row - (y + 0.5)
    noise = math.hypot(deviation, view.noise.depth_metres, view.noise.depth_share * depth)
    tolerance = DEPTH_DEVIATIONS * noise + DEPTH_LEAST
    disagrees = 0.0
    for cx, wx in ((x, 1 - u), (x + 1, u)):
        for cy, wy in ((y, 1 - v), (y + 1, v)):
            if not (0 <= cx < view.width and 0 <= cy < view.height):
                disagrees += wx * wy
                continue
            seen = float(view.depth[cy, cx])
            if view.object[cy, cx] != anchor.object_id or not math.isfinite(seen) or seen <= view.near or abs(seen - depth) > tolerance:
                disagrees += wx * wy
    return disagrees >= SUPPORT


def check(
    expected: Authorization,
    rights: Rights,
    anchor: Anchor,
    opened: Callable[[], View],
    live_camera: Callable[[], str],
) -> AnchorCheck:
    """Check corroboration only. The image never creates a dimension for the shell."""
    need(
        expected == rights() and _sha(expected.grant) and expected.purpose == "venue-reconstruction" and anchor.source in expected.sources
        and anchor.source.kind == "photo" and anchor.source.supported, "NOT_AUTHORIZED", "the image is outside current scope",
    )  # fmt: skip
    if anchor.camera_sha256 is None:
        return AnchorCheck("LENS_UNKNOWN")
    need(
        anchor.independent_witness and anchor.object_id > 0 and min(anchor.tolerance_m, anchor.tolerance_px) > 0
        and all(math.isfinite(v) for v in (*anchor.pixel, *anchor.independent_site_m, anchor.tolerance_m, anchor.tolerance_px)),
        "ANCHOR_REFUSED", "supply an independent object and finite anchor tolerances",
    )  # fmt: skip
    view = opened()
    need(
        (view.scene, view.revision, view.purpose, view.grant, view.sha256)
        == (expected.scene, expected.revision, expected.purpose, expected.grant, anchor.source.sha256),
        "STALE_VIEW",
        "the admitted view belongs to other evidence or scope",
    )
    need(view.camera_sha256() == anchor.camera_sha256, "STALE_VIEW", "the supplied lens is not the admitted lens")
    pixel = np.array([anchor.pixel])
    rows, cols, inside = index(view, pixel)
    actual = int(view.object[rows[0], cols[0]]) if inside[0] else 0
    if actual != anchor.object_id or view.surfaces.get(actual) != "opaque":
        result = AnchorCheck("ANCHOR_OCCLUDED_OR_UNIDENTIFIED")
    else:
        point = to_world(view, pixel)
        if not point.known[0]:
            result = AnchorCheck("DEPTH_MISSING")
        else:
            metric = math.dist(point.at[0], anchor.independent_site_m)
            independent = Points(np.array([anchor.independent_site_m]), np.zeros((1, 3, 3)), np.array([True]))
            reprojected = to_view(view, independent)
            projection = math.dist(reprojected.pixel[0], anchor.pixel)
            depth = float(reprojected.depth[0])
            if depth <= view.near or not math.isfinite(projection) or metric > anchor.tolerance_m or projection > anchor.tolerance_px:
                result = AnchorCheck(
                    "PHOTO_ANCHOR_CONFLICT", metric, projection if math.isfinite(projection) else None,
                    anchor.camera_sha256, anchor.independent_witness,
                )  # fmt: skip
            elif _edge(view, anchor, depth, float(reprojected.depth_deviation[0])):
                result = AnchorCheck("PHOTO_ANCHOR_EDGE")
            else:
                site_radius = _radius(point.covariance[0])
                image_radius = _radius(reprojected.covariance[0] + np.eye(2) * view.noise.pixels**2)
                fits = (
                    site_radius is not None and image_radius is not None
                    and metric + site_radius <= anchor.tolerance_m and projection + image_radius <= anchor.tolerance_px
                )  # fmt: skip
                result = AnchorCheck(
                    None if fits else "PHOTO_ANCHOR_UNCERTAIN", metric, projection, anchor.camera_sha256,
                    anchor.independent_witness, site_radius, image_radius,
                )  # fmt: skip
    need(live_camera() == anchor.camera_sha256 and expected == rights(), "STALE_VIEW", "the image or its rights changed before release")
    return result
