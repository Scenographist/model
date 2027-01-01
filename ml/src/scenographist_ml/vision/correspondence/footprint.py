"""Opt-in depth-edge guard for registered CPU correspondence."""

from collections.abc import Callable, Iterator
from dataclasses import replace

import numpy as np

from ...errors import need
from .changes import Changes
from .match import DEPTH_DEVIATIONS, DEPTH_LEAST, Carried, N, Witness, broken, carry, witness
from .views import Array, Right, View

TILE_QUERIES = 8192
SUPPORT = 0.25


def refine(target: View, baseline: Carried, *, support: float = SUPPORT) -> Carried:
    """Keep the original results except when a nearer owner has coherent pixel support."""
    need(len(baseline.state) <= TILE_QUERIES, "QUERY_BUDGET", "pass at most one footprint tile")
    selected = np.flatnonzero(baseline.edge & (baseline.state == N["seen"]))
    if target.depth is None or not len(selected):
        return baseline
    pixel = baseline.landed.pixel[selected]
    centre = np.floor(pixel - 0.5).astype(int)
    frac = pixel - (centre + 0.5)
    projected = baseline.landed.depth[selected]
    deviation = np.hypot(
        baseline.landed.depth_deviation[selected],
        np.hypot(target.noise.depth_metres, projected * target.noise.depth_share),
    )
    nearest = projected - (DEPTH_DEVIATIONS * deviation + DEPTH_LEAST)
    owners = np.zeros((4, len(selected)), dtype=target.object.dtype)
    weights = np.zeros((4, len(selected)))
    for k, (dx, dy) in enumerate(((0, 0), (1, 0), (0, 1), (1, 1))):
        x, y = centre[:, 0] + dx, centre[:, 1] + dy
        inside = (x >= 0) & (x < target.width) & (y >= 0) & (y < target.height)
        row, column = np.where(inside, y, 0), np.where(inside, x, 0)
        owner, depth = target.object[row, column], target.depth[row, column]
        use = inside & (owner != 0) & (owner != baseline.object[selected]) & (depth > 0) & (depth < nearest)
        owners[k] = np.where(use, owner, 0)
        weights[k] = np.where(use, (frac[:, 0] if dx else 1 - frac[:, 0]) * (frac[:, 1] if dy else 1 - frac[:, 1]), 0)
    ambiguous = np.zeros(len(selected), bool)
    for owner in owners:
        ambiguous |= (owner != 0) & (np.sum(np.where(owners == owner, weights, 0), axis=0) >= support)
    state = baseline.state.copy()
    state[selected[ambiguous]] = N["AT_AN_EDGE"]
    return replace(baseline, state=state, edge=baseline.edge & (state == N["seen"]))


def tiles(
    source: View,
    target: View,
    pixels: Array,
    changed: Changes | None = None,
    *,
    stop: Callable[[], None] = lambda: None,
    candidate: bool = True,
) -> Iterator[tuple[slice, Carried]]:
    """Produce bounded, ordered tiles for internal queries on already admitted views."""
    need(pixels.ndim == 2 and pixels.shape[1] == 2, "PIXEL_REFUSED", "supply pairs of pixel coordinates")
    for start in range(0, len(pixels), TILE_QUERIES):
        stop()
        part = slice(start, start + TILE_QUERIES)
        baseline = carry(source, target, pixels[part], changed)
        yield part, refine(target, baseline) if candidate else baseline


def checked_witness(
    source: View,
    target: View,
    column: float,
    row: float,
    *,
    rights: tuple[Right, Right],
    current: Callable[[], tuple[View, View]],
    changed: Changes | None = None,
) -> Witness:
    """Release a candidate witness with live rights and input identities checked at both ends."""
    need(source.purpose == target.purpose, "NOT_AUTHORIZED", "the views were admitted for different purposes")
    need(
        all(right(source.purpose) == view.grant for right, view in zip(rights, (source, target), strict=True)),
        "NOT_AUTHORIZED",
        "the views are outside current scope",
    )
    result = witness(source, target, column, row, changed)
    if result.body["outcome"] == "seen":
        one = carry(source, target, np.array([[column, row]]), changed)
        if refine(target, one).state[0] == N["AT_AN_EDGE"]:
            result = replace(
                result,
                body={
                    **result.body,
                    "outcome": "no-answer",
                    "reason": "AT_AN_EDGE",
                    "because": "a nearer object has coherent support in the projected pixel footprint",
                    "worldMetres": None,
                    "worldDeviationMetres": None,
                    "lands": None,
                },
            )
    live_source, live_target = current()
    live_scope = ((live_source.purpose, live_source.grant), (live_target.purpose, live_target.grant))
    original_scope = ((source.purpose, source.grant), (target.purpose, target.grant))
    need(
        live_scope == original_scope and broken(result, live_source, live_target, rights) is None,
        "STALE_WITNESS",
        "the views or their permissions changed",
    )
    return result
