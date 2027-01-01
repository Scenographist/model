"""Read-only staging plans in metre coordinates and exact media frames."""

from bisect import bisect_right
from collections.abc import Sequence
from dataclasses import dataclass
from fractions import Fraction
from itertools import pairwise
from math import atan2, hypot, isfinite, pi
from typing import Literal

import numpy as np
from numpy.typing import NDArray

from ...canonical import MAX_SAFE_INTEGER
from ...errors import Refusal, need
from ...scientific.light import END_M, beam, blocked
from ...vision.camera import Camera, project

type Point = tuple[float, float, float]
type Triangle = tuple[Point, Point, Point]
type Array = NDArray[np.float64]
type Role = Literal["key", "fill", "back"]
type Side = Literal["left", "right", "centre"]
type State = Literal["sampled", "hold", "failed"]

MAX_WORK = 250_000
LEVELS: dict[Role, float] = {"key": 1.0, "fill": 0.5, "back": 0.75}


@dataclass(frozen=True, slots=True)
class Bar:
    id: str
    start: Point
    end: Point


@dataclass(frozen=True, slots=True)
class Photometry:
    angles: tuple[float, ...]
    candela: tuple[float, ...]
    source: str
    evidence: Literal["synthetic", "measured-input"]


@dataclass(frozen=True, slots=True)
class Fixture:
    id: str
    name: str
    bar: str
    station: float
    kind: str
    beam: Photometry | None
    locked_station: bool = False


@dataclass(frozen=True, slots=True)
class Mark:
    id: str
    keys: tuple[tuple[int, Point], ...]
    normal: Point


@dataclass(frozen=True, slots=True)
class View:
    id: str
    position: Point
    camera: Camera | None = None
    raster: tuple[int, int] | None = None
    required: bool = True


@dataclass(frozen=True, slots=True)
class Mask:
    id: str
    faces: tuple[Triangle, ...]


@dataclass(frozen=True, slots=True)
class Stage:
    revision: str
    units: str
    rate: Fraction
    front: Point
    bars: tuple[Bar, ...]
    fixtures: tuple[Fixture, ...]
    marks: tuple[Mark, ...]
    views: tuple[View, ...]
    masks: tuple[Mask, ...]


@dataclass(frozen=True, slots=True)
class Assignment:
    role: Role
    fixture: str


@dataclass(frozen=True, slots=True)
class Cue:
    id: str
    start: int
    end: int
    target: str
    assignments: tuple[Assignment, ...]
    fade_frames: int = 0
    manual_hold: bool = False
    expect_hidden: bool = False
    observed_start: int | None = None
    focus: str | None = None
    active_masks: tuple[str, ...] | None = None


@dataclass(frozen=True, slots=True)
class BeamReading:
    fixture: str
    role: Role
    position: Point
    axis: Point | None
    lux: float | None
    inside_cone: bool | None
    photometry: str | None
    source: str | None
    reason: str | None
    shadowed: bool | None = None
    full_output_lux: float | None = None
    preview_fraction: float | None = None


@dataclass(frozen=True, slots=True)
class ViewReading:
    id: str
    visible: bool | None
    witness: str | None
    stage_side: Side
    audience_side: Side
    pixel: tuple[float, float] | None


@dataclass(frozen=True, slots=True)
class Sample:
    cue: str
    frame: int
    seconds: Fraction
    mark: Point
    beams: tuple[BeamReading, ...]
    views: tuple[ViewReading, ...]


@dataclass(frozen=True, slots=True)
class Alternative:
    revision: str
    cue: str
    before: tuple[Assignment, ...]
    after: tuple[Assignment, ...]


@dataclass(frozen=True, slots=True)
class Plan:
    revision: str
    state: State
    samples: tuple[Sample, ...]
    alternatives: tuple[Alternative, ...]
    findings: tuple[str, ...]
    cue_drift: tuple[tuple[str, int], ...]
    work: int
    continuous: Literal[False] = False


def _index[T: (Bar, Fixture, Mark, View, Mask, Cue)](items: Sequence[T]) -> dict[str, T]:
    out = {row.id: row for row in items}
    need(len(out) == len(items) and all(key.strip() for key in out), "STAGING_REFUSED", "missing or repeated ID")
    return out


def _digest(value: str) -> bool:
    return len(value) == 64 and all(c in "0123456789abcdef" for c in value)


def _point(value: Point) -> bool:
    return len(value) == 3 and all(isfinite(x) and abs(x) <= 1e6 for x in value)


def _frame(value: int) -> bool:
    return type(value) is int and 0 <= value <= MAX_SAFE_INTEGER


def _vector(a: Point, b: Point) -> Point:
    return b[0] - a[0], b[1] - a[1], b[2] - a[2]


def _mix(a: Point, b: Point, t: float) -> Point:
    x, y, z = _vector(a, b)
    return a[0] + x * t, a[1] + y * t, a[2] + z * t


def _at(mark: Mark, frame: int) -> Point:
    right = bisect_right(mark.keys, frame, key=lambda row: row[0])
    start, a = mark.keys[right - 1]
    if start == frame:
        return a
    end, b = mark.keys[right]
    return _mix(a, b, (frame - start) / (end - start))


def _valid_table(table: Photometry) -> bool:
    angles, cd = table.angles, table.candela
    return (
        _digest(table.source)
        and table.evidence in ("synthetic", "measured-input")
        and 2 <= len(angles) == len(cd) <= 256
        and all(isfinite(x) and 0 <= x <= 1e12 for x in cd)
        and angles[0] == 0
        and angles[-1] <= pi
        and all(isfinite(x) and x < y for x, y in pairwise(angles))
    )


def _valid_view(view: View) -> bool:
    camera, raster = view.camera, view.raster
    if not _point(view.position):
        return False
    if camera is None:
        return raster is None
    return (
        camera.position == view.position
        and raster is not None
        and len(raster) == 2
        and all(_frame(axis) and 0 < axis <= 16384 for axis in raster)
        and all(isfinite(x) for x in (camera.fx, camera.fy, camera.cx, camera.cy, camera.yaw, camera.pitch))
        and 0 < camera.fx <= 1e6
        and 0 < camera.fy <= 1e6
    )


def _view(view: View, mark: Point, stage_left: Point, masks: tuple[tuple[str, Array], ...], held: bool) -> ViewReading:
    left = stage_left[0] * view.position[0] + stage_left[2] * view.position[2]
    stage_side: Side = "left" if left > END_M else "right" if left < -END_M else "centre"
    audience_side: Side = "right" if stage_side == "left" else "left" if stage_side == "right" else "centre"
    if held:
        return ViewReading(view.id, None, "manual-hold", stage_side, audience_side, None)
    origin = np.asarray([view.position])
    direction = np.asarray([_vector(view.position, mark)])
    reach = np.asarray([hypot(*direction[0])])
    pixel = project(view.camera, mark) if view.camera else None
    if view.raster and (pixel is None or any(not 0 <= x < n for x, n in zip(pixel, view.raster, strict=True))):
        return ViewReading(view.id, False, "outside-camera", stage_side, audience_side, pixel)
    if reach[0] <= END_M:
        return ViewReading(view.id, None, "coincident-view", stage_side, audience_side, pixel)
    direction /= reach[:, None]
    hit = next((name for name, faces in masks if blocked(origin, direction, reach, faces)[0]), None)
    return ViewReading(view.id, hit is None, hit, stage_side, audience_side, pixel)


def _reading(fixture: Fixture, role: Role, at: Point, *, focus: Point, target: Point, normal: Point, faces: Array, fade: float) -> BeamReading:
    to = _vector(at, focus)
    distance = hypot(*to)
    axis = (to[0] / distance, to[1] / distance, to[2] / distance) if distance > END_M else None
    table = fixture.beam
    if fixture.kind != "spot" or table is None or axis is None or hypot(*_vector(at, target)) <= END_M:
        reason = "unsupported-fixture" if fixture.kind != "spot" else "unknown-photometry" if table is None else "degenerate-aim"
        return BeamReading(fixture.id, role, at, axis, None, None, None, None, reason)
    way = np.array(_vector(at, target))
    angle = atan2(float(np.linalg.norm(np.cross(way, axis))), float(way @ axis))
    distance_to_target = np.linalg.norm(way)
    shadowed = bool(blocked(np.asarray([target]), np.asarray([-way / distance_to_target]), np.asarray([distance_to_target]), faces)[0])
    direct_lux = 0.0 if shadowed else float(beam([target], [normal], ([at], [axis]), (table.angles, table.candela), np.empty((0, 3, 3))).value[0, 0])
    level = LEVELS[role] * fade
    return BeamReading(
        fixture.id, role, at, axis, direct_lux * LEVELS[role] * fade, angle <= table.angles[-1], table.evidence, table.source, None,
        shadowed, direct_lux, level,
    )  # fmt: skip


def _alternative(revision: str, cue: Cue) -> Alternative | None:
    fixtures = {a.role: a.fixture for a in cue.assignments}
    if cue.manual_hold or not {"key", "fill"}.issubset(fixtures):
        return None
    fixtures["key"], fixtures["fill"] = fixtures["fill"], fixtures["key"]
    after = tuple(Assignment(a.role, fixtures[a.role]) for a in cue.assignments)
    return Alternative(revision, cue.id, cue.assignments, after)


def _mask_arrays(stage: Stage) -> tuple[tuple[str, Array], ...]:
    return tuple((mask.id, np.asarray(mask.faces, dtype=np.float64).reshape(-1, 3, 3)) for mask in stage.masks)


def _in_cue(arrays: tuple[tuple[str, Array], ...], active: tuple[str, ...] | None) -> tuple[tuple[str, Array], ...]:
    return arrays if active is None else tuple((name, faces) for name, faces in arrays if name in active)


def evaluate(stage: Stage, cues: tuple[Cue, ...], frames: tuple[int, ...], *, max_work: int = MAX_WORK) -> Plan:
    """Score explicit sample frames, cue boundaries and motion keys without mutating the authored scene."""
    reason = "STAGING_REFUSED"
    need(
        stage.units == "m" and _digest(stage.revision) and isinstance(stage.rate, Fraction) and 0 < stage.rate <= 240,
        reason,
        "metres, exact frame rate and a frozen revision are required",
    )
    need(_point(stage.front) and stage.front[1] == 0 and hypot(*stage.front) > END_M, reason, "stage front must be horizontal and nonzero")
    need(0 < len(cues) <= 128 and 0 < len(stage.views) <= 128 and len(frames) <= 512, "STAGING_BUDGET", "too many cues, views or sample frames")
    need(all(len(rows) <= 128 for rows in (stage.bars, stage.marks, stage.fixtures, stage.masks)), "STAGING_BUDGET", "too many stage records")
    triangle_count = sum(len(mask.faces) for mask in stage.masks)
    need(triangle_count <= 4096 and all(0 < len(mark.keys) <= 512 for mark in stage.marks), "STAGING_BUDGET", "too many triangles or motion keys")
    need(type(max_work) is int and 0 < max_work <= MAX_WORK, "STAGING_BUDGET", "invalid work ceiling")
    bars, fixtures, marks = _index(stage.bars), _index(stage.fixtures), _index(stage.marks)
    cues = tuple(sorted(_index(cues).values(), key=lambda c: c.start))
    _index(stage.views)
    masks = _index(stage.masks)
    need(all(_frame(f) for f in frames) and all(_valid_view(view) for view in stage.views), reason, "invalid sample frame or view")
    need(all(_point(b.start) and _point(b.end) and hypot(*_vector(b.start, b.end)) > END_M for b in bars.values()), reason, "invalid bar")
    need(
        all(
            f.bar in bars and 0 <= f.station <= 1 and type(f.locked_station) is bool and (f.beam is None or _valid_table(f.beam))
            for f in fixtures.values()
        ),
        reason,
        "floating fixture or invalid photometry",
    )
    need(
        all(
            _point(m.normal)
            and hypot(*m.normal) > END_M
            and all(_frame(f) and _point(p) for f, p in m.keys)
            and all(a[0] < b[0] for a, b in pairwise(m.keys))
            for m in marks.values()
        ),
        reason,
        "invalid motion track or normal",
    )
    need(
        all(
            all(_point(p) for p in tri) and np.linalg.norm(np.cross(_vector(tri[0], tri[1]), _vector(tri[0], tri[2]))) > 0
            for mask in stage.masks
            for tri in mask.faces
        ),
        reason,
        "invalid mask face",
    )
    need(all(a.end <= b.start for a, b in pairwise(cues)), reason, "overlapping cues require an explicit merged cue")
    need(all(any(c.start <= f < c.end for c in cues) for f in frames), reason, "sample lies outside the cue schedule")
    batches: list[tuple[Cue, Mark, Mark, list[int]]] = []
    for c in cues:
        mark = marks.get(c.target)
        focus = mark if c.focus is None else marks.get(c.focus)
        if mark is None or focus is None:
            raise Refusal(reason, "cue names an unknown mark or focus")
        need(
            _frame(c.start) and _frame(c.end) and all(track.keys[0][0] <= c.start < c.end <= track.keys[-1][0] + 1 for track in (mark, focus)),
            reason,
            "orphaned cue or uncovered motion range",
        )
        need(
            _frame(c.fade_frames) and c.fade_frames < c.end - c.start and (c.observed_start is None or _frame(c.observed_start)),
            reason,
            "invalid cue time",
        )
        need(
            0 < len(c.assignments) <= 3
            and len({a.role for a in c.assignments}) == len({a.fixture for a in c.assignments}) == len(c.assignments)
            and all(a.role in LEVELS and a.fixture in fixtures for a in c.assignments),
            reason,
            "orphaned, repeated or unknown fixture role",
        )
        need(
            c.active_masks is None or (len(c.active_masks) == len(set(c.active_masks)) and set(c.active_masks) <= masks.keys()),
            reason,
            "a scenic transition must name each active mask once",
        )
        start, end = c.start, c.end
        wanted = {*frames, *(f for f, _ in mark.keys), *(f for f, _ in focus.keys), start, end - 1, start + c.fade_frames}
        batches.append((c, mark, focus, sorted(f for f in wanted if start <= f < end)))
    work = sum(len(f) * (len(stage.views) + len(c.assignments)) * max(1, triangle_count) for c, _, _, f in batches)
    need(work <= max_work, "STAGING_BUDGET", "ray and triangle budget exceeded")
    mask_arrays = _mask_arrays(stage)
    selected: dict[tuple[str, ...] | None, tuple[tuple[str, Array], ...]] = {}
    surfaces: dict[tuple[str, ...] | None, Array] = {}
    front_length = hypot(*stage.front)
    left = (stage.front[2] / front_length, 0.0, -stage.front[0] / front_length)
    mounted = {f.id: _mix(bars[f.bar].start, bars[f.bar].end, f.station) for f in fixtures.values()}
    samples, findings, drift = [], [], []
    failed = missing = False
    for cue, mark, focus, asked in batches:
        active = cue.active_masks
        if active not in selected:
            arrays = _in_cue(mask_arrays, active)
            selected[active] = arrays
            surfaces[active] = np.concatenate([a for _, a in arrays]) if arrays else np.empty((0, 3, 3))
        arrays, faces = selected[active], surfaces[active]
        if cue.observed_start is not None:
            drift.append((cue.id, cue.observed_start - cue.start))
        for frame in asked:
            target = _at(mark, frame)
            aim = _at(focus, frame)
            fade = min(1.0, (frame - cue.start) / cue.fade_frames) if cue.fade_frames else 1.0
            readings = (
                ()
                if cue.manual_hold
                else tuple(
                    _reading(fixtures[a.fixture], a.role, mounted[a.fixture], focus=aim, target=target, normal=mark.normal, faces=faces, fade=fade)
                    for a in cue.assignments
                )
            )
            views = tuple(_view(view, target, left, arrays, cue.manual_hold) for view in stage.views)
            gaps = [f"{v.fixture}: {v.reason}" for v in readings if v.reason]
            for configured, seen in zip(stage.views, views, strict=True):
                if configured.required and seen.visible is None:
                    gaps.append(f"{seen.id}: {seen.witness}")
                elif configured.required and seen.visible == cue.expect_hidden:
                    failed = True
                    findings.append(
                        f"{cue.id}@{frame}/{seen.id}: {'visible while masked' if cue.expect_hidden else 'required reveal is not visible'}"
                    )
            missing |= bool(gaps) or cue.manual_hold
            findings.extend(f"{cue.id}@{frame}/{text}" for text in gaps)
            samples.append(Sample(cue.id, frame, Fraction(frame) / stage.rate, target, readings, views))
    choices = tuple(p for c in cues if (p := _alternative(stage.revision, c)) is not None)
    return Plan(
        stage.revision, "failed" if failed else "hold" if missing else "sampled", tuple(samples), choices, tuple(findings), tuple(drift), work
    )
