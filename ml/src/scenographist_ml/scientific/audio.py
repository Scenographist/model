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
    """Samples by which b is later than a, and the correlation of the part that both have there, without its mean."""
    first, second = np.asarray(a, dtype=np.float64), np.asarray(b, dtype=np.float64)
    if reach > min(len(first), len(second)) // 2:
        raise ValueError("the signals would share too little")
    if np.ptp(first) == 0 or np.ptp(second) == 0:
        raise ValueError("silent or constant")
    first, second = first - first.mean(), second - second.mean()
    lags = np.arange(-reach, reach + 1)
    skip_a, skip_b = np.maximum(-lags, 0), np.maximum(lags, 0)
    size = np.minimum(len(first) - skip_a, len(second) - skip_b)
    products = correlate(second, first, method="fft")[np.abs(correlation_lags(len(second), len(first))) <= reach]

    def part(x: Array, skip: NDArray[np.int64]) -> tuple[Array, Array]:
        sums, squares = np.concatenate([[0], np.cumsum(x)]), np.concatenate([[0], np.cumsum(x**2)])
        total = sums[skip + size] - sums[skip]
        return total, squares[skip + size] - squares[skip] - total**2 / size

    (sum_a, around_a), (sum_b, around_b) = part(first, skip_a), part(second, skip_b)
    usable = (around_a > 1e-11 * np.sum(first**2)) & (around_b > 1e-11 * np.sum(second**2))
    if not usable.any():
        raise ValueError("silent or constant")
    likeness = np.full(len(lags), -np.inf)
    likeness[usable] = (products - sum_a * sum_b / size)[usable] / np.sqrt(around_a[usable] * around_b[usable])
    # The lowest of those that are equally good but for rounding.
    best = int(np.argmax(likeness >= likeness.max() - 1e-9))
    return int(lags[best]), float(likeness[best])


def drift(readings: ArrayLike) -> tuple[float, float, float]:
    """Parts per million, start and largest distance from the line, by an orthogonal solver instead of sums."""
    pairs = np.asarray(readings, dtype=np.int64)
    x, y = (pairs[:, 0] - pairs[0, 0]).astype(np.float64), (pairs[:, 1] - pairs[:, 0]).astype(np.float64)
    scale = x.max()
    (slope, start), *_ = np.linalg.lstsq(np.stack([x / scale, np.ones_like(x)], axis=1), y, rcond=None)
    return float(slope / scale * 1e6), float(start), float(np.abs(y - slope * x / scale - start).max())
