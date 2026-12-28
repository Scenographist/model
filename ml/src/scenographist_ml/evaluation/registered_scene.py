"""Registered scenes (#292): what a camera sees, worked out from boxes, and how far a set of passes is from it.

The geometry and the picture get separate verdicts, so that a new colour is never read as a moved wall. Nothing here
knows a renderer. What is measured is synthetic, and no result says that a real place has a size or is safe.
"""

import argparse
import copy
import json
import math
import sys
from collections.abc import Mapping
from dataclasses import dataclass, field, replace
from pathlib import Path
from typing import Any

import numpy as np
from numpy.typing import NDArray

from ..canonical import digest_of, parse_json, sha256_hex
from ..errors import Refusal, need

type Array = NDArray[Any]

SCHEMA = "scenographist.registered-scene.v1"
CAPTURE_SCHEMA = "scenographist.registered-capture.v1"
CHANNELS = {"rgb": (3, "<f4"), "depth": (1, "<f4"), "normal": (3, "<f4"), "object": (1, "<i4")}
MAX_PIXELS = 640 * 480
MAX_BOXES = 64
OUTLINE_REACH = 16


@dataclass(frozen=True)
class Seen:
    """What the camera sees at the middle of each pixel. `surface` numbers the faces of the boxes; -1 is nothing."""

    depth: Array
    normal: Array
    object: Array
    surface: Array
    base: Array


@dataclass(frozen=True)
class Capture:
    """Passes from outside. A channel that is not there is None. `rgb_kind` says what the colours are."""

    scene: str
    revision: str
    width: int
    height: int
    rgb_kind: str
    rgb: Array | None = None
    depth: Array | None = None
    normal: Array | None = None
    object: Array | None = None
    about: Mapping[str, Any] = field(default_factory=dict)


def _numbers(value: object, n: int, what: str) -> list[float]:
    if (
        isinstance(value, list)
        and len(value) == n
        and all(isinstance(v, int | float) and not isinstance(v, bool) and math.isfinite(v) for v in value)
    ):
        return [float(v) for v in value]
    raise Refusal("SCENE_INVALID", f"{what} needs {n} finite numbers")


def revision_of(scene: Mapping[str, Any]) -> str:
    return digest_of({k: v for k, v in scene.items() if k != "revision"})


def check_scene(scene: Mapping[str, Any]) -> None:
    try:
        _check_scene(scene)
    except (KeyError, TypeError, AttributeError) as error:
        raise Refusal("SCENE_INVALID", f"a field is missing or of another kind: {error}") from error


def _check_scene(scene: Mapping[str, Any]) -> None:
    need(scene["revision"] == revision_of(scene), "REVISION_MISMATCH", f"{scene['id']} was changed without a new revision")
    ids = [o["id"] for o in scene["objects"]]
    need(ids == list(range(1, len(ids) + 1)), "SCENE_INVALID", "objects are numbered from 1 without gaps")
    need(1 <= sum(len(o["boxes"]) for o in scene["objects"]) <= MAX_BOXES, "SCENE_INVALID", f"1 to {MAX_BOXES} boxes")
    camera = scene["camera"]
    m = np.array([_numbers(row, 4, "worldFromCamera") for row in camera["worldFromCamera"]])
    need(m.shape == (4, 4) and list(m[3]) == [0, 0, 0, 1], "SCENE_INVALID", "worldFromCamera is a 4 by 4 rigid transform")
    turn = m[:3, :3]
    rigid = np.abs(turn.T @ turn - np.eye(3)).max() < 1e-9 and np.linalg.det(turn) > 0
    need(rigid, "SCENE_INVALID", "the camera's axes are not a right-handed set of unit vectors")
    fx, fy, _, _, near, far = _numbers([camera[k] for k in ("fx", "fy", "cx", "cy", "near", "far")], 6, "camera")
    need(fx > 0 and fy == fx and 0 < near < far, "SCENE_INVALID", "square pixels, and 0 < near < far")
    for o in scene["objects"]:
        need(all(0 <= c <= 1 for c in _numbers(o["color"], 3, "color")), "SCENE_INVALID", "colours lie between 0 and 1")
        need(o["boxes"], "SCENE_INVALID", f"{o['name']} has no box")
        for b in o["boxes"]:
            _numbers([*b["center"], b["yawDeg"]], 4, "box")
            size = _numbers(b["size"], 3, "size")
            need(min(size) > 0, "SCENE_INVALID", f"{o['name']} has a flat or negative box")
            local = np.abs(_yaw(b["yawDeg"]).T @ (m[:3, 3] - np.array(b["center"])))
            # The near plane must not cut a surface open. Its corners are less than four times as far as its middle.
            need((local > np.array(size) / 2 + 4 * near).any(), "SCENE_INVALID", f"the camera is inside or at {o['name']}")


def load_scenes(path: Path) -> dict[str, Any]:
    contract: dict[str, Any] = parse_json(path.read_bytes())
    need(isinstance(contract, dict) and contract.get("schema") == SCHEMA, "SCENE_INVALID", f"not {SCHEMA}")
    need(contract.get("rights", {}).get("status") == "original", "RIGHTS_UNKNOWN", "only scenes made for this repository are used")
    need(contract.get("evidence") == "synthetic", "SCENE_INVALID", "these scenes are synthetic and must say so")
    for scene in contract["scenes"]:
        check_scene(scene)
    return contract


def scene_of(contract: Mapping[str, Any], name: str) -> dict[str, Any]:
    found = [s for s in contract["scenes"] if s["id"] == name]
    need(len(found) == 1, "SCENE_UNKNOWN", name)
    return dict(found[0])


def changed(scene: Mapping[str, Any], **parts: Any) -> dict[str, Any]:
    """The scene with other parts, under the revision that belongs to them."""
    out = {**copy.deepcopy(dict(scene)), **parts}
    out["revision"] = revision_of(out)
    return out


def _yaw(degrees: float) -> Array:
    c, s = math.cos(math.radians(degrees)), math.sin(math.radians(degrees))
    return np.array([[c, 0, s], [0, 1, 0], [-s, 0, c]])


def _scaled(scene: Mapping[str, Any], width: int, height: int) -> tuple[float, float, float]:
    """Focal length and principal point for this size. The intrinsics belong to a picture 320 wide."""
    need(width * height <= MAX_PIXELS, "RASTER_TOO_LARGE", f"{width} by {height}")
    need(width > 0 and width * 3 == height * 4 and width % 320 == 0, "SIZE_UNKNOWN", f"{width} by {height}")
    k, camera = width / 320, scene["camera"]
    return camera["fx"] * k, camera["cx"] * k, camera["cy"] * k


def project(scene: Mapping[str, Any], point: tuple[float, float, float], width: int, height: int) -> tuple[float, float, float]:
    """Column, row and depth of a point. A depth of 0 or less is behind the camera."""
    f, cx, cy = _scaled(scene, width, height)
    m = np.array(scene["camera"]["worldFromCamera"], dtype=float)
    x, y, z = (float(v) for v in m[:3, :3].T @ (np.array(point, dtype=float) - m[:3, 3]))
    return (math.nan, math.nan, -z) if z >= 0 else (cx + f * x / -z, cy - f * y / -z, -z)


def trace(scene: Mapping[str, Any], width: int, height: int) -> Seen:
    """Meets the ray through the middle of every pixel with every box, in 64 bits."""
    check_scene(scene)
    f, cx, cy = _scaled(scene, width, height)
    m = np.array(scene["camera"]["worldFromCamera"], dtype=float)
    column, row = np.meshgrid(np.arange(width) + 0.5, np.arange(height) + 0.5)
    # One step along the ray is one metre of depth, so the distance along it is the depth itself.
    ray = np.stack([(column - cx) / f, (cy - row) / f, -np.ones_like(row)], -1) @ m[:3, :3].T
    best = np.full((height, width), np.inf)
    normal, owner, base = np.zeros((height, width, 3)), np.zeros((height, width), np.int32), np.zeros((height, width, 3))
    surface, count = np.full((height, width), -1, np.int32), 0
    for o in scene["objects"]:
        for b in o["boxes"]:
            turn, half = _yaw(b["yawDeg"]), np.array(b["size"], dtype=float) / 2
            start, along = turn.T @ (m[:3, 3] - np.array(b["center"], dtype=float)), ray @ turn
            level = along == 0
            step = np.where(level, 1.0, along)
            enter = np.where(level, -np.inf, (-np.sign(step) * half - start) / step)
            leave = np.where(level, np.inf, (np.sign(step) * half - start) / step)
            # A ray level with two faces is between them all the way or never.
            missed = (level & (np.abs(start) > half)).any(-1)
            axis, first = enter.argmax(-1), enter.max(-1)
            hit = ~missed & (first <= leave.min(-1)) & (first >= scene["camera"]["near"]) & (first <= scene["camera"]["far"]) & (first < best)
            side = -np.sign(np.take_along_axis(step, axis[..., None], -1)[..., 0])
            best[hit], owner[hit], base[hit] = first[hit], o["id"], o["color"]
            normal[hit] = (turn[:, axis[hit]] * side[hit]).T
            surface[hit] = (6 * count + 2 * axis + (side > 0))[hit]
            count += 1
    return Seen(np.where(np.isfinite(best), best, 0), normal, owner, surface, base)


def analytic(scene: Mapping[str, Any], width: int, height: int) -> Capture:
    """The passes of the reference itself. Its picture is the plain colour of each object, without light."""
    s = trace(scene, width, height)
    f = np.float32
    return Capture(
        scene["id"],
        scene["revision"],
        width,
        height,
        "base",
        s.base.astype(f),
        s.depth.astype(f),
        s.normal.astype(f),
        s.object,
        {"source": "analytic"},
    )


def check_capture(scene: Mapping[str, Any], c: Capture) -> None:
    need(c.scene == scene["id"], "SCENE_MISMATCH", f"{c.scene} is not {scene['id']}")
    need(c.revision == scene["revision"], "REVISION_MISMATCH", f"these passes show another revision of {c.scene}")
    need(c.rgb_kind in ("base", "lit"), "CAPTURE_INVALID", f"rgb is {c.rgb_kind}")
    _scaled(scene, c.width, c.height)
    for name, (parts, _) in CHANNELS.items():
        data = getattr(c, name)
        if data is None:
            continue
        shape = (c.height, c.width, 3) if parts == 3 else (c.height, c.width)
        need(data.shape == shape, "SHAPE_MISMATCH", f"{name} is {data.shape}, not {shape}")
        need(np.issubdtype(data.dtype, np.integer if name == "object" else np.floating), "SAMPLES_INVALID", f"{name} holds {data.dtype}")
        need(np.isfinite(data).all(), "SAMPLES_INVALID", f"{name} holds a value that is no number")
    if c.object is not None:
        need(c.object.min() >= 0 and c.object.max() <= len(scene["objects"]), "SAMPLES_INVALID", "a number that no object has")
    need(c.depth is None or c.depth.min() >= 0, "SAMPLES_INVALID", "a negative depth")
    need(c.rgb is None or c.rgb.min() >= 0, "SAMPLES_INVALID", "a negative colour")
    if c.normal is not None:
        length = np.linalg.norm(c.normal, axis=-1)
        need(((length == 0) | (np.abs(length - 1) < 1e-3)).all(), "SAMPLES_INVALID", "a normal that is no unit vector")


def _border(mask: Array) -> Array:
    """Pixels of the mask with a neighbour outside it. The edge of the picture is no border."""
    wide = np.pad(mask, 1, mode="edge")
    inside = wide[:-2, 1:-1] & wide[2:, 1:-1] & wide[1:-1, :-2] & wide[1:-1, 2:]
    return np.argwhere(mask & ~inside)


def _apart(points: Array, others: Array, shape: tuple[int, int]) -> float:
    """How far the farthest point is from the nearest of the others, in pixels. Beyond the reach it is infinite."""
    grid = np.zeros((shape[0] + 2 * OUTLINE_REACH, shape[1] + 2 * OUTLINE_REACH), bool)
    grid[others[:, 0] + OUTLINE_REACH, others[:, 1] + OUTLINE_REACH] = True
    span = range(-OUTLINE_REACH, OUTLINE_REACH + 1)
    left = points + OUTLINE_REACH
    for squared, dy, dx in sorted((y * y + x * x, y, x) for y in span for x in span if y * y + x * x <= OUTLINE_REACH**2):
        left = left[~grid[left[:, 0] + dy, left[:, 1] + dx]]
        if not len(left):
            return math.sqrt(squared)
    return math.inf


def _finite(v: float) -> float | None:
    return round(v, 6) if math.isfinite(v) else None


def _objects(scene: Mapping[str, Any], want: Array, got: Array, limit: Mapping[str, float], codes: set[str]) -> dict[str, Any]:
    rows, visible, found, small, hidden = [], 0, 0, [], []
    for o in scene["objects"]:
        a, b = want == o["id"], got == o["id"]
        pixels, there = int(a.sum()), int(b.sum())
        if not pixels:
            hidden.append(o["name"])
            if there >= limit["openedPixels"]:
                codes.add("OBJECT_ADDED")
                rows.append({"object": o["name"], "pixels": 0, "shown": there, "overlap": 0.0, "outlinePixels": None})
            continue
        if pixels < limit["judgedFromPixels"]:
            small.append(o["name"])
            continue
        visible += 1
        overlap = int((a & b).sum()) / int((a | b).sum())
        found += overlap >= limit["recallOverlap"]
        p, q = _border(a), _border(b)
        away = max(_apart(p, q, a.shape), _apart(q, p, a.shape)) if len(p) and len(q) else (0.0 if len(p) == len(q) and there else math.inf)
        if overlap < limit["recallOverlap"]:
            codes.add("OBJECT_MISSING")
        if overlap < limit["maskOverlap"]:
            codes.add("MASK_DIFFERS")
        if away > limit["outlinePixels"]:
            codes.add("OUTLINE_MOVED")
        # None is farther than the search looks.
        rows.append({"object": o["name"], "pixels": pixels, "shown": there, "overlap": round(overlap, 6), "outlinePixels": _finite(away)})
    need(visible, "NOTHING_TO_JUDGE", "no object is large enough at this size")
    return {"recall": found / visible, "visible": visible, "tooSmall": small, "hidden": hidden, "objects": rows}


def _errors(scene: Mapping[str, Any], error: Array, there: Array, *, inner: Array, owner: Array, limit: float) -> dict[str, Any]:
    """Judged object by object, so that a small one is not lost among the pixels of the floor."""
    shares = {}
    for o in scene["objects"]:
        own = inner & (owner == o["id"])
        if own.any():
            shares[o["name"]] = round(float((there & (error <= limit))[own].mean()), 6)
    known = error[inner & there]
    stats = (
        {k: round(float(v), 6) for k, v in zip(("median", "p95", "max"), np.percentile(known, [50, 95, 100]), strict=True)} if len(known) else None
    )
    return {"judgedPixels": int(inner.sum()), "holes": int((inner & ~there).sum()), "error": stats, "shareWithin": shares}


def evaluate(contract: Mapping[str, Any], scene: Mapping[str, Any], capture: Capture, picture: Capture | None = None) -> dict[str, Any]:
    """Compares passes with the reference. `picture` holds the colours to compare with; without it only geometry is judged.

    The verdict on geometry is `same`, `different` or `incomplete`. A missing or empty channel has no score, and without
    it nothing is `same`.
    """
    check_scene(scene)
    check_capture(scene, capture)
    limit, want = contract["tolerances"], trace(scene, capture.width, capture.height)
    codes: set[str] = set()
    gaps: set[str] = set()

    def channel(name: str) -> Array | None:
        data: Array | None = getattr(capture, name)
        # A depth or colour that is the same everywhere says nothing either.
        if data is None or not data.any() or (name != "object" and (data == data[:1, :1]).all()):
            gaps.add(f"{'CHANNEL_MISSING' if data is None else 'CHANNEL_EMPTY'}:{name}")
            return None
        return data

    # A pixel counts for depth and normals only if everything around it is the same face. Whose side an edge is on is
    # the business of the outlines.
    near = np.pad(want.surface, 1, mode="edge")
    h, w = want.surface.shape
    inner = (want.surface >= 0) & np.logical_and.reduce([near[y : y + h, x : x + w] == want.surface for y in range(3) for x in range(3)])

    out: dict[str, Any] = {"objects": None, "depth": None, "normal": None}
    owner = channel("object")
    if owner is not None:
        out["objects"] = _objects(scene, want.object, owner, limit, codes)
    depth = channel("depth")
    if depth is not None:
        there, d = depth > 0, depth.astype(float)
        out["depth"] = _errors(scene, np.abs(d - want.depth), there, inner=inner, owner=want.object, limit=limit["depthMetres"])
        both = inner & there
        out["depth"]["scale"] = round(float(np.median(d[both] / want.depth[both])), 6) if both.any() else None
        out["depth"]["opened"] = int((inner & (~there | (d > want.depth + limit["openedMetres"]))).sum())
        out["depth"]["added"] = int((there & ((inner & (d < want.depth - limit["openedMetres"])) | (want.surface < 0))).sum())
        if min(out["depth"]["shareWithin"].values()) < limit["shareWithin"]:
            codes.add("DEPTH_DIFFERS")
        for name, code in (("opened", "SURFACE_OPENED"), ("added", "SURFACE_ADDED")):
            if out["depth"][name] >= limit["openedPixels"]:
                codes.add(code)
    normal = channel("normal")
    if normal is not None:
        n = normal.astype(float)
        # Exact for small angles too, where the arc cosine of a dot product is not.
        angle = np.degrees(np.arctan2(np.linalg.norm(np.cross(n, want.normal), axis=-1), (n * want.normal).sum(-1)))
        out["normal"] = _errors(scene, angle, n.any(-1), inner=inner, owner=want.object, limit=limit["normalDegrees"])
        if min(out["normal"]["shareWithin"].values()) < limit["shareWithin"]:
            codes.add("NORMALS_DIFFER")
    geometry = "different" if codes else "incomplete" if gaps else "same"
    look = _appearance(scene, capture, picture, want=want, inner=inner, limit=limit)
    return {
        "scene": scene["id"],
        "revision": scene["revision"],
        "size": [capture.width, capture.height],
        "evidence": "synthetic",
        "source": capture.about.get("source", "unknown"),
        "geometry": {"verdict": geometry, "codes": sorted(codes), "gaps": sorted(gaps), **out},
        "appearance": look,
    }


def _nearest(scene: Mapping[str, Any], points: Array, owner: Array) -> tuple[Array, Array]:
    """How far each point is from the surface of its object, less than 0 inside, and the way out."""
    far, out = np.full(len(points), np.inf), np.zeros((len(points), 3))
    for o in scene["objects"]:
        own = np.flatnonzero(owner == o["id"])
        for b in o["boxes"]:
            turn = _yaw(b["yawDeg"])
            local = (points[own] - np.array(b["center"], dtype=float)) @ turn
            over = np.abs(local) - np.array(b["size"], dtype=float) / 2
            side, reach = np.where(local < 0, -1.0, 1.0), np.maximum(over, 0)
            length, inside = np.linalg.norm(reach, axis=1), over.max(1)
            way = np.where((length > 0)[:, None], reach * side / np.where(length > 0, length, 1)[:, None], np.eye(3)[over.argmax(1)] * side)
            away = np.where(length > 0, length, inside)
            closer = np.abs(away) < np.abs(far[own])
            far[own[closer]], out[own[closer]] = away[closer], (way @ turn.T)[closer]
    return far, out


def camera_of(scene: Mapping[str, Any], c: Capture, *, lens: bool = False) -> dict[str, Any] | None:
    """Where the camera must have stood for these passes to show this scene, or None if no place is found.

    It starts at the camera of the scene and moves it until the points that the depth stands for lie on their objects.
    With `lens`, the focal length and the middle of the picture are looked for as well.
    """
    if c.depth is None or c.object is None:
        return None
    f, cx, cy = _scaled(scene, c.width, c.height)
    rows, columns = np.nonzero((c.depth > 0) & (c.object > 0))
    if len(rows) < 100:
        return None
    # The same number from each object, so that the floor does not decide alone.
    owner, picked = c.object[rows, columns], []
    for i in np.unique(owner):
        own = np.flatnonzero(owner == i)
        picked.append(own[np.linspace(0, len(own) - 1, min(len(own), 800)).astype(int)])
    use = np.concatenate(picked)
    rows, columns, owner = rows[use], columns[use], owner[use]
    d = c.depth[rows, columns].astype(float)
    m = np.array(scene["camera"]["worldFromCamera"], dtype=float)
    turn, place = m[:3, :3], m[:3, 3]
    for attempt in range(120):
        seen = np.stack([(columns + 0.5 - cx) / f * d, (cy - rows - 0.5) / f * d, -d], -1)
        points = seen @ turn.T + place
        away, way = _nearest(scene, points, owner)
        middle = points.mean(0)
        parts = [np.cross(points - middle, way), way]
        if lens:
            # What moves a point when the middle goes one pixel right or down, or the focal length grows by one.
            near = way @ turn
            parts.append(np.stack([-near[:, 0] * d, near[:, 1] * d, -(near[:, 0] * seen[:, 0] + near[:, 1] * seen[:, 1])], -1) / f)
        # In the middle third the points that fit badly count less. They can lie next to the wrong face, and hold the rest back.
        trust = 1 / np.maximum(np.abs(away), max(float(np.median(np.abs(away))), 1e-6)) if 40 <= attempt < 80 else np.ones(len(away))
        step = np.linalg.lstsq(np.hstack(parts) * trust[:, None], -away * trust, rcond=1e-9)[0]
        angle = float(np.linalg.norm(step[:3]))
        x, y, z = step[:3] / angle if angle else (0.0, 0.0, 0.0)
        k = np.array([[0, -z, y], [z, 0, -x], [-y, x, 0]])
        by = np.eye(3) + math.sin(angle) * k + (1 - math.cos(angle)) * k @ k
        turn, place = by @ turn, by @ (place - middle) + middle + step[3:6]
        if lens:
            cx, cy, f = cx + float(step[6]), cy + float(step[7]), f + float(step[8])
            if f <= 0:
                return None
        if np.abs(step).max() < 1e-10 and np.abs(away).max() < 1e-3:
            break
    u, _, v = np.linalg.svd(turn)
    turn = u @ v
    size = c.width / 320
    found = {"fx": f / size, "fy": f / size, "cx": cx / size, "cy": cy / size} if lens else {}
    return {**scene["camera"], **found, "worldFromCamera": [*(np.hstack([turn, place[:, None]]).tolist()), [0.0, 0.0, 0.0, 1.0]]}


def why_different(contract: Mapping[str, Any], scene: Mapping[str, Any], c: Capture) -> dict[str, Any]:
    """Whether another camera explains a difference in geometry completely.

    It must: seen by the camera that was found, the same scene has to pass every check. Otherwise the cause is open.
    """
    for lens in (False, True):
        camera = camera_of(scene, c, lens=lens)
        if camera is None:
            break
        there = changed(scene, camera=camera)
        try:
            again = evaluate(contract, there, replace(c, scene=there["id"], revision=there["revision"]))
        except Refusal:
            continue
        if again["geometry"]["verdict"] != "same":
            continue
        a, b = (np.array(s["camera"]["worldFromCamera"], dtype=float) for s in (scene, there))
        by = b[:3, :3] @ a[:3, :3].T
        sine = float(np.linalg.norm([by[2, 1] - by[1, 2], by[0, 2] - by[2, 0], by[1, 0] - by[0, 1]])) / 2
        shift = {k: round(camera[k] - scene["camera"][k], 3) for k in ("fx", "cx", "cy")}
        return {
            "cause": "camera and lens" if lens else "camera",
            "movedMetres": round(float(np.linalg.norm(b[:3, 3] - a[:3, 3])), 4),
            "turnedDegrees": round(math.degrees(math.atan2(sine, (float(np.trace(by)) - 1) / 2)), 3),
            **({"lensPixels": shift} if lens else {}),
            "camera": camera,
        }
    return {"cause": "open", "reason": "no other camera explains it: the scene or the renderer differs, or both"}


def _appearance(
    scene: Mapping[str, Any], capture: Capture, picture: Capture | None, *, want: Seen, inner: Array, limit: Mapping[str, float]
) -> dict[str, Any]:
    def unjudged(reason: str) -> dict[str, Any]:
        return {"verdict": "not-judged", "reason": reason}

    if picture is None or picture.rgb is None:
        return unjudged("there is no picture to compare with")
    if capture.rgb is None or not capture.rgb.any():
        return unjudged("the picture is missing or empty")
    if (picture.rgb_kind, picture.width, picture.height) != (capture.rgb_kind, capture.width, capture.height):
        return unjudged("the two pictures are of another size or kind")
    check_capture(scene, picture)
    rows = {}
    # Where the geometry has moved, two different surfaces would be compared, so only pixels that show the object in both count.
    shown = inner if capture.object is None else inner & (capture.object == want.object)
    for o in scene["objects"]:
        own = shown & (want.object == o["id"])
        if own.sum() >= limit["openedPixels"]:
            a, b = capture.rgb[own].astype(float).mean(0), picture.rgb[own].astype(float).mean(0)
            rows[o["name"]] = round(float(np.abs(a - b).max()), 6)
    if not rows:
        return unjudged("no object is seen in both")
    return {"verdict": "changed" if max(rows.values()) > limit["colourDifference"] else "same", "colourDifference": rows}


def write_capture(folder: Path, c: Capture) -> None:
    folder.mkdir(parents=True)
    files = {}
    for name, (_, kind) in CHANNELS.items():
        data = getattr(c, name)
        if data is not None:
            raw = data.astype(kind).tobytes()
            (folder / f"{name}.bin").write_bytes(raw)
            files[name] = sha256_hex(raw)
    about = {"schema": CAPTURE_SCHEMA, "scene": c.scene, "revision": c.revision, "width": c.width, "height": c.height, "rgbKind": c.rgb_kind}
    (folder / "capture.json").write_text(json.dumps({**about, "files": files, "about": dict(c.about)}, indent=1), "utf-8")


def read_capture(folder: Path) -> Capture:
    """Reads passes from a folder. The sizes are checked before a file is opened, and each file against its digest."""
    m = parse_json((folder / "capture.json").read_bytes())
    ok = isinstance(m, dict) and m.get("schema") == CAPTURE_SCHEMA and isinstance(m.get("files"), dict) and set(m["files"]) <= set(CHANNELS)
    need(ok, "CAPTURE_INVALID", f"not {CAPTURE_SCHEMA}")
    texts = all(isinstance(m.get(k), str) for k in ("scene", "revision", "rgbKind")) and isinstance(m.get("about"), dict)
    need(texts and all(type(m.get(k)) is int and m[k] > 0 for k in ("width", "height")), "CAPTURE_INVALID", "a field is missing or of another kind")
    w, h = m["width"], m["height"]
    need(w * h <= MAX_PIXELS, "RASTER_TOO_LARGE", f"{w} by {h}")
    found: dict[str, Array] = {}
    for name, digest in m["files"].items():
        (parts, kind), path = CHANNELS[name], folder / f"{name}.bin"
        need(path.is_file() and not path.is_symlink() and path.stat().st_size == w * h * parts * 4, "SHAPE_MISMATCH", f"{name}.bin has another size")
        raw = path.read_bytes()
        need(sha256_hex(raw) == digest, "DIGEST_MISMATCH", f"{name}.bin was changed")
        found[name] = np.frombuffer(raw, kind).reshape((h, w, 3) if parts == 3 else (h, w))
    return Capture(m["scene"], m["revision"], w, h, m["rgbKind"], about=m["about"], **found)


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="Compares folders of passes with the registered scenes. 0 means that every geometry is the same.")
    parser.add_argument("scenes", type=Path)
    parser.add_argument("captures", type=Path, nargs="+")
    args, same = parser.parse_args(argv), True
    try:
        contract = load_scenes(args.scenes)
        for folder in args.captures:
            capture = read_capture(folder)
            out = evaluate(contract, scene_of(contract, capture.scene), capture)
            if out["geometry"]["verdict"] == "different":
                out["why"] = why_different(contract, scene_of(contract, capture.scene), capture)
            same &= out["geometry"]["verdict"] == "same"
            print(json.dumps(out))
    except Refusal as refusal:
        print(json.dumps({"refused": refusal.code, "message": refusal.message}), file=sys.stderr)
        return 2
    return 0 if same else 1


if __name__ == "__main__":
    raise SystemExit(main())
