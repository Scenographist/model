"""How far two pictures of one scene revision differ, and where. Refuses pictures of different things."""

from dataclasses import dataclass

import numpy as np
from numpy.typing import NDArray

from ..errors import need

WINDOW = 8


@dataclass(frozen=True, slots=True)
class Picture:
    """A viewport picture or a render, with what it shows. Without that, a difference means nothing."""

    scene_sha256: str
    revision: int
    camera: str
    #: Digest of whatever drew it.
    renderer_sha256: str
    pixels: NDArray[np.uint8]


@dataclass(frozen=True, slots=True)
class Difference:
    #: 1 for equal pictures. Mean over windows of the structural similarity of Wang et al. (2004).
    similarity: float
    #: Share of pixels that differ by more than 16 of 255 steps.
    changed: float
    #: Box around them: left, top, right, bottom. None when nothing changed.
    region: tuple[int, int, int, int] | None


def _window_mean(a: NDArray[np.float64]) -> NDArray[np.float64]:
    """Mean of every window, from running sums."""
    s = np.zeros((a.shape[0] + 1, a.shape[1] + 1))
    s[1:, 1:] = a.cumsum(0).cumsum(1)
    w = WINDOW
    out: NDArray[np.float64] = (s[w:, w:] - s[:-w, w:] - s[w:, :-w] + s[:-w, :-w]) / w**2
    return out


def compare(a: Picture, b: Picture) -> Difference:
    same = (a.scene_sha256, a.revision, a.camera) == (b.scene_sha256, b.revision, b.camera)
    need(same, "DIFFERENT_SUBJECT", "the pictures do not show one camera of one scene revision")
    need(a.pixels.shape == b.pixels.shape and a.pixels.ndim == 2, "DIFFERENT_SIZE", "the pictures differ in size")
    need(min(a.pixels.shape) >= WINDOW, "IMAGE_TOO_SMALL", f"a side is under {WINDOW} pixels")
    x, y = a.pixels.astype(np.float64), b.pixels.astype(np.float64)
    mx, my = _window_mean(x), _window_mean(y)
    vx, vy, cov = _window_mean(x * x) - mx**2, _window_mean(y * y) - my**2, _window_mean(x * y) - mx * my
    c1, c2 = (0.01 * 255) ** 2, (0.03 * 255) ** 2
    ssim = ((2 * mx * my + c1) * (2 * cov + c2)) / ((mx**2 + my**2 + c1) * (vx + vy + c2))
    changed = np.abs(x - y) > 16
    rows, columns = np.nonzero(changed)
    region = (int(columns.min()), int(rows.min()), int(columns.max()) + 1, int(rows.max()) + 1) if rows.size else None
    return Difference(float(ssim.mean()), float(changed.mean()), region)
