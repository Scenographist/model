"""A bounded edit recipe and a deliberately narrow unencoded review reader."""

from collections.abc import Mapping
from dataclasses import dataclass
from fractions import Fraction
from hashlib import sha256
from itertools import pairwise
from math import isfinite
from re import fullmatch

SAMPLE_RATE = 48_000
MAX_FRAMES = 2_000
MAX_FRAME_BYTES = 1_000_000
MAX_REVIEW_BYTES = 32 * 1024 * 1024
Vec = tuple[float, float, float]


@dataclass(frozen=True, kw_only=True)
class Box:
    minimum: Vec
    maximum: Vec


@dataclass(frozen=True, kw_only=True)
class Camera:
    position_m: Vec
    target_m: Vec


@dataclass(frozen=True, kw_only=True)
class Audio:
    asset_id: str
    version: int
    authorized: bool
    source_start: int
    offset_samples: int
    available_samples: int


@dataclass(frozen=True, kw_only=True)
class Shot:
    id: str
    intent: str
    first: int
    count: int
    handles: tuple[int, int]
    available: tuple[int, int]
    path: tuple[Camera, ...]
    sensor_mm: tuple[float, float]
    lens_mm: float
    grade_digest: str
    overlap: int = 0
    creative_cut: bool = False
    reveal: str | None = None
    audio: Audio | None = None
    caption: str | None = None
    pose_frames: tuple[int, ...] = ()  # Offsets from the first used source frame.


@dataclass(frozen=True, kw_only=True)
class Plan:
    take_digest: str
    grade_digest: str
    rate: Fraction
    shots: tuple[Shot, ...]
    scenery: tuple[Box, ...]
    reveal_order: tuple[str, ...]
    clearance_m: float = 0


@dataclass(frozen=True, kw_only=True)
class Clip:
    shot: Shot
    start_frame: int
    stop_frame: int
    sound_span: tuple[int, int]
    audio_source_start: int | None


@dataclass(frozen=True, kw_only=True)
class Timeline:
    take_digest: str
    rate: Fraction
    clips: tuple[Clip, ...]
    expected: tuple[tuple[str, int], ...]
    last_frame: int
    end_sample: int


@dataclass(frozen=True, kw_only=True)
class Frame:
    shot_id: str
    source_frame: int
    pixels: bytes


@dataclass(frozen=True, kw_only=True)
class Review:
    verified: int
    missing: tuple[tuple[str, int], ...]
    size: tuple[int, int] | None


def _sample(frame: int, rate: Fraction) -> int:
    return int(frame * SAMPLE_RATE / rate + Fraction(1, 2))


def _position(point: Vec) -> bool:
    return len(point) == 3 and all(isfinite(x) and abs(x) <= 10_000 for x in point)


def _intersects(start: Vec, end: Vec, box: Box, margin: float) -> bool:
    """Closed ray slabs on [0,1], after conservatively expanding the scenery box."""
    low, high = 0.0, 1.0
    for a, b, near, far in zip(start, end, box.minimum, box.maximum, strict=True):
        minimum, maximum = near - margin, far + margin
        if a == b:
            if not minimum <= a <= maximum:
                return False
            continue
        entry, exit_ = sorted(((minimum - a) / (b - a), (maximum - a) / (b - a)))
        low, high = max(low, entry), min(high, exit_)
        if low > high:
            return False
    return True


def _camera(shot: Shot, plan: Plan) -> None:
    if not 2 <= len(shot.path) <= 128 or not all(0 < mm <= 1_000 for mm in (*shot.sensor_mm, shot.lens_mm)):
        raise ValueError(f"{shot.id}: invalid path or optics")
    if shot.pose_frames and (
        len(shot.pose_frames) != len(shot.path)
        or any(type(frame) is not int for frame in shot.pose_frames)
        or shot.pose_frames[0] != 0
        or shot.pose_frames[-1] != shot.count - 1
        or any(a >= b for a, b in pairwise(shot.pose_frames))
    ):
        raise ValueError(f"{shot.id}: pose frames must span the shot with strictly increasing offsets")
    for pose in shot.path:
        if not _position(pose.position_m) or not _position(pose.target_m) or pose.position_m == pose.target_m:
            raise ValueError(f"{shot.id}: invalid pose")
        if any(_intersects(pose.position_m, pose.target_m, box, 0) for box in plan.scenery):
            raise ValueError(f"{shot.id}: sampled focal target is obscured")
    for a, b in pairwise(shot.path):
        if any(_intersects(a.position_m, b.position_m, box, plan.clearance_m) for box in plan.scenery):
            raise ValueError(f"{shot.id}: camera swept through scenery")


def _clip(shot: Shot, plan: Plan, end: int) -> Clip:
    start, stop = end - shot.overlap, end - shot.overlap + shot.count
    sound = (_sample(start, plan.rate), _sample(stop, plan.rate))
    audio, audio_start = shot.audio, None
    if audio is not None:
        audio_start = audio.source_start + audio.offset_samples
        if not audio.authorized or not audio.asset_id or audio.version < 0:
            raise ValueError(f"{shot.id}: missing stem rights")
        if audio_start < 0 or audio_start + sound[1] - sound[0] > audio.available_samples:
            raise ValueError(f"{shot.id}: audio range outside stem")
    return Clip(shot=shot, start_frame=start, stop_frame=stop, sound_span=sound, audio_source_start=audio_start)


def compile_edit(plan: Plan) -> Timeline:
    """Derive exact frame and sample ranges. All intervals are half-open."""
    if (
        not isinstance(plan.rate, Fraction)
        or not 1 <= plan.rate <= 240
        or plan.rate.numerator > 1_000_000_000
        or plan.rate.denominator > 1_000_000_000
        or not 1 <= len(plan.shots) <= 64
        or len(plan.scenery) > 128
    ):
        raise ValueError("unsupported clock or edit budget")
    if any(not fullmatch(r"[a-f0-9]{64}", digest) for digest in (plan.take_digest, plan.grade_digest)):
        raise ValueError("missing take or grade digest")
    if not 0 <= plan.clearance_m <= 10 or any(
        not _position(box.minimum) or not _position(box.maximum) or any(a > b for a, b in zip(box.minimum, box.maximum, strict=True))
        for box in plan.scenery
    ):
        raise ValueError("invalid scenery")
    if len({s.id for s in plan.shots}) != len(plan.shots) or any(not fullmatch(r"[a-z0-9_-]{1,100}", s.id) for s in plan.shots):
        raise ValueError("ambiguous shot identity")
    if tuple(s.reveal for s in plan.shots if s.reveal is not None) != plan.reveal_order:
        raise ValueError("wrong reveal order")
    previous, end = None, 0
    expected: list[tuple[str, int]] = []
    clips: list[Clip] = []
    for shot in plan.shots:
        first, stop = shot.first - shot.handles[0], shot.first + shot.count + shot.handles[1]
        if (
            min(shot.handles) < 0
            or not 0 < shot.count <= MAX_FRAMES
            or len(expected) + stop - first > MAX_FRAMES
            or not 0 <= shot.available[0] <= first < stop <= shot.available[1]
        ):
            raise ValueError(f"{shot.id}: cut or handles outside available frame budget")
        max_overlap = 0 if previous is None else min(shot.count - 1, previous.count - previous.overlap - 1)
        if not 0 <= shot.overlap <= max_overlap:
            raise ValueError(f"{shot.id}: invalid overlap")
        if shot.grade_digest != plan.grade_digest:
            raise ValueError(f"{shot.id}: stale grade")
        _camera(shot, plan)
        if previous is not None and not shot.creative_cut and previous.path[-1] != shot.path[0]:
            raise ValueError(f"{shot.id}: author the discontinuity or match the camera")
        clip = _clip(shot, plan, end)
        clips.append(clip)
        expected.extend((shot.id, frame) for frame in range(first, stop))
        previous, end = shot, clip.stop_frame
    return Timeline(
        take_digest=plan.take_digest,
        rate=plan.rate,
        clips=tuple(clips),
        expected=tuple(expected),
        last_frame=end - 1,
        end_sample=_sample(end, plan.rate),
    )


def reopen_ppm(
    timeline: Timeline,
    frames: tuple[Frame, ...],
    inventory: Mapping[tuple[str, int], str],
    *,
    rate: Fraction,
    take_digest: str,
    resume: bool = False,
) -> Review:
    """Read the P6 review subset and compare complete payload and dimensions to pinned inventory."""
    if rate != timeline.rate or take_digest != timeline.take_digest:
        raise ValueError("changed clock or take")
    if len(frames) > MAX_FRAMES or sum(len(frame.pixels) for frame in frames) > MAX_REVIEW_BYTES:
        raise ValueError("review byte budget")
    if len(inventory) != len(timeline.expected) or set(inventory) != set(timeline.expected):
        raise ValueError("inventory differs from planned ranges")
    seen: set[tuple[str, int]] = set()
    size = None
    for frame in frames:
        key = (frame.shot_id, frame.source_frame)
        if key in seen or key not in inventory:
            raise ValueError("unexpected or duplicate frame")
        raw = frame.pixels
        if len(raw) > MAX_FRAME_BYTES or sha256(raw).hexdigest() != inventory[key]:
            raise ValueError("frame bytes differ")
        parts = raw.split(b"\n", 3)
        if len(parts) != 4 or parts[0] != b"P6" or parts[2] != b"255":
            raise ValueError("unsupported P6 header")
        shape = fullmatch(rb"([1-9][0-9]{0,3}) ([1-9][0-9]{0,3})", parts[1])
        if shape is None:
            raise ValueError("invalid image dimensions")
        dimensions = (int(shape[1]), int(shape[2]))
        if len(parts[3]) != 3 * dimensions[0] * dimensions[1] or (size is not None and size != dimensions):
            raise ValueError("missing pixels or changed framing")
        seen.add(key)
        size = dimensions
    missing = tuple(key for key in timeline.expected if key not in seen)
    if missing and not resume:
        raise ValueError(f"missing frame {missing[0]}")
    return Review(verified=len(seen), missing=missing, size=size)
