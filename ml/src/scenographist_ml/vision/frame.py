"""One frame for every point: the upright source image, origin top left, x right, y down.

The rules are those of `src/multimodal/frame.ts`. Both run `contracts/ml/vision/align-cases.v1.json`.
"""

import math
from collections.abc import Sequence
from dataclasses import dataclass
from typing import Literal

from ..errors import need

type Point = tuple[float, float]
#: Left, top, width, height, inside the box before it. With the origin at the bottom, top means from below.
type Box = tuple[float, float, float, float]
MAX_SIDE = 65_536
MAX_CROPS = 16


@dataclass(frozen=True, slots=True)
class Frame:
    #: Size of the stored image, before it is turned upright.
    width: int
    height: int
    origin: Literal["top-left", "bottom-left"] = "top-left"
    #: EXIF orientation, 1 to 8. 2, 4, 5 and 7 are mirrored.
    orientation: int = 1


def _check(frame: Frame, crops: Sequence[Box]) -> None:
    sides = all(type(v) is int and 1 <= v <= MAX_SIDE for v in (frame.width, frame.height))
    need(sides and frame.origin in ("top-left", "bottom-left"), "FRAME_REFUSED", "a size or origin")
    need(type(frame.orientation) is int and 1 <= frame.orientation <= 8, "FRAME_REFUSED", "an orientation")
    need(len(crops) <= MAX_CROPS, "CROP_REFUSED", "too many crops")
    width, height = float(frame.width), float(frame.height)
    for x, y, w, h in crops:
        need(all(math.isfinite(v) for v in (x, y, w, h)) and x >= 0 and y >= 0 and w > 0 and h > 0, "CROP_REFUSED", "a crop")
        need(x + w <= width + 1e-6 and y + h <= height + 1e-6, "CROP_REFUSED", "a crop leaves its image")
        width, height = w, h


def to_source(p: Point, frame: Frame, crops: Sequence[Box] = ()) -> Point:
    """From the innermost crop to the upright source image."""
    _check(frame, crops)
    inner = (crops[-1][2], crops[-1][3]) if crops else (float(frame.width), float(frame.height))
    x, y = p
    need(math.isfinite(x) and math.isfinite(y) and 0 <= x <= inner[0] and 0 <= y <= inner[1], "POINT_REFUSED", "outside of the crop")
    x, y = x + sum(c[0] for c in crops), y + sum(c[1] for c in crops)
    if frame.origin == "bottom-left":
        y = frame.height - y
    w, h = frame.width, frame.height
    return {1: (x, y), 2: (w - x, y), 3: (w - x, h - y), 4: (x, h - y), 5: (y, x), 6: (h - y, x), 7: (h - y, w - x), 8: (y, w - x)}[frame.orientation]
