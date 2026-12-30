"""Check one independently measured site anchor against an admitted metric image."""

import math
from collections.abc import Callable
from dataclasses import dataclass

import numpy as np

from ...errors import need
from ...vision.correspondence.geometry import Points, index, to_view, to_world
from ...vision.correspondence.views import View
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
            reason = None
            if reprojected.depth[0] <= view.near or not math.isfinite(projection) or metric > anchor.tolerance_m or projection > anchor.tolerance_px:
                reason = "PHOTO_ANCHOR_CONFLICT"
            result = AnchorCheck(reason, metric, projection if math.isfinite(projection) else None, anchor.camera_sha256, anchor.independent_witness)
    need(live_camera() == anchor.camera_sha256 and expected == rights(), "STALE_VIEW", "the image or its rights changed before release")
    return result
