"""What the floor plan says: gaps between footprints, whose left is meant, and where something faces.

World frame: metres, right handed, Y up. The audience sits at +Z and looks upstage, to -Z. So stage left, the left of a
performer who faces them, is +X, and house left is -X. The front of an object is its local +Z and its own left its local
+X. A camera looks along its local -Z. This is how the product has it in `shared/spatial-meaning.ts`.
"""

import math
from collections.abc import Sequence
from dataclasses import dataclass

from ..data.scene import Scene, SceneObject
from ..errors import Refusal, need

type Flat = tuple[float, float]
#: Two lengths this close are the same length, in metres. The product's scorer uses the same number.
TOLERANCE = 1e-3
#: Two directions this close are the same, in degrees.
DEGREES = 0.1


def nano(value: float) -> float:
    return round(value, 9) + 0.0


def _clean(x: float, z: float) -> Flat:
    return round(x, 12) + 0.0, round(z, 12) + 0.0


def upright(o: SceneObject) -> bool:
    return o.rotation[0] % 360 == 0 and o.rotation[2] % 360 == 0


def turned(o: SceneObject, x: float, z: float) -> Flat:
    """A direction in the object's own frame as a direction in the world."""
    need(upright(o), "TILTED", f"{o.id} is tilted, so its own left and front are not on the floor")
    return _yaw(o.rotation[1], x, z)


def _yaw(degrees: float, x: float, z: float) -> Flat:
    a = math.radians(degrees)
    c, s = math.cos(a), math.sin(a)
    return _clean(x * c + z * s, -x * s + z * c)


def outline(o: SceneObject) -> list[Flat]:
    """The corners of the footprint in order, with its turn."""
    w, d = abs(o.size[0]) / 2, abs(o.size[1]) / 2
    corners = [turned(o, a, b) for a, b in ((-w, -d), (w, -d), (w, d), (-w, d))]
    return [(o.position[0] + x, o.position[2] + z) for x, z in corners]


def _nearest(p: Flat, a: Flat, b: Flat) -> Flat:
    dx, dz = b[0] - a[0], b[1] - a[1]
    long = dx * dx + dz * dz
    t = 0.0 if long == 0 else max(0.0, min(1.0, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dz) / long))
    return a[0] + t * dx, a[1] + t * dz


def _edges(corners: Sequence[Flat]) -> list[tuple[Flat, Flat]]:
    return list(zip(corners, [*corners[1:], corners[0]], strict=True))


def _apart(a: Sequence[Flat], b: Sequence[Flat]) -> bool:
    """Whether a line fits between the two: for boxes, one along an edge of either."""
    for (px, pz), (qx, qz) in (*_edges(a), *_edges(b)):
        nx, nz = pz - qz, qx - px
        one, two = [x * nx + z * nz for x, z in a], [x * nx + z * nz for x, z in b]
        if max(one) < min(two) or max(two) < min(one):
            return True
    return False


@dataclass(frozen=True, slots=True)
class Gap:
    metres: float
    #: From the first footprint straight to the second. None when they touch or overlap: then no shortest line exists.
    line: Flat | None


def gap(a: SceneObject, b: SceneObject) -> Gap:
    """The shortest line on the plan between two footprints, edge to edge. Heights are not looked at.

    For two convex outlines that are apart the direction of this line is unique, also when many lines have the same
    length. Moving one of them by d along it changes the gap by exactly d. In any other direction it does not.
    """
    one, two = outline(a), outline(b)
    if not _apart(one, two):
        return Gap(0.0, None)
    found = [(p, _nearest(p, *edge)) for p in one for edge in _edges(two)] + [(_nearest(p, *edge), p) for p in two for edge in _edges(one)]
    p, q = min(found, key=lambda pair: math.dist(*pair))
    far = math.dist(p, q)
    return Gap(far, None) if far < 1e-9 else Gap(far, _clean((q[0] - p[0]) / far, (q[1] - p[1]) / far))


def centres(a: SceneObject, b: SceneObject) -> Gap:
    dx, dz = b.position[0] - a.position[0], b.position[2] - a.position[2]
    far = math.hypot(dx, dz)
    return Gap(far, None) if far < 1e-9 else Gap(far, _clean(dx / far, dz / far))


def facing(o: SceneObject) -> Flat:
    return turned(o, 0, -1 if o.kind == "camera" else 1)


def bearing(o: SceneObject, to: Flat) -> float:
    """The turn about Y, in degrees, that makes the front of `o` point along `to`."""
    x, z = to if o.kind != "camera" else (-to[0], -to[1])
    return round(math.degrees(math.atan2(x, z)), 6) + 0.0


def aim(camera: SceneObject, at: SceneObject) -> tuple[float, float, float]:
    """The turns that put the middle of an object on the axis of a camera that is not rolled."""
    need(camera.rotation[2] % 360 == 0, "TILTED", f"{camera.id} is rolled")
    dx, dy, dz = (b - a for a, b in zip(camera.position, at.position, strict=True))
    flat = math.hypot(dx, dz)
    need(flat > 1e-9, "OVERLAP", f"{at.id} is straight above or below {camera.id}")
    return round(math.degrees(math.atan2(dy, flat)), 6) + 0.0, bearing(camera, (dx, dz)), 0.0


def looking(camera: SceneObject) -> tuple[float, float, float]:
    """Where a camera looks: turns about x, then y, then z, of its local -Z."""
    a, b, c = (math.radians(v) for v in camera.rotation)
    x, y, z = 0.0, math.sin(a), -math.cos(a)
    x, z = x * math.cos(b) + z * math.sin(b), -x * math.sin(b) + z * math.cos(b)
    return x * math.cos(c) - y * math.sin(c), x * math.sin(c) + y * math.cos(c), z


#: Words with one direction each, whoever looks.
FIXED: dict[str, tuple[float, float, float]] = {
    "up": (0, 1, 0), "down": (0, -1, 0), "upstage": (0, 0, -1), "downstage": (0, 0, 1), "stage-left": (1, 0, 0), "stage-right": (-1, 0, 0),
    "house-left": (-1, 0, 0), "house-right": (1, 0, 0), "+x": (1, 0, 0), "-x": (-1, 0, 0), "+y": (0, 1, 0), "-y": (0, -1, 0), "+z": (0, 0, 1),
    "-z": (0, 0, -1),
}  # fmt: skip
_LOCAL: dict[str, Flat] = {
    "left": (1, 0),
    "right": (-1, 0),
    "forward": (0, 1),
    "backward": (0, -1),
    "+x": (1, 0),
    "-x": (-1, 0),
    "+z": (0, 1),
    "-z": (0, -1),
}


def direction(word: str, frame: str, scene: Scene, heading: float | None = None) -> tuple[float, float, float]:
    """A word in a frame as a direction in the world."""
    if frame.startswith("object:"):
        o = scene.by_id()[frame.removeprefix("object:")]
        x, z = _LOCAL[word]
        # Left of a camera is left in its picture, and its front is its lens.
        if o.kind == "camera" and word in ("left", "right", "forward", "backward"):
            x, z = -x, -z
        x, z = turned(o, x, z)
        return x, 0.0, z
    if frame.startswith("camera:") or frame == "viewer":
        side = {"left": -1, "right": 1}.get(word)
        if side is None:
            # Forward is away from one viewer and towards another way of saying it.
            raise Refusal("RELATION_UNSUPPORTED", f"{word} in the view of somebody has two readings")
        if frame == "viewer":
            assert heading is not None  # noqa: S101 - the caller has asked for it
            x, z = _yaw(heading, side, 0)
        else:
            x, z = _across(scene.by_id()[frame.removeprefix("camera:")], side)
        return x, 0.0, z
    return FIXED[word]


def _across(camera: SceneObject, side: int) -> Flat:
    """Right in the picture, on the floor. Looking up or down doesn't change it. A camera that is rolled has none."""
    need(camera.rotation[2] % 360 == 0, "TILTED", f"{camera.id} is rolled")
    return _yaw(camera.rotation[1], side, 0)
