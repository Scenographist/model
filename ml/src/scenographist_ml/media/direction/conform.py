"""Plan a frame-rate conversion by sampling the existing edit on a new presentation grid."""

from bisect import bisect_right
from dataclasses import dataclass
from fractions import Fraction
from math import ceil
from re import fullmatch

from scenographist_ml.dimensions.timeline.clock import Grid
from scenographist_ml.evaluation.cue_time import Rate

from . import MAX_FRAMES, SAMPLE_RATE, Camera, Clip, Timeline, Vec

_SAMPLE_GRID = Grid(Rate(SAMPLE_RATE, 1))


@dataclass(frozen=True, kw_only=True)
class CueLink:
    cue: str
    shot: str
    offset_frames: int  # From the first used source frame, never from a handle.
    order: int = 0
    observed_sample: int | None = None  # Measured offline on the same origin.


@dataclass(frozen=True, kw_only=True)
class CueTiming:
    link: CueLink
    intended_s: Fraction
    first_delivery_frame: int | None
    video_delay_s: Fraction | None
    expected_sample: int
    sample_rounding_s: Fraction
    audio_error_samples: int | None
    delivery_skew_s: Fraction | None  # Observed audio minus first eligible video frame.


@dataclass(frozen=True, kw_only=True)
class PresentationFrame:
    at_s: Fraction
    source_frames: tuple[tuple[str, int], ...]


@dataclass(frozen=True, kw_only=True)
class Conform:
    take_digest: str
    source_rate: Fraction
    rate: Fraction
    content_end_s: Fraction
    delivery_end_s: Fraction  # Last video frame can extend by less than one frame past the content.
    audio_end_sample: int
    frames: tuple[PresentationFrame, ...]
    omitted_shots: tuple[str, ...]
    cues: tuple[CueTiming, ...]


def camera_at(clip: Clip, source_frame: int) -> Camera | None:
    """Interpolate declared camera and focus keys in source-frame time; older paths have no timestamp."""
    shot = clip.shot
    if type(source_frame) is not int or not shot.first <= source_frame < shot.first + shot.count:
        raise ValueError("camera frame outside shot")
    keys = shot.pose_frames
    if not keys:
        return None
    offset = source_frame - shot.first
    right = bisect_right(keys, offset)
    if right == len(keys) or offset == keys[right - 1]:
        return shot.path[right - 1]
    left = right - 1
    weight = (offset - keys[left]) / (keys[right] - keys[left])

    def lerp(a: Vec, b: Vec) -> Vec:
        return (
            a[0] + weight * (b[0] - a[0]),
            a[1] + weight * (b[1] - a[1]),
            a[2] + weight * (b[2] - a[2]),
        )

    a, b = shot.path[left], shot.path[right]
    return Camera(position_m=lerp(a.position_m, b.position_m), target_m=lerp(a.target_m, b.target_m))


def _sync(timeline: Timeline, rate: Fraction, links: tuple[CueLink, ...]) -> tuple[CueTiming, ...]:
    clips = {clip.shot.id: clip for clip in timeline.clips}
    if len(links) > MAX_FRAMES or len({link.cue for link in links}) != len(links):
        raise ValueError("ambiguous cue or cue budget")
    result = []
    for link in links:
        clip = clips.get(link.shot)
        sample = link.observed_sample
        if (
            clip is None
            or not fullmatch(r"[a-zA-Z0-9_.:/-]{1,160}", link.cue)
            or type(link.order) is not int
            or not 0 <= link.order <= 1_000_000
            or type(link.offset_frames) is not int
            or not 0 <= link.offset_frames < clip.shot.count
            or (sample is not None and (type(sample) is not int or not 0 <= sample < timeline.end_sample))
        ):
            raise ValueError("invalid cue link or sample")
        intended = (clip.start_frame + link.offset_frames) / timeline.rate
        first = ceil(intended * rate)
        presented = first / rate if first / rate < clip.stop_frame / timeline.rate else None
        expected, rounding = _SAMPLE_GRID.nearest(intended)
        result.append(
            CueTiming(
                link=link,
                intended_s=intended,
                first_delivery_frame=first if presented is not None else None,
                video_delay_s=presented - intended if presented is not None else None,
                expected_sample=expected,
                sample_rounding_s=rounding,
                audio_error_samples=sample - expected if sample is not None else None,
                delivery_skew_s=_SAMPLE_GRID.start(sample) - presented if presented is not None and sample is not None else None,
            )
        )
    return tuple(sorted(result, key=lambda row: (row.intended_s, row.link.order, row.link.cue)))


def conform(timeline: Timeline, rate: Fraction, *, links: tuple[CueLink, ...] = ()) -> Conform:
    """Hold the selected decoded source frame. Retain both clip references through overlaps."""
    if not isinstance(rate, Fraction) or not 1 <= rate <= 240 or max(rate.numerator, rate.denominator) > 1_000_000:
        raise ValueError("unsupported delivery frame rate")
    end = (timeline.last_frame + 1) / timeline.rate
    count = ceil(end * rate)
    if not 1 <= count <= MAX_FRAMES:
        raise ValueError("delivery frame budget")
    cues = _sync(timeline, rate, links)
    frames = []
    seen: set[str] = set()
    for index in range(count):
        at = index / rate
        source_frame = int(at * timeline.rate)
        chosen = tuple(
            (clip.shot.id, clip.shot.first + source_frame - clip.start_frame)
            for clip in timeline.clips
            if clip.start_frame <= source_frame < clip.stop_frame
        )
        seen.update(shot for shot, _ in chosen)
        frames.append(PresentationFrame(at_s=at, source_frames=chosen))
    return Conform(
        take_digest=timeline.take_digest,
        source_rate=timeline.rate,
        rate=rate,
        content_end_s=end,
        delivery_end_s=count / rate,
        audio_end_sample=timeline.end_sample,
        frames=tuple(frames),
        omitted_shots=tuple(clip.shot.id for clip in timeline.clips if clip.shot.id not in seen),
        cues=cues,
    )
