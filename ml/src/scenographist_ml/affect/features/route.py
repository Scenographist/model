"""Authored route opportunities, independent of anyone's observed movement."""

import math

from ...dimensions.projection.route import Branch
from ...errors import need
from ..schema import ExposureContext
from ..schema.wire import choice, fields, items, token
from .contract import Reading, Source, error_band, observed, point, scalar, unknown


def route(
    raw: object,
    source: Source,
    context: ExposureContext,
    *,
    duration_s: float,
) -> dict[str, Reading]:
    data = fields(raw, "cornersM cornerErrorM transition interactions")
    opportunities = data["interactions"]
    out: dict[str, Reading] = {}
    if opportunities is not None:
        ids = set()
        for raw_interaction in items(opportunities, 0, 128):
            entry = fields(raw_interaction, "id kind")
            item = token(entry["id"])
            need(item not in ids, "FEATURE_SHAPE", "an interaction was listed twice")
            ids.add(item)
            choice(entry["kind"], ("pause", "branch", "touch", "trigger", "observe", "exit"))
        out["interactionOpportunities"] = observed(len(ids), "authored-station-opportunities")
    if data["cornersM"] is not None:
        corners = tuple(point(row) for row in items(data["cornersM"], 2, 512))
        error = data["cornerErrorM"]
        bound = None if error is None else scalar(error, 0, 1000)
        if source.calibration_sha256 is None:
            out["routeDistance"] = out["plannedPace"] = unknown("uncalibrated")
        else:
            branch = Branch(context.route_id, "route-station", str(source.frame), corners, source.artifact_sha256, bound or 0)
            uncertainty = None if bound is None else 2 * (len(corners) - 1) * bound
            out["routeDistance"] = observed(branch.length, "calibrated-route-polyline", error_band(branch.length, uncertainty))
            speed = branch.length / duration_s
            speed_error = None if uncertainty is None else uncertainty / duration_s
            out["plannedPace"] = observed(speed, "route-length-over-exposure-duration", error_band(speed, speed_error))
    if data["transition"] is not None:
        marks = tuple(point(row) for row in items(data["transition"], 3, 3))
        if source.calibration_sha256 is None:
            out["transitionAngle"] = unknown("uncalibrated")
        else:
            a, at, b = marks
            incoming = tuple(y - x for x, y in zip(a, at, strict=True))
            outgoing = tuple(y - x for x, y in zip(at, b, strict=True))
            denom = math.hypot(*incoming) * math.hypot(*outgoing)
            need(denom > 1e-12, "FEATURE_RANGE", "transition legs must have nonzero length")
            cosine = math.sumprod(incoming, outgoing) / denom
            out["transitionAngle"] = observed(math.degrees(math.acos(max(-1.0, min(1.0, cosine)))), "route-turn-angle")
    return out
