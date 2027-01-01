"""Flat-surface display planning. Geometry is expressed in metres and projector pixels."""

from dataclasses import dataclass
from fractions import Fraction
from itertools import combinations
from math import ceil, cos, floor, hypot, isfinite, radians, sin
from typing import Literal

import numpy as np
from numpy.typing import NDArray

from ...errors import need
from ...scientific.light import END_M, blocked
from ...vision.camera import Camera, Sight, project

type XY = tuple[float, float]
type Point = tuple[float, float, float]
type Polygon = tuple[XY, ...]
type Triangle = tuple[Point, Point, Point]
type Array = NDArray[np.float64]
type State = Literal["sampled", "hold", "failed"]

EPS = 1e-10
MAX_WORK = 250_000
GRID = 5
_CONTROL_PLANE_TOL_M = 0.001


@dataclass(frozen=True, slots=True)
class Rect:
    left: float
    top: float
    right: float
    bottom: float

    def polygon(self) -> Polygon:
        return (self.left, self.top), (self.right, self.top), (self.right, self.bottom), (self.left, self.bottom)


@dataclass(frozen=True, slots=True)
class Surface:
    id: str
    revision: str
    units: str
    centre: Point
    right: Point
    up: Point
    normal: Point
    width: Fraction
    height: Fraction
    warp_metres: Fraction = Fraction(0)


@dataclass(frozen=True, slots=True)
class Content:
    raster: tuple[int, int]
    crop: Rect
    pixel_aspect: Fraction = Fraction(1)


@dataclass(frozen=True, slots=True)
class Viewer:
    id: str
    point: Point
    required: bool = True
    max_angle_deg: float = 80


@dataclass(frozen=True, slots=True)
class Region:
    id: str
    bounds: Rect
    required: bool = True
    minimum_lux: float | None = None
    calibrated_lux: float | None = None
    photometry_source: str | None = None
    minimum_ppd: float | None = None


@dataclass(frozen=True, slots=True)
class Led:
    pitch_m: Fraction | None
    cabinet_pixels: tuple[int, int] | None = None


@dataclass(frozen=True, slots=True)
class Calibration:
    source: str
    targets: tuple[Sight, ...]
    max_error_px: float
    surface_revision: str | None = None


@dataclass(frozen=True, slots=True)
class Tile:
    id: str
    camera: Camera
    raster: tuple[int, int]
    region: Rect
    throw_range: XY | None
    calibration: Calibration | None
    mirrored: bool = False


@dataclass(frozen=True, slots=True)
class ProjectorReading:
    id: str
    reason: str | None
    corners: tuple[Point | None, ...]
    control_error_px: float | None
    footprint: Polygon
    square_on_distance_m: XY | None = None


@dataclass(frozen=True, slots=True)
class ViewReading:
    id: str
    distance_m: float
    worst_angle_deg: float
    visible_samples: int
    samples: int
    worst_ppd: float | None
    worst_ppd_xy: XY | None = None


@dataclass(frozen=True, slots=True)
class RegionReading:
    id: str
    geometric_coverage: float | None
    overlap_fraction: float | None
    region_error: float | None
    lit_samples: int | None
    brightness: str
    views: tuple[ViewReading, ...]


@dataclass(frozen=True, slots=True)
class Plan:
    revision: str
    surface: str
    state: State
    raster: tuple[int, int] | None
    cabinets: tuple[int, int] | None
    active_metres: tuple[Fraction, Fraction] | None
    content_rect: Rect
    projectors: tuple[ProjectorReading, ...]
    regions: tuple[RegionReading, ...]
    findings: tuple[str, ...]
    work: int
    source_fraction: float
    continuous_visibility: Literal[False] = False


def _clamp(x: float) -> float:
    return min(1.0, max(0.0, x))


def _point(x: Point) -> bool:
    return len(x) == 3 and all(isfinite(a) and abs(a) <= 1e6 for a in x)


def _rect(r: Rect) -> bool:
    return (
        isinstance(r, Rect)
        and all(type(value) in (float, int) for value in (r.left, r.top, r.right, r.bottom))
        and 0 <= r.left < r.right <= 1
        and 0 <= r.top < r.bottom <= 1
        and (r.right - r.left) * (r.bottom - r.top) > 0
    )


def _raster(shape: tuple[int, int]) -> bool:
    return len(shape) == 2 and all(type(n) is int and 0 < n <= 65536 for n in shape)


def _digest(value: str) -> bool:
    return isinstance(value, str) and len(value) == 64 and all(c in "0123456789abcdef" for c in value)


def _coord(array: Array) -> Point:
    return float(array[0]), float(array[1]), float(array[2])


def _world(surface: Surface, at: XY) -> Array:
    x, y = at
    centre, right, up = np.asarray((surface.centre, surface.right, surface.up), dtype=np.float64)
    return np.asarray(centre + (x - 0.5) * float(surface.width) * right + (0.5 - y) * float(surface.height) * up, dtype=np.float64)


def _axes(camera: Camera) -> tuple[Array, Array, Array]:
    yaw, tilt = radians(camera.yaw), radians(camera.pitch)
    sy, cy, st, ct = sin(yaw), cos(yaw), sin(tilt), cos(tilt)
    return np.array([cy, 0, -sy]), np.array([-sy * st, ct, -cy * st]), np.array([-sy * ct, -st, -cy * ct])


def _clip(poly: Polygon, edges: Polygon) -> Polygon:
    """Clip a convex polygon by positively oriented 2D boundary edges."""
    for (ax, ay), (bx, by) in zip(edges, edges[1:] + edges[:1], strict=True):
        if not poly:
            break
        out: list[XY] = []
        for p, q in zip(poly, poly[1:] + poly[:1], strict=True):
            d = (bx - ax) * (p[1] - ay) - (by - ay) * (p[0] - ax)
            e = (bx - ax) * (q[1] - ay) - (by - ay) * (q[0] - ax)
            if d >= 0:
                out.append(p)
            if (d >= 0) != (e >= 0):
                k = d / (d - e)
                out.append((p[0] + k * (q[0] - p[0]), p[1] + k * (q[1] - p[1])))
        poly = tuple(out)
    return poly


def _area(poly: Polygon) -> float:
    if len(poly) < 3:
        return 0
    x, y = poly[0]
    return sum((a - x) * (d - y) - (b - y) * (c - x) for (a, b), (c, d) in zip(poly[1:-1], poly[2:], strict=True)) / 2


def _cover(parts: tuple[Polygon, ...], bounds: Rect, content: Rect) -> tuple[float, float]:
    area = (bounds.right - bounds.left) * (bounds.bottom - bounds.top)
    clipped = tuple(q for p in parts if _area(q := _clip(_clip(p, bounds.polygon()), content.polygon())) > EPS * area)
    gross = sum(_area(p) for p in clipped)
    net = 0.0
    for n in range(1, len(clipped) + 1):
        for combination in combinations(clipped, n):
            poly = combination[0]
            for other in combination[1:]:
                poly = _clip(poly, other)
            net += _area(poly) if n % 2 else -_area(poly)
    return _clamp(net / area), max(0.0, (gross - net) / area)


def _tile(surface: Surface, tile: Tile) -> ProjectorReading:
    camera, cal = tile.camera, tile.calibration
    unknown = ProjectorReading(tile.id, "missing-calibration", (), None, ())
    if tile.mirrored:
        return ProjectorReading(tile.id, "unsupported-mirror", (), None, ())
    if tile.throw_range is None or cal is None:
        return unknown
    if cal.surface_revision is not None and cal.surface_revision != surface.revision:
        return ProjectorReading(tile.id, "stale-control-registration", (), None, ())
    low, high = tile.throw_range
    width = float(surface.width) * (tile.region.right - tile.region.left)
    allowed_distance = (low * width, high * width)
    if not low <= camera.fx / tile.raster[0] <= high:
        return ProjectorReading(tile.id, "incompatible-throw", (), None, (), allowed_distance)
    pixels = tuple(project(camera, s.place) for s in cal.targets)
    if any(p is None for p in pixels):
        return ProjectorReading(tile.id, "control-behind-projector", (), None, ())
    offsets = np.asarray([s.place for s in cal.targets]) - np.asarray(surface.centre)
    if np.max(np.abs(offsets @ np.asarray(surface.normal))) > _CONTROL_PLANE_TOL_M:
        return ProjectorReading(tile.id, "controls-off-surface-plane", (), None, ())
    coordinates = offsets @ np.asarray([surface.right, surface.up]).T
    if len(np.unique(coordinates, axis=0)) < 4 or np.linalg.matrix_rank(coordinates - coordinates[0], tol=EPS) != 2:
        return ProjectorReading(tile.id, "controls-do-not-span-plane", (), None, ())
    worst = max(hypot(p[0] - s.pixel[0], p[1] - s.pixel[1]) for p, s in zip(pixels, cal.targets, strict=True) if p is not None)
    if worst > cal.max_error_px:
        return ProjectorReading(tile.id, "calibration-residual", (), worst, ())
    right, up, ahead = _axes(camera)
    centre, norm, pos = np.asarray(surface.centre), np.asarray(surface.normal), np.asarray(camera.position)
    depth = float((centre - pos) @ norm)
    if depth >= -END_M:
        return ProjectorReading(tile.id, "projector-behind-surface", (), worst, ())
    corners = []
    for u, v in Rect(0, 0, *tile.raster).polygon():
        ray = ahead + (u - camera.cx) / camera.fx * right - (v - camera.cy) / camera.fy * up
        den = float(ray @ norm)
        corners.append(_coord(pos + depth / den * ray) if den < -EPS else None)
    # Crossing the lens horizon has no bounded quadrilateral in this reference.
    if any(p is None for p in corners):
        return ProjectorReading(tile.id, "unsupported-lens-horizon", tuple(corners), worst, ())
    face_right, face_up = np.asarray(surface.right), np.asarray(surface.up)
    polygon = tuple(
        (
            0.5 + float((np.asarray(p) - centre) @ face_right) / float(surface.width),
            0.5 - float((np.asarray(p) - centre) @ face_up) / float(surface.height),
        )
        for p in corners
        if p is not None
    )
    if _area(polygon) < 0:
        polygon = polygon[::-1]
    return ProjectorReading(tile.id, None, tuple(corners), worst, _clip(polygon, tile.region.polygon()), allowed_distance)


def _cast(origin: Point, points: Array, faces: Array) -> tuple[Array, Array, NDArray[np.bool_]]:
    start = np.broadcast_to(np.asarray(origin, dtype=np.float64), points.shape)
    delta = points - start
    ranges = np.linalg.norm(delta, axis=1)
    valid = ranges > END_M
    direction = np.divide(delta, ranges[:, None], out=np.zeros_like(delta), where=valid[:, None])
    direction[~valid] = (1, 0, 0)
    visible = valid & ~blocked(start, direction, ranges, faces)
    return direction, ranges, visible


def _inside(rect: Rect, p: XY) -> bool:
    return rect.left - EPS <= p[0] <= rect.right + EPS and rect.top - EPS <= p[1] <= rect.bottom + EPS


def _sample_density(surface: Surface, uv: XY, tiles: tuple[Tile, ...], sx: float, sy: float) -> XY:
    if not tiles:
        return sx, sy
    centre = _world(surface, uv)
    delta = 0.001
    neighbors = (centre + delta * np.asarray(surface.right), centre + delta * np.asarray(surface.up))
    choices: list[XY] = []
    for tile in tiles:
        pixel = project(tile.camera, _coord(centre))
        if not _inside(tile.region, uv) or pixel is None or not _inside(Rect(0, 0, 1, 1), (pixel[0] / tile.raster[0], pixel[1] / tile.raster[1])):
            continue
        x, y = (project(tile.camera, _coord(point)) for point in neighbors)
        if x is not None and y is not None:
            choices.append((hypot(x[0] - pixel[0], x[1] - pixel[1]) / delta, hypot(y[0] - pixel[0], y[1] - pixel[1]) / delta))
    if not choices:
        return 0, 0
    return min(sx, *(p[0] for p in choices)), min(sy, *(p[1] for p in choices))


def _view(surface: Surface, view: Viewer, points: Array, density: Array, faces: Array) -> ViewReading:
    directions, ranges, clear = _cast(view.point, points, faces)
    normal = np.asarray(surface.normal)
    cosines = np.clip(-directions @ normal, -1, 1)
    seen = clear & (cosines >= cos(radians(view.max_angle_deg)))
    known = seen & np.all(density > 0, axis=1)
    angular = []
    for axis, vector in enumerate((surface.right, surface.up)):
        if not np.any(known):
            break
        next_point = points[known] + np.asarray(vector) / density[known, axis][:, None] - np.asarray(view.point)
        ray = directions[known]
        spread = np.degrees(np.arctan2(np.linalg.norm(np.cross(ray, next_point), axis=1), np.einsum("ij,ij->i", ray, next_point)))
        if np.all(spread > EPS):
            angular.append(float(1 / spread.max()))
    angle = float(np.degrees(np.arccos(cosines)).max())
    sampled_axes = (angular[0], angular[1]) if len(angular) == 2 else None
    return ViewReading(view.id, float(ranges.min()), angle, int(seen.sum()), len(points), min(sampled_axes) if sampled_axes else None, sampled_axes)


def _brightness(region: Region) -> str:
    if region.minimum_lux is None:
        return "unmeasured" if region.photometry_source is None else "provided"
    if region.photometry_source is None or region.calibrated_lux is None:
        return "unknown"
    return "meets-stated-minimum" if region.calibrated_lux >= region.minimum_lux else "below-stated-minimum"


def _valid_tile(tile: Tile) -> bool:
    c, cal, lens = tile.camera, tile.calibration, tile.throw_range
    return (
        _raster(tile.raster)
        and _rect(tile.region)
        and _point(c.position)
        and all(isfinite(x) for x in (c.fx, c.fy, c.cx, c.cy, c.yaw, c.pitch))
        and 0 < c.fx <= 1e6
        and 0 < c.fy <= 1e6
        and (lens is None or (all(isfinite(r) for r in lens) and 0 < lens[0] <= lens[1]))
        and (
            cal is None
            or (
                _digest(cal.source)
                and (cal.surface_revision is None or _digest(cal.surface_revision))
                and 4 <= len(cal.targets) <= 32
                and 0 < cal.max_error_px <= 100
                and len({s.name for s in cal.targets}) == len(cal.targets)
                and all(_point(s.place) and all(isfinite(px) for px in s.pixel) for s in cal.targets)
            )
        )
    )


def plan(
    surface: Surface,
    content: Content,
    viewers: tuple[Viewer, ...],
    regions: tuple[Region, ...],
    *,
    led: Led | None = None,
    tiles: tuple[Tile, ...] = (),
    occluders: tuple[Triangle, ...] = (),
    max_work: int = MAX_WORK,
    expected_revision: str | None = None,
) -> Plan:
    """Plan one planar surface, using exact frustum polygons and sampled line-of-sight witnesses."""
    error = "DISPLAY_REFUSED"
    need(
        surface.units == "m" and _digest(surface.revision) and all(_point(v) for v in (surface.centre, surface.right, surface.up, surface.normal)),
        error,
        "surface needs metre coordinates and a frozen revision",
    )
    need(
        expected_revision is None or expected_revision == surface.revision,
        "STALE_DISPLAY",
        "the surface belongs to a different frozen scene revision",
    )
    need(
        all(isinstance(x, Fraction) and Fraction(1, 1000) <= x <= 1000 for x in (surface.width, surface.height))
        and isinstance(surface.warp_metres, Fraction)
        and surface.warp_metres >= 0,
        error,
        "invalid surface dimensions",
    )
    basis = np.asarray([surface.right, surface.up, surface.normal])
    need(bool(np.allclose(basis @ basis.T, np.eye(3), rtol=0, atol=EPS) and np.linalg.det(basis) > 0), error, "surface basis is mirrored or skewed")
    need(
        (led is not None) != bool(tiles) and _raster(content.raster) and _rect(content.crop)
        and isinstance(content.pixel_aspect, Fraction)
        and 0 < content.pixel_aspect.numerator <= 65536 and content.pixel_aspect.denominator <= 65536,
        error,
        "one display type, a valid content aperture and an exact pixel aspect are required",
    )  # fmt: skip
    work = len(regions) * GRID * GRID * (len(viewers) + len(tiles)) * max(1, len(occluders))
    need(
        type(max_work) is int
        and 0 < max_work <= MAX_WORK
        and work <= max_work
        and 1 <= len(regions) <= 64
        and 1 <= len(viewers) <= 128
        and len(tiles) <= 4
        and len(occluders) <= 4096,
        "DISPLAY_BUDGET",
        "region, ray or tile budget exceeded",
    )
    for ids in ([v.id for v in viewers], [r.id for r in regions], [t.id for t in tiles]):
        need(len(ids) == len(set(ids)) and all(i.strip() for i in ids), error, "missing or duplicate ID")
    need(
        all(_valid_tile(t) for t in tiles) and all(_point(v.point) and 0 < v.max_angle_deg < 90 for v in viewers),
        error,
        "invalid viewer or projector",
    )
    need(
        all(
            _rect(r.bounds)
            and (r.minimum_ppd is None or (type(r.minimum_ppd) in (float, int) and isfinite(r.minimum_ppd) and r.minimum_ppd > 0))
            and all(x is None or (isfinite(x) and x >= 0) for x in (r.minimum_lux, r.calibrated_lux))
            and (
                (r.calibrated_lux is None and r.photometry_source is None)
                or (r.calibrated_lux is not None and r.photometry_source is not None and _digest(r.photometry_source))
            )
            for r in regions
        ),
        error,
        "invalid region, photometry or angular sampling requirement",
    )
    need(
        all(
            len(t) == 3 and all(_point(p) for p in t) and np.linalg.norm(np.cross(np.subtract(t[1], t[0]), np.subtract(t[2], t[0]))) > 0
            for t in occluders
        ),
        error,
        "invalid occlusion geometry",
    )
    crop, w, h = content.crop, float(surface.width), float(surface.height)
    source_fraction = (crop.right - crop.left) * (crop.bottom - crop.top)
    pixels_x, pixels_y = content.raster[0] * (crop.right - crop.left), content.raster[1] * (crop.bottom - crop.top)
    aspect = float(content.pixel_aspect)
    size = min(w / (pixels_x * aspect), h / pixels_y)
    margin_x, margin_y = max(0.0, (1 - pixels_x * aspect * size / w) / 2), max(0.0, (1 - pixels_y * size / h) / 2)
    fit = Rect(margin_x, margin_y, 1 - margin_x, 1 - margin_y)
    if surface.warp_metres:
        return Plan(surface.revision, surface.id, "hold", None, None, None, fit, (), (), ("unsupported-warp",), 0, source_fraction)
    findings = []
    raster = cabinets = active = None
    if led is not None:
        pitch = led.pitch_m
        if pitch is None:
            findings.append("unknown-pitch")
        else:
            need(isinstance(pitch, Fraction) and Fraction(1, 100_000) <= pitch <= 1, error, "invalid pixel pitch")
            x, y = surface.width / pitch, surface.height / pitch
            if led.cabinet_pixels is not None:
                need(_raster(led.cabinet_pixels), error, "invalid cabinet raster")
                cx, cy = led.cabinet_pixels
                cabinets = ceil(x / cx), ceil(y / cy)
                raster = cabinets[0] * cx, cabinets[1] * cy
            else:
                raster = floor(x), floor(y)
            if _raster(raster):
                active = raster[0] * pitch, raster[1] * pitch
                if active != (surface.width, surface.height):
                    findings.append("active-area-needs-confirmation")
            else:
                findings.append("active-raster-unresolved")
                raster = None
    optics = tuple(_tile(surface, t) for t in tiles)
    findings.extend(f"{t.id}: {t.reason}" for t in optics if t.reason)
    physical_known = all(t.reason is None for t in optics) and (led is None or active == (surface.width, surface.height))
    good = tuple(t for t, r in zip(tiles, optics, strict=True) if r.reason is None)
    parts = tuple(t.footprint for t in optics if t.footprint) if tiles else (Rect(0, 0, 1, 1).polygon(),)
    faces = np.asarray(occluders, dtype=np.float64).reshape(-1, 3, 3)
    sx, sy = 1 / (size * aspect), 1 / size
    if led and led.pitch_m:
        pitch_density = float(1 / led.pitch_m)
        sx, sy = min(sx, pitch_density), min(sy, pitch_density)
    reports = []
    failed = any(t.reason in ("incompatible-throw", "calibration-residual", "projector-behind-surface", "control-behind-projector") for t in optics)
    held = not physical_known
    for region in regions:
        b = region.bounds
        uv = tuple((float(x), float(y)) for x in np.linspace(b.left, b.right, GRID) for y in np.linspace(b.top, b.bottom, GRID))
        points = np.asarray([_world(surface, p) for p in uv])
        visible_tiles = [_cast(t.camera.position, points, faces)[2] for t in good]
        lit = []
        density = []
        for i, p in enumerate(uv):
            available = tuple(t for t, visible in zip(good, visible_tiles, strict=True) if visible[i])
            sampled = _sample_density(surface, p, available, sx, sy) if _inside(fit, p) and (led or available) else (0.0, 0.0)
            if not physical_known:
                sampled = (0.0, 0.0)
            density.append(sampled)
            lit.append(min(sampled) > 0)
        domain = np.asarray(density)
        eyes = tuple(_view(surface, view, points, domain, faces) for view in viewers)
        cover, overlap = _cover(parts, b, fit) if physical_known else (None, None)
        brightness = _brightness(region)
        if region.required:
            if cover is not None and (cover < 1 - EPS or not all(lit)):
                findings.append(f"{region.id}: mandatory region is not fully lit")
                failed = True
            if brightness == "below-stated-minimum":
                findings.append(f"{region.id}: supplied illuminance is below the minimum")
                failed = True
            if brightness == "unknown":
                findings.append(f"{region.id}: missing calibrated illuminance")
                held = True
            for source, eye in zip(viewers, eyes, strict=True):
                if not source.required:
                    continue
                if eye.visible_samples != eye.samples:
                    findings.append(f"{region.id}/{eye.id}: blocked or outside viewing angle")
                    failed = True
                if region.minimum_ppd is not None:
                    if eye.worst_ppd is None:
                        findings.append(f"{region.id}/{eye.id}: sampling density unresolved")
                        held = True
                    elif eye.worst_ppd < region.minimum_ppd:
                        findings.append(f"{region.id}/{eye.id}: below required pixels per degree")
                        failed = True
        reports.append(
            RegionReading(region.id, cover, overlap, None if cover is None else 1 - cover, sum(lit) if physical_known else None, brightness, eyes)
        )
    return Plan(
        surface.revision,
        surface.id,
        "failed" if failed else "hold" if held else "sampled",
        raster,
        cabinets,
        active,
        fit,
        optics,
        tuple(reports),
        tuple(findings),
        work,
        source_fraction,
    )
