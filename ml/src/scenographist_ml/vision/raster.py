"""Straight lines along the axes in a greyscale drawing, by counting dark runs. No model, no guess."""

import numpy as np
from numpy.typing import NDArray

from ..errors import need

DARK = 128
MIN_LENGTH = 12
#: A wider stroke is a filled shape, not a line.
MAX_STROKE = 6
MAX_SEGMENTS = 2000
type Segment = tuple[tuple[float, float], tuple[float, float]]


def _runs(dark: NDArray[np.bool_]) -> list[tuple[int, int, int]]:
    """Row, first and one-past-last column of each long run."""
    padded = np.zeros((dark.shape[0], dark.shape[1] + 2), np.int8)
    padded[:, 1:-1] = dark
    step = np.diff(padded, axis=1)
    rows, starts = np.nonzero(step == 1)
    _, ends = np.nonzero(step == -1)
    long = ends - starts >= MIN_LENGTH
    need(int(long.sum()) <= MAX_SEGMENTS * MAX_STROKE, "IMAGE_TOO_BUSY", "too many lines to be a drawing")
    return [(int(r), int(a), int(b)) for r, a, b in zip(rows[long], starts[long], ends[long], strict=True)]


def _merge(runs: list[tuple[int, int, int]]) -> list[tuple[float, int, int]]:
    """Neighbouring rows with the same ends are one stroke. Its line is the middle of them."""
    open_: list[list[int]] = []
    done: list[list[int]] = []
    for row, a, b in runs:
        fits = [s for s in open_ if s[1] == row - 1 and abs(s[2] - a) <= 1 and abs(s[3] - b) <= 1]
        if fits:
            s = fits[0]
            s[1], s[2], s[3] = row, min(s[2], a), max(s[3], b)
        else:
            open_.append([row, row, a, b])
        done += [s for s in open_ if s[1] < row - 1]
        open_ = [s for s in open_ if s[1] >= row - 1]
    return [((s[0] + s[1] + 1) / 2, s[2], s[3]) for s in done + open_ if s[1] - s[0] < MAX_STROKE]


def find_segments(image: NDArray[np.uint8]) -> list[Segment]:
    """Ends in pixels from the top left corner of the image, where pixel n covers n to n + 1."""
    dark = image < DARK
    out: list[Segment] = [((float(a), y), (float(b), y)) for y, a, b in _merge(_runs(dark))]
    out += [((x, float(a)), (x, float(b))) for x, a, b in _merge(_runs(dark.T))]
    need(len(out) <= MAX_SEGMENTS, "IMAGE_TOO_BUSY", "too many lines to be a drawing")
    return sorted(out)
