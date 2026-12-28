"""Where a point of a flat plan is in the scene, from places that a person paired, with how uncertain that is.

A plan seen from above has x to the right and z down, so page and scene differ by a turn, one scale and a shift.
At least three pairs shape the fit and one more tests it. A drawing in a mirror fits well too, and is refused.
"""

import math
from collections.abc import Sequence
from dataclasses import dataclass
from typing import Any

import numpy as np
from numpy.typing import NDArray

from ..canonical import Json, digest_of
from ..errors import Refusal, need
from .observe import Observation, Source

type Floats = NDArray[np.float64]
SIGMAS = 3.0
MAX_PAIRS = 200


@dataclass(frozen=True, slots=True)
class Pair:
    """One point of the page and the measured place on the floor, x and z in metres, that a person says it shows."""

    page: tuple[float, float]
    #: In units of the page.
    page_sigma: float
    floor: tuple[float, float]
    #: How well the place was measured, in metres.
    floor_sigma: float


@dataclass(frozen=True, slots=True)
class Placed:
    x: float
    z: float
    #: Standard deviation along the direction in which it is largest, in metres.
    sigma: float


@dataclass(frozen=True, slots=True)
class PageTransform:
    """x = a·u - b·v + e and z = b·u + a·v + f, for a point (u, v) of one page and one revision of a scene."""

    source_sha256: str
    page: int
    scene_sha256: str
    a: float
    b: float
    e: float
    f: float
    covariance: tuple[tuple[float, ...], ...]
    #: Corners of the area between the pairs. Outside of it nothing was checked.
    area: tuple[tuple[float, float], ...]
    #: Largest distance of a held-back pair from its place, in metres.
    worst_check: float

    @property
    def metres_per_unit(self) -> float:
        return math.hypot(self.a, self.b)

    @property
    def turned_degrees(self) -> float:
        return math.degrees(math.atan2(self.b, self.a))

    def to_json(self) -> dict[str, Json]:
        return {
            "sourceSha256": self.source_sha256, "page": self.page, "sceneSha256": self.scene_sha256,
            "matrix": [self.a, self.b, self.e, self.f], "covariance": [list(r) for r in self.covariance],
            "area": [list(p) for p in self.area], "worstCheckMetres": self.worst_check, "authoritative": False,
        }  # fmt: skip

    def digest(self) -> str:
        return digest_of(self.to_json())

    def place(self, point: tuple[float, float], sigma: float) -> Placed:
        need(all(math.isfinite(v) for v in (*point, sigma)) and sigma >= 0, "POINT_REFUSED", "a point or its uncertainty")
        need(_inside(self.area, point), "OUTSIDE_CALIBRATED_AREA", "nobody checked the drawing there")
        j = _rows(np.array([point]))
        spread = j @ np.array(self.covariance) @ j.T + np.eye(2) * (self.metres_per_unit * sigma) ** 2
        x, z = (float(v) for v in j @ np.array([self.a, self.b, self.e, self.f]))
        return Placed(x, z, math.sqrt(float(np.linalg.eigvalsh(spread)[-1])))

    def place_line(self, o: Observation) -> tuple[Placed, ...]:
        """The ends of an observation, if it is from the page that this transform was made for."""
        need((o.source.sha256, o.source.page) == (self.source_sha256, self.page), "SOURCE_MISMATCH", "an observation of another page")
        return tuple(self.place(p, o.sigma) for p in o.points)


def _rows(points: Floats) -> Floats:
    """Two rows for each point, for the parameters a, b, e and f."""
    u, v, one, no = points[:, 0], points[:, 1], np.ones(len(points)), np.zeros(len(points))
    return np.stack([np.stack([u, -v, one, no], 1), np.stack([v, u, no, one], 1)], 1).reshape(-1, 4)


def _cross(o: tuple[float, float], a: tuple[float, float], b: tuple[float, float]) -> float:
    return (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0])


def _hull(points: Sequence[tuple[float, float]]) -> tuple[tuple[float, float], ...]:
    def half(ordered: Sequence[tuple[float, float]]) -> list[tuple[float, float]]:
        out: list[tuple[float, float]] = []
        for p in ordered:
            while len(out) >= 2 and _cross(out[-2], out[-1], p) <= 0:
                out.pop()
            out.append(p)
        return out[:-1]

    ordered = sorted(set(points))
    return tuple(half(ordered) + half(ordered[::-1]))


def _inside(hull: Sequence[tuple[float, float]], p: tuple[float, float]) -> bool:
    return len(hull) >= 3 and all(_cross(a, hull[(i + 1) % len(hull)], p) >= -1e-9 for i, a in enumerate(hull))


def _fit(page: Floats, floor: Floats, sigma: Floats) -> tuple[Floats, Floats, float]:
    """Parameters, their covariance, and the weighted sum of squares."""
    a, w = _rows(page), np.repeat(1 / sigma, 2)
    rows, wanted = a * w[:, None], floor.reshape(-1) * w
    # Around the middle and scaled to one, so that the numbers of a big page do not spoil the solution.
    size = np.abs(rows).max(0)
    q, r = np.linalg.qr(rows / size)
    if float(np.abs(np.diag(r)).min()) < 1e-9:
        raise Refusal("DEGENERATE_PAIRS", "the pairs do not determine a transform")
    inverse = np.linalg.inv(r)
    found = (inverse @ (q.T @ wanted)) / size
    return found, (inverse @ inverse.T) / np.outer(size, size), float((a @ found - floor.reshape(-1)) * w @ ((a @ found - floor.reshape(-1)) * w))


def align(source: Source, scene_sha256: str, fit: Sequence[Pair], checks: Sequence[Pair]) -> PageTransform:
    need(source.view == "plan", "NOT_A_PLAN", "only a plan shows the floor without distortion")
    need(len(fit) >= 3 and len(checks) >= 1, "TOO_FEW_PAIRS", "three pairs for the fit and one to test it")
    every = [*fit, *checks]
    need(len(every) <= MAX_PAIRS, "TOO_MANY_PAIRS", f"over {MAX_PAIRS}")
    fine = all(math.isfinite(v) for p in every for v in (*p.page, *p.floor, p.page_sigma, p.floor_sigma))
    need(fine and all(p.page_sigma > 0 and p.floor_sigma > 0 for p in every), "PAIR_REFUSED", "a pair needs finite places and uncertainties")
    need(len({p.page for p in every}) == len(every) == len({p.floor for p in every}), "DUPLICATE_PAIR", "one point twice")
    at, to = np.array([p.page for p in fit]), np.array([p.floor for p in fit])
    # Points on one line fit a drawing and its mirror image equally well.
    spread = np.linalg.svd(at - at.mean(0), compute_uv=False)
    need(spread[-1] > 1e-3 * spread[0], "DEGENERATE_PAIRS", "the pairs are on one line")
    sizes = np.array([(p.page_sigma, p.floor_sigma) for p in fit])
    rough, _, _ = _fit(at, to, np.ones(len(fit)))
    sigma = np.hypot(sizes[:, 0] * math.hypot(rough[0], rough[1]), sizes[:, 1])
    found, covariance, off = _fit(at, to, sigma)
    _, _, off_mirrored = _fit(at * [1, -1], to, sigma)
    need(off <= off_mirrored, "MIRRORED", "the drawing fits better in a mirror")
    a, b, e, f = (float(v) for v in found)
    need(math.hypot(a, b) > 0, "DEGENERATE_PAIRS", "a scale of zero")
    rows: tuple[tuple[float, ...], ...] = tuple(tuple(float(v) for v in r) for r in covariance)
    whole: Any = PageTransform(source.sha256, source.page, scene_sha256, a, b, e, f, rows, _hull([p.page for p in every]), 0.0)
    worst = 0.0
    for p in every:
        got = whole.place(p.page, p.page_sigma)
        away = math.dist((got.x, got.z), p.floor)
        need(away <= SIGMAS * math.hypot(got.sigma, p.floor_sigma), "RESIDUAL_TOO_LARGE", "a pair does not fit with the others")
        worst = max(worst, away) if p in checks else worst
    return PageTransform(source.sha256, source.page, scene_sha256, a, b, e, f, rows, whole.area, worst)
