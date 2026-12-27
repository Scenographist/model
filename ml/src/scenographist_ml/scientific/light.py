"""Direct light from point sources with shadows, and from an evenly bright disc."""

from __future__ import annotations

import numpy as np
from numpy.typing import ArrayLike, NDArray

from .checked import Array, Refused, Result, numbers

#: As in the product's `light.direct@1`: what is this near to either end of the ray is the surface itself or the lamp.
END_M = 1e-6
#: Farthest coordinate, metres.
FARTHEST_M = 1e9

ASSUMPTIONS = (
    "point sources that send the same intensity in every direction",
    "no reflected light, no beam shape, no lens, no measured fixture data",
    "solid objects block all light; edges are sharp",
)


def blocked(points: Array, directions: Array, reach: Array, triangles: Array) -> NDArray[np.bool_]:
    """Whether a triangle crosses each ray strictly between its ends, seen from either side.

    After Woop, Benthin and Wald (2013): the ray is turned into the z axis, and the signs of three areas decide. Two
    triangles that share an edge work out the same area with opposite signs, so no ray slips between them.
    """
    out = np.zeros(len(points), dtype=np.bool_)
    rows = np.arange(len(points))
    z = np.argmax(np.abs(directions), axis=1)
    x, y = (z + 1) % 3, (z + 2) % 3
    along = directions[rows, z]
    lean_x, lean_y = directions[rows, x] / along, directions[rows, y] / along
    for triangle in triangles:
        flat = []
        for corner in triangle:
            to = corner - points
            depth = to[rows, z]
            flat.append((to[rows, x] - lean_x * depth, to[rows, y] - lean_y * depth, depth / along))
        (ax, ay, az), (bx, by, bz), (cx, cy, cz) = flat
        u, v, w = cx * by - cy * bx, ax * cy - ay * cx, bx * ay - by * ax
        area = u + v + w
        inside = ((u >= 0) & (v >= 0) & (w >= 0)) | ((u <= 0) & (v <= 0) & (w <= 0))
        with np.errstate(divide="ignore", invalid="ignore"):
            t = (u * az + v * bz + w * cz) / area
        out |= inside & (area != 0) & (t > END_M) & (t < reach - END_M)
    return out


def illuminance(points: ArrayLike, normals: ArrayLike, lights: ArrayLike, intensities: ArrayLike, triangles: ArrayLike) -> Result:
    """Lux at each point from each light: I·cosθ / d². Metres and candela. A surface facing away gets 0."""
    p = numbers("points", points, (None, 3))
    n = numbers("normals", normals, (len(p), 3))
    at = numbers("lights", lights, (None, 3))
    cd = numbers("intensities", intensities, (len(at),), at_least=0)
    solid = numbers("triangles", triangles, (None, 3, 3))
    if any(x.size and np.abs(x).max() > FARTHEST_M for x in (p, at, solid)):
        raise Refused("OUT_OF_RANGE", f"a position is farther out than {FARTHEST_M:g} m")
    length = np.linalg.norm(n, axis=1)
    if not (length > 0).all():
        raise Refused("NO_DIRECTION", "a normal has length 0")
    n = n / length[:, None]
    lux = np.zeros((len(p), len(at)))
    for k, light in enumerate(at):
        to = light - p
        d = np.linalg.norm(to, axis=1)
        if not (d > END_M).all():
            raise Refused("SINGULAR", f"light {k} is on a point")
        direction = to / d[:, None]
        cosine = np.einsum("ij,ij->i", direction, n)
        seen = (cosine > 0) & np.logical_not(blocked(p, direction, d, solid))
        lux[:, k] = np.where(seen, cd[k] * cosine / d**2, 0.0)
    return Result(lux, "lx", ASSUMPTIONS)


def disc_illuminance(luminance: float, radius: float, distance: float) -> float:
    """On the axis of an evenly bright disc, facing it: πL·R² / (R² + d²)."""
    given = (("luminance", luminance), ("radius", radius), ("distance", distance))
    bright, r, d = (float(numbers(name, x, (), above=0)) for name, x in given)
    return np.pi * bright * r**2 / (r**2 + d**2)


def disc_by_rings(luminance: float, radius: float, distance: float, rings: int) -> float:
    """The same disc as rings of small sources, by the midpoint rule. The error falls with the square of the ring width."""
    disc_illuminance(luminance, radius, distance)
    if rings < 1:
        raise Refused("OUT_OF_RANGE", "at least one ring is needed")
    width = radius / rings
    rho = (np.arange(rings) + 0.5) * width
    # Each ring: its area, the cosine at both ends, over the squared distance.
    return float(np.sum(luminance * 2 * np.pi * rho * width * distance**2 / (distance**2 + rho**2) ** 2))
