"""Which region of one picture is which region of another. The numbers of the two sides mean nothing to each other here."""

from collections.abc import Mapping
from dataclasses import dataclass, replace
from typing import Literal

import numpy as np

from .match import N, carry
from .views import Array, View

#: A region is compared from this many pixels on that must be visible in the other picture.
LEAST = 24
#: Part of those that has to land in one region, and how much more than in the next one.
SHARE, LEAD = 0.6, 2.0
#: Mean colours nearer than this are the same colour.
SAME_COLOUR = 0.02


@dataclass(frozen=True, slots=True)
class Pair:
    region: int
    state: Literal["matched", "ambiguous", "not-visible"]
    other: int | None
    #: How many visible places were compared, and which part of them landed in the best region.
    compared: int
    share: float


def _grid(v: View, step: int) -> Array:
    y, x = np.mgrid[step // 2 : v.height : step, step // 2 : v.width : step]
    return np.stack([x.ravel() + 0.5, y.ravel() + 0.5], -1)


def _table(a: View, b: View, step: int) -> tuple[Array, Array]:
    """Rows: regions of `a`. Columns: regions of `b` that show a surface where the place has to be."""
    # Every region is one object for the comparison of depths, so that the numbers of `b` can't help or harm.
    alone = replace(b, object=np.where(b.object > 0, 1, 0), surfaces={1: "opaque"}, names={1: ""})
    masked = replace(a, object=np.where(a.object > 0, 1, 0), surfaces={1: "opaque"}, names={1: ""})
    pixel = _grid(a, step)
    c = carry(masked, alone, pixel)
    seen = c.state == N["seen"]
    at, to = pixel[seen].astype(int), np.floor(c.landed.pixel[seen]).astype(int)
    mine, theirs = a.object[at[:, 1], at[:, 0]], b.object[to[:, 1], to[:, 0]]
    table = np.zeros((int(a.object.max()) + 1, int(b.object.max()) + 1), int)
    np.add.at(table, (mine, theirs), 1)
    return table, np.unique(a.object[a.object > 0])


def by_geometry(a: View, b: View, step: int = 2) -> dict[int, Pair]:
    """A match has to hold in both directions and by a clear lead. Otherwise it is ambiguous, and nobody is chosen."""
    there, regions = _table(a, b, step)
    back, _ = _table(b, a, step)
    out = {}
    for i in regions:
        row = there[i]
        compared = int(row.sum())
        order = np.argsort(-row, kind="stable")
        best, share = int(order[0]), float(row.max() / compared) if compared else 0.0
        if compared < LEAST:
            out[int(i)] = Pair(int(i), "not-visible", None, compared, round(share, 6))
            continue
        second = int(row[order[1]]) if len(order) > 1 else 0
        mutual = back[best].sum() >= LEAST and int(back[best].argmax()) == i
        clear = best > 0 and share >= SHARE and row[best] >= LEAD * second and mutual
        out[int(i)] = Pair(int(i), "matched" if clear else "ambiguous", best if clear else None, compared, round(share, 6))
    return out


def colours(rgb: Array, regions: Array) -> dict[int, Array]:
    return {int(i): rgb[regions == i].astype(float).mean(0) for i in np.unique(regions[regions > 0])}


def by_colour(a: Mapping[int, Array], b: Mapping[int, Array], *, careful: bool = True) -> dict[int, Pair]:
    """The plain comparison: the region with the nearest mean colour. When `careful`, two that are as near are ambiguous."""
    out = {}
    for i, mean in a.items():
        off = sorted((float(np.abs(mean - m).max()), k) for k, m in b.items())
        close = [k for d, k in off if d <= off[0][0] + SAME_COLOUR]
        if off[0][0] > SAME_COLOUR and careful:
            out[i] = Pair(i, "not-visible", None, 0, 0.0)
        elif len(close) > 1 and careful:
            out[i] = Pair(i, "ambiguous", None, 0, 0.0)
        else:
            out[i] = Pair(i, "matched", off[0][1], 0, 1.0)
    return out
