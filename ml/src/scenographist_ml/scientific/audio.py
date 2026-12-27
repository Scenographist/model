"""Reference for signal level, offset and clock drift (#241). NumPy and SciPy in float64, written to be read."""

from __future__ import annotations

import numpy as np
from numpy.typing import ArrayLike, NDArray
from scipy.signal import correlate, correlation_lags

Array = NDArray[np.float64]


def level(x: ArrayLike) -> tuple[float | None, float | None]:
    """Peak and root mean square in decibels of full scale. None is silence."""
    a = np.abs(np.asarray(x, dtype=np.float64))
    if not a.size or not np.isfinite(a).all():
        raise ValueError("needs finite samples")
    if not a.any():
        return None, None
    return float(20 * np.log10(a.max())), float(20 * np.log10(np.sqrt(np.mean(a**2))))


def offset(a: ArrayLike, b: ArrayLike, reach: int) -> tuple[int, float]:
    """Samples by which b is later than a, by Fourier transform, and how alike they are there."""
    first, second = np.asarray(a, dtype=np.float64), np.asarray(b, dtype=np.float64)
    whole = np.sqrt(np.sum(first**2) * np.sum(second**2))
    if whole == 0:
        raise ValueError("silence")
    found = correlate(second, first, method="fft")
    lags = correlation_lags(len(second), len(first))
    inside = np.abs(lags) <= reach
    best = int(np.argmax(found[inside]))
    return int(lags[inside][best]), float(found[inside][best] / whole)


def drift(readings: ArrayLike) -> tuple[float, float, float]:
    """Parts per million, start and largest distance from the line, by an orthogonal solver instead of sums."""
    pairs = np.asarray(readings, dtype=np.int64)
    x, y = (pairs[:, 0] - pairs[0, 0]).astype(np.float64), (pairs[:, 1] - pairs[:, 0]).astype(np.float64)
    scale = x.max()
    (slope, start), *_ = np.linalg.lstsq(np.stack([x / scale, np.ones_like(x)], axis=1), y, rcond=None)
    return float(slope / scale * 1e6), float(start), float(np.abs(y - slope * x / scale - start).max())
