"""From the room to the pixels of a stored picture, and as far back as a pixel goes: to a line, until something gives the depth."""

import math
from collections.abc import Sequence
from dataclasses import dataclass, field

from ...canonical import Json, digest_of
from ...errors import Refusal, need
from ...vision.camera import Camera, project
from ...vision.frame import Box, Frame, to_source
from .chain import FARTHEST, Place, Point, Rigid, arrive

type Pixel = tuple[float, float]


def from_source(p: Pixel, frame: Frame, crops: Sequence[Box] = ()) -> Pixel:
    """From the upright source image to the innermost crop: `vision.frame.to_source` the other way round."""
    inner = (crops[-1][2], crops[-1][3]) if crops else (float(frame.width), float(frame.height))
    to_source((0.0, 0.0), frame, crops)  # Refuses a wrong frame or crop.
    w, h = float(frame.width), float(frame.height)
    x, y = p
    x, y = {1: (x, y), 2: (w - x, y), 3: (w - x, h - y), 4: (x, h - y), 5: (y, x), 6: (y, h - x), 7: (w - y, h - x), 8: (w - y, x)}[frame.orientation]
    if frame.origin == "bottom-left":
        y = h - y
    x, y = x - sum(c[0] for c in crops), y - sum(c[1] for c in crops)
    need(-1e-6 <= x <= inner[0] + 1e-6 and -1e-6 <= y <= inner[1] + 1e-6, "OUTSIDE_THE_PICTURE", "the picture doesn't reach that far")
    return min(inner[0], max(0.0, x)), min(inner[1], max(0.0, y))


@dataclass(frozen=True, slots=True)
class Doubt:
    """The largest error of each part of a camera: metres, degrees and pixels."""

    place: float = 0.0
    yaw: float = 0.0
    pitch: float = 0.0
    pixel: float = 0.0


@dataclass(frozen=True, slots=True)
class View:
    """A step from the room to a picture. `back` needs a depth or a plane, so by itself it is always refused."""

    id: str
    source: str
    target: str
    camera: Camera
    frame: Frame
    crops: tuple[Box, ...]
    #: Metres in front of the lens. Nothing nearer is drawn.
    near: float
    input: str
    doubt: Doubt = Doubt()
    purposes: tuple[str, ...] = ()
    #: Of `record()`. Computed once, because every point that comes through carries it.
    digest: str = field(init=False, repr=False, compare=False)

    def __post_init__(self) -> None:
        c, d = self.camera, self.doubt
        numbers = (c.fx, c.fy, c.cx, c.cy, *c.position, c.yaw, c.pitch, self.near, d.place, d.yaw, d.pitch, d.pixel)
        need(all(math.isfinite(v) for v in numbers) and min(c.fx, c.fy) > 0, "CAMERA_REFUSED", "a camera")
        need(
            abs(c.pitch) <= 90 and self.near > 0 and min(d.place, d.yaw, d.pitch, d.pixel) >= 0, "CAMERA_REFUSED", "a tilt, a near plane or an error"
        )
        to_source((0.0, 0.0), self.frame, self.crops)
        object.__setattr__(self, "digest", digest_of(self.record()))

    def record(self) -> dict[str, Json]:
        c, f, d = self.camera, self.frame, self.doubt
        return {
            "id": self.id, "source": self.source, "target": self.target, "input": self.input, "near": self.near,
            "camera": [c.fx, c.fy, c.cx, c.cy, *c.position, c.yaw, c.pitch], "frame": [f.width, f.height, f.origin, f.orientation],
            "crops": self.crops, "doubt": [d.place, d.yaw, d.pitch, d.pixel], "purposes": sorted(self.purposes),
        }  # fmt: skip

    def ahead(self, at: Sequence[float]) -> float:
        """Metres in front of the lens, along its axis."""
        return _ahead(self.camera, at)

    def forward(self, p: Point) -> Point:
        need(p.frame == self.source and len(p.at) == 3, "WRONG_FRAME", f"{self.id} takes places of {self.source}")
        pixel = from_source(_pixel(self.camera, p.at, self.near), self.frame, self.crops)

        need(math.isfinite(p.error) and p.error >= 0, "NUMBER_REFUSED", "invalid position uncertainty")
        c = self.camera
        relative = tuple(a - b for a, b in zip(p.at, c.position, strict=True))
        moved = p.error + self.doubt.place + _orientation_delta(self.doubt) * math.hypot(*relative)
        off = self.doubt.pixel
        if moved:
            ahead = self.ahead(p.at)
            depth_min = ahead - moved
            need(depth_min >= self.near and depth_min > 1e-9, "TOO_UNCERTAIN", "possible depth crosses the near plane")
            right, up, _ = _axes(c)
            # For a camera coordinate q/d, all jointly possible ratios differ by
            # at most r * (1 + |q/d|) / (d-r), where r bounds each coordinate change.
            dx = c.fx * moved * (1 + abs(math.sumprod(right, relative)) / ahead) / depth_min
            dy = c.fy * moved * (1 + abs(math.sumprod(up, relative)) / ahead) / depth_min
            off += math.hypot(dx, dy)
        self._inside(pixel, off)
        return arrive(p, self, self.target, pixel, error=off)

    def back(self, p: Point) -> Point:
        raise Refusal("DEPTH_NEEDED", "a pixel is a line in the room; give a depth or a plane")

    def _inside(self, pixel: Pixel, radius: float) -> None:
        need(math.isfinite(radius) and radius >= 0, "NUMBER_REFUSED", "invalid image uncertainty")
        width, height = (self.crops[-1][2], self.crops[-1][3]) if self.crops else (self.frame.width, self.frame.height)
        x, y = pixel
        need(radius <= min(x, y, width - x, height - y), "TOO_UNCERTAIN", "the image does not cover the uncertainty footprint")

    def _uncertain_ray(self, p: Point) -> tuple[Place, Place, float]:
        origin, ray = self.ray(p)
        need(math.isfinite(p.error) and p.error >= 0, "NUMBER_REFUSED", "invalid pixel uncertainty")
        radius = p.error + self.doubt.pixel
        self._inside((p.at[0], p.at[1]), radius)
        # EXIF transforms and crops preserve pixel distances. Angular error
        # rotates the nominal ray and the pixel offset contributes its own length.
        spread = _orientation_delta(self.doubt) * math.hypot(*ray) + radius / min(self.camera.fx, self.camera.fy)
        return origin, ray, spread

    def ray(self, p: Point) -> tuple[Place, Place]:
        """Where the line of a pixel starts, and its direction with a length of one metre along the axis of the lens."""
        need(p.frame == self.target and len(p.at) == 2, "WRONG_FRAME", f"{self.id} turns back pixels of {self.target}")
        return _ray(self.camera, to_source((p.at[0], p.at[1]), self.frame, self.crops))

    def segment(self, a: Place, b: Place) -> tuple[Pixel, Pixel] | None:
        """A straight edge in the upright picture, cut at the near plane. None if all of it is behind that. It may leave the picture."""
        da, db = self.ahead(a) - self.near, self.ahead(b) - self.near
        if da < 0 and db < 0:
            return None
        cut = tuple(x + (y - x) * da / (da - db) for x, y in zip(a, b, strict=True)) if (da < 0) != (db < 0) else None
        ends = [cut if d < 0 and cut else p for p, d in ((a, da), (b, db))]
        # The cut can end a rounding error before the plane.
        drawn = [project(self.camera, (e[0], e[1], e[2])) for e in ends]
        return (drawn[0], drawn[1]) if drawn[0] and drawn[1] else None


def _axes(c: Camera) -> tuple[Place, Place, Place]:
    """Right, up and ahead, as `vision.camera.project` has them."""
    t, y = math.radians(c.pitch), math.radians(c.yaw)
    return (
        (math.cos(y), 0.0, -math.sin(y)),
        (-math.sin(y) * math.sin(t), math.cos(t), -math.cos(y) * math.sin(t)),
        (-math.sin(y) * math.cos(t), -math.sin(t), -math.cos(y) * math.cos(t)),
    )


def _ahead(c: Camera, at: Sequence[float]) -> float:
    return math.sumprod(_axes(c)[2], [a - b for a, b in zip(at, c.position, strict=True)])


def _pixel(c: Camera, at: Place, near: float) -> Pixel:
    found = project(c, (at[0], at[1], at[2])) if _ahead(c, at) >= near else None
    if found is None:
        raise Refusal("BEHIND_THE_LENS", "not in front of the camera")
    return found


def _orientation_delta(doubt: Doubt) -> float:
    """Maximum chord per unit length under a yaw and pitch change."""
    angle = min(180.0, doubt.yaw + doubt.pitch)
    return 2 * math.sin(math.radians(angle) / 2)


def _ray(c: Camera, upright: Pixel) -> tuple[Place, Place]:
    right, up, ahead = _axes(c)
    a, b = (upright[0] - c.cx) / c.fx, -(upright[1] - c.cy) / c.fy
    return c.position, tuple(a * r + b * u + f for r, u, f in zip(right, up, ahead, strict=True))


def at_depth(view: View, p: Point, metres: float, error: float, *, purpose: str = "") -> Point:
    """With a measured depth along the axis of the lens."""
    need(not view.purposes or purpose in view.purposes, "PURPOSE_REFUSED", "view not released for this use")
    need(
        math.isfinite(metres) and math.isfinite(error) and view.near <= metres <= FARTHEST and error >= 0,
        "DEPTH_REFUSED",
        "a bounded depth in front of the lens",
    )
    need(view.near <= metres - error and metres + error <= FARTHEST, "TOO_UNCERTAIN", "the depth interval crosses a supported limit")
    origin, ray, spread = view._uncertain_ray(p)
    found = tuple(a + b * metres for a, b in zip(origin, ray, strict=True))
    radius = view.doubt.place + error * math.hypot(*ray) + (metres + error) * spread
    return arrive(p, view, view.source, found, error=radius)


def on_plane(view: View, p: Point, plane: Rigid, *, error: float = 0.0, steepest: float = 1.0, purpose: str = "") -> Point:
    """Where the line of a pixel meets a plane that is known, such as the floor. `error` is how far off the plane may be, in metres.

    A line that meets it at less than `steepest` degrees is refused: there a pixel covers metres.
    """
    need(plane.flat and plane.target == view.source, "WRONG_FRAME", f"a plane in {view.source}")
    need(all(not step.purposes or purpose in step.purposes for step in (view, plane)), "PURPOSE_REFUSED", "view or plane not released for this use")
    need(
        math.isfinite(error) and error >= 0 and math.isfinite(steepest) and 0 < steepest <= 90, "PLANE_REFUSED", "invalid plane error or angle limit"
    )
    normal = plane.normal
    unit = math.hypot(*normal)
    n = tuple(v / unit for v in normal)
    origin, ray, spread = view._uncertain_ray(p)
    length = math.hypot(*ray)
    cosine_limit = math.sin(math.radians(steepest))
    denominator = math.sumprod(n, ray)
    need(abs(denominator) >= cosine_limit * length, "PLANE_TOO_FLAT", "the line runs along the plane")
    depth = math.sumprod(n, [a - b for a, b in zip(plane.origin, origin, strict=True)]) / denominator
    need(depth >= view.near and depth * length <= FARTHEST, "BEHIND_THE_LENS", "the plane is not in front of the camera there")
    nominal = tuple(a + b * depth for a, b in zip(origin, ray, strict=True))
    sheet = plane.back(Point(view.source, nominal))

    minimum = abs(denominator) - spread
    reach = length + spread
    need(minimum >= cosine_limit * reach, "TOO_UNCERTAIN", "a possible ray runs along the plane")
    # Keep the authored normal fixed. With survey controls, the plane's positional
    # error can grow by at most 2e / control spacing as the intersection moves.
    growth = 0.0 if plane.controls is None else 2 * plane.error / (plane.scale * math.dist(*plane.controls))
    coupling = growth * reach / minimum
    need(coupling < 1, "TOO_UNCERTAIN", "plane calibration uncertainty has no finite intersection bound")
    shift = view.doubt.place + depth * spread
    numerator = error + plane.off(sheet.at) + shift
    depth_error = (numerator + growth * shift) / (minimum * (1 - coupling))
    need(
        depth - depth_error >= view.near and (depth + depth_error) * reach <= FARTHEST,
        "TOO_UNCERTAIN",
        "the possible intersection crosses a supported depth limit",
    )
    found = arrive(p, view, view.source, nominal, error=shift + depth_error * reach)
    plane.back(found)
    return arrive(found, plane, view.source, found.at, error=found.error)
