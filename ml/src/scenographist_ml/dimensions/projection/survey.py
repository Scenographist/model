"""How a drawing lies on the floor, from two measured controls and at least one independent checkpoint.

The same similarity as the product's `shared/lens/experience/venue-calibration.ts`, with three additions: a sheet that was scanned
from its back, more than one checkpoint, and an error that grows with the distance from the controls.
"""

import math
from collections.abc import Sequence
from dataclasses import dataclass
from typing import Literal

from ...errors import need
from .chain import Region, Rigid

type Flat = tuple[float, float]


@dataclass(frozen=True, slots=True)
class Mark:
    id: str
    drawing: Flat
    #: Metres on the site's floor.
    site: Flat


@dataclass(frozen=True, slots=True)
class Survey:
    """`step` is None unless every checkpoint fits. The residuals say which did."""

    step: Rigid | None
    status: Literal["within-tolerance", "rejected", "mirrored"]
    #: Checkpoint to metres between where it is and where the controls put it.
    residuals: dict[str, float]


def survey(
    name: str, source: str, target: str, controls: tuple[Mark, Mark], checks: Sequence[Mark], *, tolerance: float, error: float,
    input: str, mirrored: bool = False, regions: tuple[Region, ...] = (), purposes: tuple[str, ...] = (),
) -> Survey:  # fmt: skip
    """`error` is how far off a measured mark may be, in metres. Conflicting checkpoints reject the drawing: none of them is dropped."""
    marks = [*controls, *checks]
    need(len({m.id for m in marks}) == len(marks) and checks, "CHECKPOINT_MISSING", "a checkpoint of its own, besides the two controls")
    need(all(math.isfinite(v) for m in marks for v in (*m.drawing, *m.site, tolerance, error)), "NUMBER_REFUSED", "not a number")
    need(tolerance > 0 and error >= 0, "TOLERANCE_REFUSED", "a tolerance is more than nothing")
    u, v = controls
    long, there = math.dist(u.drawing, v.drawing), math.dist(u.site, v.site)
    need(long > 1e-6 and there > 1e-6, "CONTROLS_REFUSED", "the controls mark one place")

    def fitted(flip: bool) -> tuple[Rigid, dict[str, float]]:
        side = -1.0 if flip else 1.0
        px, py = v.drawing[0] - u.drawing[0], (v.drawing[1] - u.drawing[1]) * side
        sx, sy = v.site[0] - u.site[0], v.site[1] - u.site[1]
        cos, sin = (px * sx + py * sy) / (long * there), (px * sy - py * sx) / (long * there)
        norm = math.hypot(cos, sin)
        cos, sin, scale = cos / norm, sin / norm, there / long
        axes = ((cos, sin), (-sin * side, cos * side))
        origin = tuple(u.site[k] - scale * (axes[0][k] * u.drawing[0] + axes[1][k] * u.drawing[1]) for k in (0, 1))
        step = Rigid(name, source, target, axes, scale, origin, input, error, (u.drawing, v.drawing), regions, (0.0, 0.0), purposes)
        off = {}
        for c in checks:
            at = [origin[k] + scale * (axes[0][k] * c.drawing[0] + axes[1][k] * c.drawing[1]) for k in (0, 1)]
            off[c.id] = math.dist(at, c.site)
        return step, off

    for c in checks:
        across = (v.drawing[0] - u.drawing[0]) * (c.drawing[1] - u.drawing[1]) - (v.drawing[1] - u.drawing[1]) * (c.drawing[0] - u.drawing[0])
        # On the line of the controls a mirrored sheet looks like a true one.
        need(abs(across) / long > 1e-6 * long, "CHECKPOINT_ON_THE_LINE", f"{c.id} can't tell a mirrored drawing from a true one")
    step, off = fitted(mirrored)
    if max(off.values()) <= tolerance:
        return Survey(step, "within-tolerance", off)
    # Said, and never repaired: whoever has the sheet can look at it.
    other = max(fitted(not mirrored)[1].values()) <= tolerance
    return Survey(None, "mirrored" if other else "rejected", off)
