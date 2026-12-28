"""Central finite differences, written with NumPy only.

`torch.autograd.gradcheck` compares autograd with torch's own differences. This
module gives a second answer that shares no code with autograd.
"""

from collections.abc import Callable

import numpy as np
from numpy.typing import NDArray

type Array = NDArray[np.float64]


def numeric_gradient(f: Callable[[Array], float], at: Array, step: float = 1e-5) -> Array:
    """Error falls with step squared until rounding takes over, near 1e-5 for float64."""
    x = np.array(at, dtype=np.float64, copy=True)
    out = np.zeros_like(x)
    for i in np.ndindex(x.shape):
        keep = x[i]
        x[i] = keep + step
        high = f(x)
        x[i] = keep - step
        low = f(x)
        x[i] = keep
        out[i] = (high - low) / (2 * step)
    return out


def worst_relative_error(a: Array, b: Array) -> float:
    """Largest difference, relative to the larger value or to 1 where both are small."""
    if a.shape != b.shape:
        raise ValueError(f"{a.shape} and {b.shape} differ")
    return float(np.max(np.abs(a - b) / np.maximum(1.0, np.maximum(np.abs(a), np.abs(b))), initial=0.0))
