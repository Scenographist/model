"""From a pixel to the world and into another picture, with what is known about the error. Many pixels at once."""

from dataclasses import dataclass

import numpy as np

from .views import Array, View


@dataclass(frozen=True)
class Points:
    """Places in the world with their covariance, both in metres. `known` says which ones are there at all."""

    at: Array
    covariance: Array
    known: Array


@dataclass(frozen=True)
class Landed:
    """Where places come out in a picture. `depth` of 0 or less is behind the camera."""

    pixel: Array
    covariance: Array
    depth: Array
    depth_deviation: Array


def index(v: View, pixel: Array) -> tuple[Array, Array, Array]:
    """Row, column, and whether the place is in the picture."""
    whole = np.floor(np.where(np.isfinite(pixel), pixel, -1)).astype(int)
    inside = (whole[:, 0] >= 0) & (whole[:, 0] < v.width) & (whole[:, 1] >= 0) & (whole[:, 1] < v.height)
    return np.where(inside, whole[:, 1], 0), np.where(inside, whole[:, 0], 0), inside


def _cross(a: Array) -> Array:
    x, y, z, o = a[:, 0], a[:, 1], a[:, 2], np.zeros(len(a))
    return np.stack([np.stack([o, -z, y], -1), np.stack([z, o, -x], -1), np.stack([-y, x, o], -1)], 1)


def _camera(v: View, offset: Array) -> Array:
    """What an unsure camera adds to the covariance of a place that lies `offset` away from it, in world axes."""
    lever, n = _cross(offset), v.noise
    out: Array = n.camera_metres**2 * np.eye(3) + n.camera_radians**2 * lever @ np.swapaxes(lever, 1, 2)
    return out


def to_world(v: View, pixel: Array) -> Points:
    """Columns and rows, counted from the corner of the picture. The middle of the first pixel is (0.5, 0.5)."""
    f, cx, cy = v.lens
    rows, columns, known = index(v, pixel)
    if v.depth is None:
        return Points(np.full((len(pixel), 3), np.nan), np.full((len(pixel), 3, 3), np.nan), np.zeros(len(pixel), bool))
    d = v.depth[rows, columns]
    known = known & (d > 0)
    way = np.stack([(pixel[:, 0] - cx) / f, (cy - pixel[:, 1]) / f, -np.ones(len(pixel))], -1) @ v.turn.T
    deviation = np.hypot(v.noise.depth_metres, v.noise.depth_share * d)
    across = (d * v.noise.pixels / f) ** 2
    covariance = deviation[:, None, None] ** 2 * way[:, :, None] * way[:, None, :]
    covariance = covariance + across[:, None, None] * (v.turn[:, :2] @ v.turn[:, :2].T) + _camera(v, d[:, None] * way)
    return Points(np.where(known[:, None], v.place + d[:, None] * way, np.nan), covariance, known)


def to_view(v: View, p: Points) -> Landed:
    f, cx, cy = v.lens
    offset = np.where(p.known[:, None], p.at - v.place, 1.0)
    q = offset @ v.turn
    depth = np.where(p.known, -q[:, 2], 0.0)
    z = np.where(depth > 0, depth, np.nan)
    o = np.zeros(len(z))
    slope = np.stack([np.stack([f / z, o, f * q[:, 0] / z**2], -1), np.stack([o, -f / z, -f * q[:, 1] / z**2], -1)], 1)
    inside = v.turn.T @ (p.covariance + _camera(v, offset)) @ v.turn
    pixel = np.stack([cx + f * q[:, 0] / z, cy - f * q[:, 1] / z], -1)
    return Landed(pixel, slope @ inside @ np.swapaxes(slope, 1, 2), depth, np.sqrt(np.maximum(inside[:, 2, 2], 0)))
