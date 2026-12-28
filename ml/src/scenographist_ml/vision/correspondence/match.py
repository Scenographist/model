"""Where a pixel of one view is in another one: seen there, hidden, outside, or no answer with its reason.

Nothing here reads text out of a picture, proposes an edit or gives a size to anything without depth in metres.
"""

import math
from collections.abc import Mapping
from dataclasses import dataclass
from typing import Any, Literal

import numpy as np

from ...canonical import Json, digest_of
from ...errors import need
from .changes import Changes
from .geometry import Landed, Points, index, to_view, to_world
from .views import Array, Right, View

SCHEMA = "scenographist-model.visual-witness/v1"
#: Two degrees of freedom: a circle of this many deviations holds 95% of a normal distribution.
R95 = math.sqrt(-2 * math.log(0.05))
#: Deviations that a depth may differ, and the least in metres.
DEPTH_DEVIATIONS, DEPTH_LEAST = 4.0, 1e-4
#: No answer when the place is not known better than this many pixels of a picture 320 wide.
MAX_RADIUS = 24.0
#: The pixels that touch the one of a place are always looked at: a middle is up to 1.42 away. Below the second radius it is as good as exact.
REACH, EXACT_RADIUS = 1.42, 0.05

STATES = (
    "seen", "hidden", "outside", "gone",
    "NOTHING_THERE", "DEPTH_MISSING", "SURFACE_UNKNOWN", "MIRROR", "SEEN_THROUGH", "OTHER_SCENE", "OTHER_REVISION",
    "OBJECT_UNCLEAR", "OBJECT_RESHAPED",
    "TOO_UNCERTAIN", "AT_AN_EDGE", "NOT_THERE",
)  # fmt: skip
#: Up to here it is an answer. After it, each name is the reason for having none.
ANSWERS = 4
N = {name: i for i, name in enumerate(STATES)}
WHY = {
    "NOTHING_THERE": "there is no object at this pixel, or it is outside the picture",
    "DEPTH_MISSING": "the depth is missing, so neither a place nor a size can be given",
    "SURFACE_UNKNOWN": "nobody has said whether this surface is opaque",
    "MIRROR": "a mirror shows something that is somewhere else",
    "SEEN_THROUGH": "a translucent surface is in the way, and what is seen may be behind it",
    "OTHER_SCENE": "the two views show different scenes",
    "OTHER_REVISION": "the two views show different revisions, and what changed between them was not given",
    "OBJECT_UNCLEAR": "the object has another name in the other revision",
    "OBJECT_RESHAPED": "the object has another shape in the other revision, so its places do not correspond",
    "TOO_UNCERTAIN": "the place is not known well enough",
    "AT_AN_EDGE": "it lands at the edge of something, and the error is larger than the distance to it",
    "NOT_THERE": "the other view shows no surface where there has to be one",
}


@dataclass(frozen=True)
class Carried:
    """One row per pixel that was asked. `state` numbers STATES. `by` is the object in front of a hidden place."""

    state: Array
    object: Array
    by: Array
    points: Points
    landed: Landed
    #: Seen, but something else is in the same pixel or the next one. There a place can be hidden that is taken for seen.
    edge: Array
    #: Radius in pixels that holds the place in 95 of 100 cases. Infinite if nothing landed.
    radius: Array


def _radius(covariance: Array) -> Array:
    a, b, c = covariance[:, 0, 0], covariance[:, 0, 1], covariance[:, 1, 1]
    # The longer axis, so that the circle holds at least what it says.
    wide = (a + c) / 2 + np.sqrt(((a - c) / 2) ** 2 + b**2)
    return np.where(np.isfinite(wide), R95 * np.sqrt(np.maximum(wide, 0)), np.inf)


def _transport(p: Points, owner: Array, changed: Changes) -> Points:
    at, covariance = p.at.copy(), p.covariance.copy()
    for i, c in changed.objects.items():
        own = owner == i
        if c.kind == "moved" and c.turn is not None and c.shift is not None and own.any():
            at[own], covariance[own] = p.at[own] @ c.turn.T + c.shift, c.turn @ p.covariance[own] @ c.turn.T
    return Points(at, covariance, p.known)


def carry(a: View, b: View, pixel: Array, changed: Changes | None = None) -> Carried:
    """Takes places of `a` to `b`. Between two revisions it needs what changed, or it answers nothing."""
    pixel = np.asarray(pixel, dtype=float).reshape(-1, 2)
    rows, columns, inside = index(a, pixel)
    owner = np.where(inside, a.object[rows, columns], 0)
    state = np.full(len(pixel), -1)

    def set_where(where: Array, name: str) -> None:
        state[(state < 0) & where] = N[name]

    set_where(owner == 0, "NOTHING_THERE")
    set_where(np.full(len(pixel), a.scene != b.scene), "OTHER_SCENE")
    if a.revision != b.revision:
        fits = changed is not None and (changed.before, changed.after) == (a.revision, b.revision)
        set_where(np.full(len(pixel), not fits), "OTHER_REVISION")
    else:
        changed = None
    for surface, name in (("mirror", "MIRROR"), ("translucent", "SEEN_THROUGH")):
        set_where(np.isin(owner, [i for i, s in a.surfaces.items() if s == surface]), name)
    set_where(~np.isin(owner, [i for i, s in a.surfaces.items() if s == "opaque"]), "SURFACE_UNKNOWN")
    points = to_world(a, pixel)
    set_where(~points.known, "DEPTH_MISSING")
    if changed is not None and a.revision != b.revision:
        for kind, name in (("gone", "gone"), ("unclear", "OBJECT_UNCLEAR"), ("reshaped", "OBJECT_RESHAPED")):
            set_where(np.isin(owner, [i for i, c in changed.objects.items() if c.kind == kind]), name)
        points = _transport(points, owner, changed)
    landed = to_view(b, points)
    radius = _radius(landed.covariance)
    by = np.zeros(len(pixel), int)
    edge = _sight(b, landed, radius, owner, set_where=set_where, state=state, by=by)
    return Carried(state, owner, by, points, landed, edge, radius)


def _sight(b: View, landed: Landed, radius: Array, owner: Array, *, set_where: Any, state: Array, by: Array) -> Array:
    """Compares the depth that a place must have with the depth that is there."""
    rows, columns, inside = index(b, landed.pixel)
    set_where(landed.depth <= b.near, "outside")
    set_where(radius > MAX_RADIUS * b.width / 320, "TOO_UNCERTAIN")
    # Near the border of the picture the error decides whether it is inside.
    x, y = landed.pixel[:, 0], landed.pixel[:, 1]
    edge = np.minimum(np.minimum(x, b.width - x), np.minimum(y, b.height - y))
    set_where(~inside & (-edge > radius), "outside")
    set_where(~inside | (edge < radius), "AT_AN_EDGE")
    if b.depth is None:
        set_where(np.ones(len(state), bool), "DEPTH_MISSING")
        return np.zeros(len(state), bool)
    # What each pixel within reach says. Its middle lies a little beside the place, so its surface may lie a little deeper.
    # How much is seen from its neighbours of the same object.
    slope = _slope(b.depth, b.object)
    votes = np.zeros((4, len(state)), bool)
    middle = np.full(len(state), -1)
    front, front_depth = np.zeros(len(state), int), np.full(len(state), np.inf)
    deviation = np.hypot(landed.depth_deviation, np.hypot(b.noise.depth_metres, b.noise.depth_share * landed.depth))
    # Those with the largest circle first, so that a far pixel is compared only with the places that reach it.
    reach = np.where(state < 0, np.maximum(radius, REACH), -1.0)
    order = np.argsort(-reach, kind="stable")
    sizes = -reach[order]
    span = int(np.ceil(max(float(reach.max()), 0))) if len(reach) else 0
    for dy in range(-span, span + 1):
        for dx in range(-span, span + 1):
            # The place lies somewhere in its pixel, up to 0.71 from the middle.
            i = order[: int(np.searchsorted(sizes, -(math.hypot(dx, dy) - 0.7072), side="right"))]
            row, column = rows[i] + dy, columns[i] + dx
            away = np.hypot(column + 0.5 - landed.pixel[i, 0], row + 0.5 - landed.pixel[i, 1])
            use = (away <= reach[i]) & (row >= 0) & (row < b.height) & (column >= 0) & (column < b.width)
            i, row, column, away = i[use], row[use], column[use], away[use]
            d, there = b.depth[row, column], b.object[row, column]
            room = DEPTH_DEVIATIONS * deviation[i] + DEPTH_LEAST + slope[row, column] * (away + 0.25)
            nearer, farther = d < landed.depth[i] - room, d > landed.depth[i] + room
            vote = np.where((there == 0) | farther, 2, np.where(nearer, 1, np.where(there == owner[i], 0, 3)))
            votes[vote, i] = True
            if dx == 0 and dy == 0:
                middle[i] = vote
            closer = (vote == 1) & (d < front_depth[i])
            front[i[closer]], front_depth[i[closer]] = there[closer], d[closer]
    only = votes.sum(0) == 1
    through = np.isin(front, [k for k, v in b.surfaces.items() if v == "translucent"] + [k for k in b.names if k not in b.surfaces])
    set_where(votes[1] & through, "SEEN_THROUGH")
    # With almost no error the pixel itself decides, also beside something else.
    exact = radius < EXACT_RADIUS
    set_where(votes[0] & (only | (exact & (middle == 0))), "seen")
    hidden = (state < 0) & votes[1] & only
    by[hidden] = front[hidden]
    set_where(hidden, "hidden")
    set_where(votes[2] & only, "NOT_THERE")
    set_where(np.ones(len(state), bool), "AT_AN_EDGE")
    beside: Array = (state == N["seen"]) & ~only
    return beside


def _slope(depth: Array, owner: Array) -> Array:
    """How much the depth changes from a pixel to the next one of the same object, at most."""
    d, o = np.pad(depth, 1, mode="edge"), np.pad(owner, 1, mode="edge")
    out = np.zeros(depth.shape)
    for dy, dx in ((0, 1), (0, -1), (1, 0), (-1, 0)):
        h, w = depth.shape
        other, same = d[1 + dy : 1 + dy + h, 1 + dx : 1 + dx + w], o[1 + dy : 1 + dy + h, 1 + dx : 1 + dx + w] == owner
        step = np.where(same, np.abs(other - depth), np.inf)
        # A jump inside one object is another part of it, and no slope. The gentler side of a pixel says what its face does.
        opposite, same2 = d[1 - dy : 1 - dy + h, 1 - dx : 1 - dx + w], o[1 - dy : 1 - dy + h, 1 - dx : 1 - dx + w] == owner
        gentle = np.minimum(step, np.where(same2, np.abs(opposite - depth), np.inf))
        out = np.maximum(out, np.where(np.isfinite(gentle), gentle, 0))
    return 2 * out


@dataclass(frozen=True)
class Witness:
    """An answer about one pixel, and everything that it rests on."""

    body: Mapping[str, Json]
    purpose: str
    grants: tuple[str, str]
    rests_on: tuple[str, ...]

    def to_json(self) -> dict[str, Json]:
        return {**self.body, "sha256": digest_of(self.body)}


def _rests(a: View, b: View) -> tuple[str, ...]:
    return (a.sha256, a.camera_sha256(), a.revision, b.sha256, b.camera_sha256(), b.revision)


def _known(p: float) -> float:
    return round(p, 6)


def witness(a: View, b: View, column: float, row: float, changed: Changes | None = None) -> Witness:
    need(a.purpose == b.purpose, "NOT_AUTHORIZED", "the two views were permitted for different purposes")
    need(math.isfinite(column) and math.isfinite(row), "PIXEL_REFUSED", "a place in a picture is two numbers")
    c = carry(a, b, np.array([[column, row]]), changed)
    name = STATES[int(c.state[0])]
    number, answer = int(c.object[0]), int(c.state[0]) < ANSWERS
    there = answer and name != "gone"
    change = changed.objects.get(number) if changed is not None and a.revision != b.revision else None
    body: dict[str, Json] = {
        "schema": SCHEMA, "authoritative": False, "purpose": a.purpose,
        "outcome": name if answer else "no-answer", "reason": None if answer else name, "because": WHY.get(name),
        "asked": {"view": a.sha256, "column": column, "row": row},
        "object": {"number": number, "name": a.names.get(number)} if number else None,
        "hiddenBy": {"number": int(c.by[0]), "name": b.names.get(int(c.by[0]))} if name == "hidden" else None,
        # Only depth in metres gives these. Without it there is no size and no place.
        "worldMetres": [_known(v) for v in c.points.at[0]] if there else None,
        "worldDeviationMetres": _known(math.sqrt(max(np.linalg.eigvalsh(c.points.covariance[0])[-1], 0))) if there else None,
        "lands": {"view": b.sha256, "column": _known(c.landed.pixel[0, 0]), "row": _known(c.landed.pixel[0, 1]),
                  "depthMetres": _known(c.landed.depth[0]), "besideAnEdge": bool(c.edge[0]),
                  "radius95Pixels": _known(c.radius[0])} if name in ("seen", "hidden") else None,
        "change": change.to_json() if change else None,
        "restsOn": {"scene": a.scene, "revisions": [a.revision, b.revision], "cameras": [a.camera_sha256(), b.camera_sha256()],
                    "grants": [a.grant, b.grant]},
    }  # fmt: skip
    return Witness(body, a.purpose, (a.grant, b.grant), _rests(a, b))


type Broken = Literal["not-permitted", "rights-changed", "view-changed"]


def broken(w: Witness, a: View, b: View, rights: tuple[Right, Right]) -> Broken | None:
    """Why an answer may not be given out any more, or None. Asked again at the moment of release."""
    now = tuple(right(w.purpose) for right in rights)
    if None in now:
        return "not-permitted"
    if now != w.grants:
        return "rights-changed"
    return None if _rests(a, b) == w.rests_on else "view-changed"
