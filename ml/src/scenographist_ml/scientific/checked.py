"""Inputs that are refused, and results that say what they rest on."""

from __future__ import annotations

from dataclasses import dataclass

import numpy as np
from numpy.typing import ArrayLike, NDArray

Array = NDArray[np.float64]


class Refused(ValueError):
    """No result. `code` is stable, the message is for people."""

    def __init__(self, code: str, message: str) -> None:
        super().__init__(f"{code}: {message}")
        self.code = code


@dataclass(frozen=True)
class Result:
    value: Array
    unit: str
    assumptions: tuple[str, ...]
    #: What the numbers may be used for. The same for every result of this package.
    use: str = "planning estimate; not a photometric, acoustic, structural, electrical or safety calculation"


def numbers(name: str, value: ArrayLike, shape: tuple[int | None, ...], *, above: float | None = None, at_least: float | None = None) -> Array:
    """A finite float64 array of the given shape, where None allows any length."""
    try:
        array = np.asarray(value, dtype=np.float64)
    except (TypeError, ValueError) as error:
        raise Refused("NOT_NUMBERS", f"{name} is not an array of numbers") from error
    if array.ndim != len(shape) or any(want is not None and got != want for got, want in zip(array.shape, shape, strict=True)):
        raise Refused("WRONG_SHAPE", f"{name} has shape {array.shape}, not {shape}")
    if not np.isfinite(array).all():
        raise Refused("NOT_FINITE", f"{name} has a value that is not finite")
    if above is not None and not (array > above).all():
        raise Refused("OUT_OF_RANGE", f"{name} has to be above {above}")
    if at_least is not None and not (array >= at_least).all():
        raise Refused("OUT_OF_RANGE", f"{name} has to be at least {at_least}")
    return array
