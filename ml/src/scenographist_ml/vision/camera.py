"""Whether a picture was taken by a camera of the scene, and where a camera with a known lens stood.

`project` and `check_cameras` follow `src/multimodal/perspective.ts`. Nothing here gives the length of an object:
a camera that is found is a proposal for that camera, with its uncertainty.
"""

import math
from collections.abc import Mapping, Sequence
from dataclasses import dataclass, replace

import numpy as np
from numpy.typing import NDArray

from ..canonical import Json
from ..errors import need

type Floats = NDArray[np.float64]
type Space = tuple[float, float, float]
SIGMAS = 3.0
#: A pose that is less certain than this is not given: metres and degrees.
MAX_POSE = (0.25, 1.0)


@dataclass(frozen=True, slots=True)
class Camera:
    """At yaw 0 it looks along -z. A positive pitch tilts it down. Focal lengths and centre are in pixels."""

    id: str
    fx: float
    fy: float
    cx: float
    cy: float
    position: Space
    yaw: float
    pitch: float


@dataclass(frozen=True, slots=True)
class Sight:
    """A measured place of the scene, and the pixel at which a person or the page shows it."""

    name: str
    place: Space
    pixel: tuple[float, float]
    sigma: float


@dataclass(frozen=True, slots=True)
class CameraFit:
    camera: str
    #: Root mean square of the errors, each divided by its uncertainty.
    rms_sigmas: float
    worst_pixels: float


@dataclass(frozen=True, slots=True)
class CameraAnswer:
    reason: str | None
    fits: tuple[CameraFit, ...]


@dataclass(frozen=True, slots=True)
class Pose:
    camera: Camera
    #: Standard deviations of x, y and z in metres, then of yaw and pitch in degrees.
    sigma: tuple[float, float, float, float, float]
    worst_check_pixels: float
    moved_metres: float

    def to_json(self) -> dict[str, Json]:
        c = self.camera
        return {
            "camera": c.id, "position": list(c.position), "yawDeg": c.yaw, "pitchDeg": c.pitch, "sigma": list(self.sigma),
            "worstCheckPixels": self.worst_check_pixels, "movedMetres": self.moved_metres, "authoritative": False,
        }  # fmt: skip


def project(c: Camera, p: Space) -> tuple[float, float] | None:
    """None for a place that is not in front of the camera."""
    t, y = math.radians(c.pitch), math.radians(c.yaw)
    d = [p[i] - c.position[i] for i in range(3)]

    def dot(v: Space) -> float:
        return sum(a * b for a, b in zip(v, d, strict=True))

    right = dot((math.cos(y), 0.0, -math.sin(y)))
    up = dot((-math.sin(y) * math.sin(t), math.cos(t), -math.cos(y) * math.sin(t)))
    ahead = dot((-math.sin(y) * math.cos(t), -math.sin(t), -math.cos(y) * math.cos(t)))
    return (c.fx * (right / ahead) + c.cx, c.fy * (-up / ahead) + c.cy) if ahead > 1e-9 else None


def _off(c: Camera, s: Sight) -> float:
    at = project(c, s.place)
    return math.dist(at, s.pixel) if at else math.inf


def _checked(sights: Sequence[Sight]) -> None:
    need(len({s.name for s in sights}) == len(sights), "DUPLICATE_LANDMARK", "one place twice")
    fine = all(math.isfinite(v) for s in sights for v in (*s.place, *s.pixel, s.sigma)) and all(s.sigma > 0 for s in sights)
    need(fine, "LANDMARK_REFUSED", "a landmark needs finite places and an uncertainty")


def check_cameras(cameras: Sequence[Camera], sights: Sequence[Sight]) -> CameraAnswer:
    """Which of the claimed cameras explains the picture. Two that both do leave the question open."""
    _checked(sights)
    if len(sights) < 4:
        return CameraAnswer("too-few-landmarks", ())
    fits = []
    for c in cameras:
        off = [(_off(c, s), s.sigma) for s in sights]
        fits.append(CameraFit(c.id, math.sqrt(sum((e / s) ** 2 for e, s in off) / len(off)), max(e for e, _ in off)))
    fits.sort(key=lambda f: (f.rms_sigmas, f.camera))
    good = [f for f in fits if f.rms_sigmas <= SIGMAS]
    return CameraAnswer(None if len(good) == 1 else "camera-ambiguous" if good else "camera-mismatch", tuple(fits))


def _errors(c: Camera, sights: Sequence[Sight]) -> Floats | None:
    seen = [project(c, s.place) for s in sights]
    if any(p is None for p in seen):
        return None
    return np.array([(p[k] - s.pixel[k]) / s.sigma for p, s in zip(seen, sights, strict=True) if p for k in (0, 1)])


def _moved(c: Camera, by: Mapping[int, float] | Floats) -> Camera:
    step = [float(by[i]) if not isinstance(by, Mapping) else by.get(i, 0.0) for i in range(5)]
    x, y, z = (c.position[i] + step[i] for i in range(3))
    return replace(c, position=(x, y, z), yaw=c.yaw + step[3], pitch=c.pitch + step[4])


def find_pose(start: Camera, fit: Sequence[Sight], checks: Sequence[Sight], *, rounds: int = 50) -> Pose | str:
    """Place and direction of a camera whose lens is known, starting from the camera that the scene has. Or why not.

    Least squares after Levenberg and Marquardt. The held-back checks test the pose and never shape it.
    """
    _checked([*fit, *checks])
    if len(fit) < 4 or len(checks) < 2:
        return "too-few-landmarks"
    camera, damping = start, 1e-3
    now = _errors(camera, fit)
    if now is None:
        return "behind-the-camera"
    for _ in range(rounds):
        j = np.stack([(_steady(camera, fit, i, 1e-6) - _steady(camera, fit, i, -1e-6)) / 2e-6 for i in range(5)], 1)
        normal, slope = j.T @ j, j.T @ now
        if not np.isfinite(normal).all() or np.linalg.cond(normal) > 1e14:
            return "degenerate-landmarks"
        step = np.linalg.solve(normal + damping * np.diag(np.diag(normal)), -slope)
        trial = _moved(camera, step)
        after = _errors(trial, fit)
        if after is not None and after @ after <= now @ now:
            done = float(now @ now - after @ after) <= 1e-12 * (1 + float(now @ now)) and float(np.abs(step).max()) < 1e-9
            camera, now, damping = trial, after, max(damping / 10, 1e-12)
            if done:
                break
        else:
            damping *= 10
            if damping > 1e12:
                break
    j = np.stack([(_steady(camera, fit, i, 1e-6) - _steady(camera, fit, i, -1e-6)) / 2e-6 for i in range(5)], 1)
    normal = j.T @ j
    if not np.isfinite(normal).all() or np.linalg.cond(normal) > 1e14:
        return "degenerate-landmarks"
    sigma = np.sqrt(np.diag(np.linalg.inv(normal)))
    if float(sigma[:3].max()) > MAX_POSE[0] or float(sigma[3:].max()) > MAX_POSE[1]:
        return "too-uncertain"
    # Twice, because the pose itself is uncertain at the places that did not shape it.
    if any(_off(camera, s) > 2 * SIGMAS * s.sigma for s in (*fit, *checks)):
        return "reprojection-too-large"
    x, y, z, yaw, pitch = (float(v) for v in sigma)
    return Pose(camera, (x, y, z, yaw, pitch), max(_off(camera, s) for s in checks), math.dist(camera.position, start.position))


def _steady(c: Camera, sights: Sequence[Sight], i: int, by: float) -> Floats:
    found = _errors(_moved(c, {i: by}), sights)
    return np.full(2 * len(sights), np.nan) if found is None else found


def from_matrix(name: str, lens: tuple[float, float, float, float], world_from_camera: Sequence[Sequence[float]]) -> Camera:
    """A camera from a matrix with columns right, up, back and place, as the registered scenes (#292) have it.

    `Camera` has no roll. One that is turned about its own axis is refused, not straightened."""
    m = np.array(world_from_camera, dtype=np.float64)
    need(m.shape == (4, 4) and np.isfinite(m).all() and all(math.isfinite(v) for v in lens), "CAMERA_REFUSED", "a matrix or lens")
    turn = m[:3, :3]
    need(np.allclose(turn.T @ turn, np.eye(3), atol=1e-6) and np.linalg.det(turn) > 0, "CAMERA_REFUSED", "it stretches or mirrors")
    need(np.array_equal(m[3], [0, 0, 0, 1]) and min(lens[:2]) > 0, "CAMERA_REFUSED", "the last row or the focal length")
    need(abs(turn[1, 0]) < 1e-6, "ROLLED_CAMERA", "a camera that is rolled")
    yaw, pitch = math.degrees(math.atan2(-turn[2, 0], turn[0, 0])), math.degrees(math.asin(float(np.clip(turn[1, 2], -1, 1))))
    x, y, z = (float(v) for v in m[:3, 3])
    return Camera(name, *lens, (x, y, z), yaw, pitch)
