"""Lossless, software-only receipt for decoded picture and sound from an editable review."""

from collections.abc import Mapping
from dataclasses import dataclass
from fractions import Fraction
from hashlib import sha256
from struct import Struct

import numpy as np

from scenographist_ml.canonical import digest_of
from scenographist_ml.dimensions.timeline.clock import TICKS
from scenographist_ml.dimensions.timeline.score import Timeline
from scenographist_ml.dimensions.timeline.show import Event
from scenographist_ml.evaluation.cue_time import text
from scenographist_ml.media import audioscape, direction
from scenographist_ml.media.direction.conform import conform

from .production import Packet, Plan, ReviewStock, _prepare

# A bounded review profile: canonical RIFF PCM, stereo, signed LE 16-bit, 48 kHz.
_WAVE_HEADER = Struct("<4sI4s4sIHHIIHH4sI")
_SAMPLE_BYTES = 4


@dataclass(frozen=True, kw_only=True)
class Reference:
    packet_digest: str
    rate: Fraction
    pictures: tuple[tuple[str, int, str], ...]  # Shot, source frame and admitted P6 digest in presentation order.
    sound_samples: int  # Interleaved stereo sample frames.
    sound_digest: str  # Digest of the PCM data, excluding the container header.

    @property
    def digest(self) -> str:
        return digest_of(
            {
                "schema": "scenographist.av-delivery-reference/v1",
                "packet": self.packet_digest,
                "rate": text(self.rate),
                "pictures": [[shot, frame, digest] for shot, frame, digest in self.pictures],
                "sound_samples": self.sound_samples,
                "sound_digest": self.sound_digest,
            }
        )


@dataclass(frozen=True, kw_only=True)
class DecodedFrame:
    at: Fraction  # Exact presentation timestamp on the decoder's shared audio and video clock.
    duration: Fraction
    ppm: bytes  # Canonical P6 with decoded RGB24 pixels, using the existing direction review profile.


@dataclass(frozen=True, kw_only=True)
class Receipt:
    packet_digest: str
    reference_digest: str
    video_frames: int
    audio_samples: int


def prepare_reference(
    plan: Plan,
    line: Timeline,
    events: tuple[Event, ...],
    wall: tuple[int, ...],
    stock: ReviewStock,
    *,
    active: bool,
    overlap_shots: Mapping[int, str],
    every: int = TICKS,
) -> tuple[Packet, Reference]:
    """Pin the lossless review cut and the exact offline preview mix from the same authorized pass."""
    if active is not True:
        raise ValueError("active review required for delivery")
    packet, preview = _prepare(plan, line, events, wall, stock, active=active, every=every)
    if not packet.verified_frames:
        raise ValueError("admitted pictures required for delivery")
    if any(clip.audio_source_start is not None for clip in packet.video.clips):
        raise ValueError("editorial audio mix requires manual delivery review")
    essential = {source.id for source in plan.sound.sources if source.essential}
    if any(cue.source in essential and cue.status != "playing" for cue in preview.cues):
        raise ValueError("essential sound unavailable for lossless delivery review")
    if preview.clipped_samples or not np.isfinite(preview.stereo).all():
        raise ValueError("lossless review mix is out of range")
    admitted = {(shot, frame): digest for shot, frame, digest in packet.verified_frames}
    timeline = conform(packet.video, packet.video.rate)
    overlap_frames = {index for index, frame in enumerate(timeline.frames) if len(frame.source_frames) > 1}
    if len(overlap_shots) != len(overlap_frames) or any(type(index) is not int or index not in overlap_frames for index in overlap_shots):
        raise ValueError("declare a cut decision at each overlapping delivery frame")
    pictures = []
    for index, frame in enumerate(timeline.frames):
        choice = overlap_shots.get(index)
        candidates = [key for key in frame.source_frames if choice is None or key[0] == choice]
        if len(candidates) != 1:
            raise ValueError(f"ambiguous or unavailable cut decision at frame {index}")
        (shot, source_frame) = candidates[0]
        digest = admitted.get((shot, source_frame))
        if digest is None:
            raise ValueError(f"missing admitted picture at frame {index}")
        pictures.append((shot, source_frame, digest))

    pcm = np.rint(preview.stereo * 32767).astype("<i2")
    return packet, Reference(
        packet_digest=packet.digest,
        rate=timeline.rate,
        pictures=tuple(pictures),
        sound_samples=timeline.audio_end_sample,
        sound_digest=sha256(pcm.tobytes()).hexdigest(),
    )


def _verify_wave(raw: bytes, reference: Reference) -> None:
    payload = _SAMPLE_BYTES * reference.sound_samples
    if not 0 < reference.sound_samples <= audioscape.MAX_SAMPLES or len(raw) != _WAVE_HEADER.size + payload:
        raise ValueError("delivery WAVE length or sample budget differs")
    header = _WAVE_HEADER.unpack_from(raw)
    rate = audioscape.RATE
    if header != (b"RIFF", len(raw) - 8, b"WAVE", b"fmt ", 16, 1, 2, rate, _SAMPLE_BYTES * rate, _SAMPLE_BYTES, 16, b"data", payload):
        raise ValueError("unsupported delivery WAVE format or sample clock")
    if sha256(memoryview(raw)[_WAVE_HEADER.size :]).hexdigest() != reference.sound_digest:
        raise ValueError("decoded delivery PCM differs from the frozen mix")


def verify_delivery(
    reference: Reference,
    *,
    packet_digest: str,
    authorized: bool,
    frames: tuple[DecodedFrame, ...],
    wave_bytes: bytes,
    audio_start: Fraction,
) -> Receipt:
    """Verify decoded presentation against a trusted reference and current delivery rights."""
    if authorized is not True:
        raise ValueError("current delivery rights required")
    if packet_digest != reference.packet_digest:
        raise ValueError("stale delivery reference")
    if not isinstance(audio_start, Fraction) or audio_start != 0:
        raise ValueError("delivery sound has a different time origin")
    if not 0 < len(frames) == len(reference.pictures) <= direction.MAX_FRAMES or len(wave_bytes) == 0:
        raise ValueError("incomplete delivery tracks")
    if sum(len(frame.ppm) for frame in frames) > direction.MAX_REVIEW_BYTES:
        raise ValueError("delivery picture byte budget")
    period = 1 / reference.rate
    for index, (frame, (_, _, digest)) in enumerate(zip(frames, reference.pictures, strict=True)):
        if not isinstance(frame.at, Fraction) or not isinstance(frame.duration, Fraction) or frame.at != index * period or frame.duration != period:
            raise ValueError(f"decoded delivery clock differs at frame {index}")
        if len(frame.ppm) > direction.MAX_FRAME_BYTES or sha256(frame.ppm).hexdigest() != digest:
            raise ValueError(f"decoded delivery pixels differ at frame {index}")
    _verify_wave(wave_bytes, reference)
    return Receipt(packet_digest=packet_digest, reference_digest=reference.digest, video_frames=len(frames), audio_samples=reference.sound_samples)
