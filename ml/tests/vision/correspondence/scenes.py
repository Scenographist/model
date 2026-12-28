"""Registered scenes seen by more cameras, for the tests and the measurements."""

import json
import math
from collections.abc import Callable, Mapping, Sequence
from functools import cache
from pathlib import Path
from typing import Any

import numpy as np

from scenographist_ml.evaluation import registered_scene as r
from scenographist_ml.vision.correspondence.views import Array, Noise, Surface, View, view_of

ROOT = Path(__file__).resolve().parents[4]
CONTRACT = r.load_scenes(ROOT / "contracts/vision/registered-scene.v1.json")
CASES: Any = json.loads((ROOT / "contracts/vision/correspondence.v1.json").read_text("utf-8"))
EXACT = Noise()
SCENES = [s["id"] for s in CONTRACT["scenes"]]
#: More cameras of each scene: place, yaw and pitch in degrees.
CAMERAS: Mapping[str, Sequence[tuple[tuple[float, float, float], float, float]]] = {
    "doorway": [((2.6, 1.8, 4.4), 30, -8), ((-2.4, 1.5, 4.6), -28, -4), ((0.9, 1.7, 3.4), 8, -12)],
    "twins": [((2.8, 1.9, 3.4), 42, -20), ((-2.8, 1.6, 3.6), -40, -15), ((0.2, 3.2, 3.2), 4, -42)],
    "stage": [((4.5, 3, 8), 30, -4), ((-4, 2.2, 8.5), -25, 3), ((0.5, 4.5, 7.5), 3, -14)],
    "tilted": [((2.4, 2.2, 2), 50, -28), ((-1.6, 2.6, 2.6), -30, -38), ((0.2, 3.4, 2.4), 4, -52)],
}  # fmt: skip


def matrix(eye: Sequence[float], sine_cosine: tuple[float, float, float, float]) -> list[list[float]]:
    """First tilted by the pitch, then turned about +Y by the yaw. The camera looks along its own -Z."""
    sy, cy, sp, cp = sine_cosine
    turn = [[cy, sy * sp, sy * cp], [0.0, cp, -sp], [-sy, cy * sp, cy * cp]]
    return [*([*row, float(e)] for row, e in zip(turn, eye, strict=True)), [0.0, 0.0, 0.0, 1.0]]


def camera(eye: Sequence[float], yaw: float, pitch: float, focal: float = 300) -> dict[str, Any]:
    a, b = math.radians(yaw), math.radians(pitch)
    m = matrix(eye, (math.sin(a), math.cos(a), math.sin(b), math.cos(b)))
    return {"worldFromCamera": m, "fx": focal, "fy": focal, "cx": 160, "cy": 120, "near": 0.1, "far": 100}


def seen_by(scene: Mapping[str, Any], c: Mapping[str, Any]) -> dict[str, Any]:
    return r.changed(scene, camera=dict(c))


def opaque(scene: Mapping[str, Any]) -> dict[int, Surface]:
    return {o["id"]: "opaque" for o in scene["objects"]}


def look(
    scene: Mapping[str, Any], *, width: int = 320, noise: Noise = EXACT, revision: str | None = None, surfaces: Mapping[int, Surface] | None = None,
) -> View:  # fmt: skip
    """The passes of the reference as a view. Every camera of one scene gets the same `revision`, as in the product."""
    capture = r.analytic(scene, width, width * 3 // 4)
    v = view_of(scene, capture, surfaces if surfaces is not None else opaque(scene), noise=noise, purpose="compare", grant="g" * 64)
    return View(**{**vars(v), "revision": revision or content(scene)})


def content(scene: Mapping[str, Any]) -> str:
    """The revision without the camera: a scene does not change because somebody looks from another place."""
    return r.revision_of({k: v for k, v in scene.items() if k != "camera"})


@cache
def scene(name: str) -> dict[str, Any]:
    return r.scene_of(CONTRACT, name)


@cache
def views(name: str) -> tuple[tuple[dict[str, Any], View], ...]:
    """The camera of the contract, and the others."""
    all_of = [scene(name), *(seen_by(scene(name), camera(*c)) for c in CAMERAS[name])]
    return tuple((s, look(s)) for s in all_of)


def middles(v: View, step: int = 1) -> Array:
    y, x = np.mgrid[step // 2 : v.height : step, step // 2 : v.width : step]
    return np.stack([x.ravel() + 0.5, y.ravel() + 0.5], -1)


def blocked(s: Mapping[str, Any], eye: Array, points: Array) -> Array:
    """Whether a box cuts the line from the eye before each point. It uses the boxes and no picture."""
    out = np.zeros(len(points), bool)
    line = points - eye
    for o in s["objects"]:
        for b in o["boxes"]:
            a = math.radians(b["yawDeg"])
            turn = np.array([[math.cos(a), 0, math.sin(a)], [0, 1, 0], [-math.sin(a), 0, math.cos(a)]])
            start, along, half = (eye - np.array(b["center"])) @ turn, line @ turn, np.array(b["size"]) / 2
            with np.errstate(divide="ignore", invalid="ignore"):
                one, two = (-half - start) / along, (half - start) / along
            level = along == 0
            low = np.where(level, np.where(np.abs(start) <= half, -np.inf, np.inf), np.minimum(one, two)).max(1)
            high = np.where(level, np.inf, np.maximum(one, two)).min(1)
            out |= (np.maximum(low, 0) <= high) & (low < 1 - 1e-6)
    return out


def truth(s: Mapping[str, Any], points: Array, width: int = 320) -> tuple[Array, Array]:
    """Where points are in the picture of a scene's camera, and whether they are seen there: 0 seen, 1 hidden, 2 outside."""
    m, k, c = np.array(s["camera"]["worldFromCamera"]), width / 320, s["camera"]
    q = (points - m[:3, 3]) @ m[:3, :3]
    with np.errstate(divide="ignore", invalid="ignore"):
        pixel = np.stack([c["cx"] * k + c["fx"] * k * q[:, 0] / -q[:, 2], c["cy"] * k - c["fy"] * k * q[:, 1] / -q[:, 2]], -1)
    inside = (-q[:, 2] > c["near"]) & (pixel >= 0).all(1) & (pixel[:, 0] < width) & (pixel[:, 1] < width * 3 / 4)
    return pixel, np.where(~inside, 2, np.where(blocked(s, m[:3, 3], points), 1, 0))


def places(s: Mapping[str, Any], pixel: Array, width: int = 320) -> Array:
    """The places in the world that these pixels show, in 64 bits and straight from the boxes."""
    seen, m, k, c = r.trace(s, width, width * 3 // 4), np.array(s["camera"]["worldFromCamera"]), width / 320, s["camera"]
    d = seen.depth[pixel[:, 1].astype(int), pixel[:, 0].astype(int)]
    way = np.stack([(pixel[:, 0] - c["cx"] * k) / (c["fx"] * k), (c["cy"] * k - pixel[:, 1]) / (c["fy"] * k), -np.ones(len(d))], -1)
    out: Array = m[:3, 3] + d[:, None] * (way @ m[:3, :3].T)
    return out


def edited(s: Mapping[str, Any], number: int, change: Callable[[dict[str, Any]], dict[str, Any] | None]) -> dict[str, Any]:
    """The scene with one object changed, or without it."""
    kept = [change(dict(o)) if o["id"] == number else o for o in s["objects"]]
    return r.changed(s, objects=[o for o in kept if o is not None])
