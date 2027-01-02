"""Reconcile editable media plans and approved offline inputs against a frozen cue score."""

from collections import defaultdict
from collections.abc import Mapping
from dataclasses import asdict, dataclass, replace
from fractions import Fraction
from hashlib import sha256
from re import fullmatch

from scenographist_ml.canonical import Json, digest_of
from scenographist_ml.dimensions.timeline.clock import TICKS, Grid
from scenographist_ml.dimensions.timeline.recording import Recording
from scenographist_ml.dimensions.timeline.score import Timeline
from scenographist_ml.dimensions.timeline.show import Event, Fire
from scenographist_ml.evaluation.cue_time import Rate, text
from scenographist_ml.media import audioscape, direction, effects

from . import MAX_BEATS, MAX_EVENTS, Audit, Story, Variant, audit

REVIEW_SECONDS = 60
SAMPLES = Grid(Rate(audioscape.RATE, 1))


@dataclass(frozen=True, kw_only=True)
class EffectEdit:
    shot: str
    camera: str
    graph: effects.Graph


@dataclass(frozen=True, kw_only=True)
class Link:
    story_cue: str
    show_cue: str
    media: str  # Source ID for audio or shot ID for caption, image, or motion.
    beat_starts: int  # Exact legacy Product ticks on the show clock.


@dataclass(frozen=True, kw_only=True)
class Plan:
    take: str
    scene: str
    score_digest: str
    sound: audioscape.Plan
    listener: audioscape.Listener
    video: direction.Plan
    effects: tuple[EffectEdit, ...]
    story: Story
    variants: tuple[Variant, ...]
    links: tuple[Link, ...]


@dataclass(frozen=True, kw_only=True)
class FrameStock:
    authorized: bool  # Current review decision from the asset authority.
    take: str
    scene: str
    grade: str
    rate: Fraction
    frames: tuple[direction.Frame, ...]
    inventory: Mapping[tuple[str, int], str]


@dataclass(frozen=True, kw_only=True)
class EffectStock:
    shot: str
    authorized: bool
    pictures: tuple[effects.Picture, ...]


@dataclass(frozen=True, kw_only=True)
class EditStem:
    asset_id: str
    version: int
    digest: str
    samples: int  # Verified sample count at 48 kHz for the editorial receiver.
    authorized: bool


@dataclass(frozen=True, kw_only=True)
class ReviewStock:
    stems: tuple[audioscape.Stem, ...] = ()
    editorial_stems: tuple[EditStem, ...] = ()
    frames: FrameStock | None = None
    effects: tuple[EffectStock, ...] = ()


@dataclass(frozen=True, kw_only=True)
class CueReceipt:
    story_cue: str
    channel: str
    media: str | None
    show_cue: str | None
    occurrence: str | None
    status: str
    planned_seconds: Fraction | None  # Time on the show clock of the recorded firing.
    media_seconds: Fraction | None  # Bounds from the offline media recipe, not hardware output.
    offset_seconds: Fraction | None


@dataclass(frozen=True, kw_only=True)
class Replay:
    wall: int
    evidence_digest: str


@dataclass(frozen=True, kw_only=True)
class EffectReceipt:
    shot: str
    images: tuple[tuple[int, str], ...]
    maximum_screen_difference: float | None


@dataclass(frozen=True, kw_only=True)
class SoundReceipt:
    peak_dbfs: float | None
    rms_dbfs: float | None
    clipped_samples: int


@dataclass(frozen=True, kw_only=True)
class Packet:
    plan: Plan
    score_digest: str
    cues: tuple[CueReceipt, ...]
    audits: tuple[Audit, ...]
    replay: tuple[Replay, ...]
    playback: tuple[Fire, ...]
    video: direction.Timeline
    missing_frames: tuple[tuple[str, int], ...]
    held_editorial_audio: tuple[str, ...]
    playable_stems: tuple[tuple[str, int, str], ...]
    effects: tuple[EffectReceipt, ...]
    verified_frames: tuple[tuple[str, int, str], ...]
    sound: SoundReceipt

    def record(self) -> dict[str, Json]:
        return {"schema": "scenographist.av-production/v1", "evidence": "offline-review", "packet": _value(asdict(self))}

    @property
    def digest(self) -> str:
        return digest_of(self.record())


def _value(value: object) -> Json:
    if isinstance(value, Fraction):
        return text(value)
    if value is None or isinstance(value, bool | str | int | float):
        return value
    if isinstance(value, dict):
        return {str(k): _value(v) for k, v in value.items()}
    if isinstance(value, Fire):
        return {key: _value(part) for key, part in value._asdict().items()}
    if isinstance(value, tuple | list):
        return [_value(v) for v in value]
    if isinstance(value, frozenset):
        return sorted(str(v) for v in value)
    raise TypeError("unsupported production packet value")


def _digest(value: str) -> bool:
    return fullmatch(r"[a-f0-9]{64}", value) is not None


def _times(line: Timeline, wall: tuple[int, ...], events: tuple[Event, ...], every: int) -> None:
    if (
        not 0 < line.duration <= REVIEW_SECONDS * TICKS
        or len(line.cues) > 128
        or len(line.tracks) > 128
        or len(events) > 128
        or len(wall) > 64
        or type(every) is not int
        or every < TICKS // 2
        or not wall
        or any(type(point) is not int or not 0 <= point <= REVIEW_SECONDS * TICKS for point in wall)
        or tuple(sorted(set(wall))) != wall
        or any(type(event.at) is not int or not 0 <= event.at <= wall[-1] for event in events)
    ):
        raise ValueError("production replay time or work budget")


def _replay(
    line: Timeline,
    wall: tuple[int, ...],
    events: tuple[Event, ...],
    every: int,
) -> tuple[tuple[Replay, ...], tuple[Fire, ...]]:
    tape = Recording(line, events, every=every)
    receipts = []
    sent: list[Fire] = []
    for point in wall:
        checkpointed, full = tape.at(point), tape.at(point, fresh=True)
        sent = checkpointed.sent
        state = checkpointed.state()
        if state != full.state() or sent != full.sent or checkpointed.fires != full.fires:
            raise ValueError("checkpointed and full production replay differ")
        receipts.append(Replay(wall=point, evidence_digest=digest_of(_value({"state": state, "firings": sent}))))
    return tuple(receipts), tuple(sent)


def _review_audio(
    video: direction.Plan,
    preview: audioscape.Preview,
    editable: tuple[EditStem, ...],
    stems: tuple[audioscape.Stem, ...],
) -> tuple[direction.Timeline, tuple[str, ...], tuple[tuple[str, int, str], ...]]:
    audible = {cue.stem: cue.digest for cue in preview.cues if cue.status == "playing" and cue.digest is not None}
    assets = {stem.key: stem for stem in stems}
    grants = {(stem.asset_id, stem.version): stem for stem in editable}
    if len(editable) > 64 or len(grants) != len(editable):
        raise ValueError("ambiguous editorial stem authorization")
    safe, held = [], []
    for authored in video.shots:
        shot, audio = authored, authored.audio
        if audio is not None:
            key = audio.asset_id, audio.version
            grant, source = grants.get(key), assets.get(key)
            if (
                grant is None
                or source is None
                or grant.authorized is not True
                or audio.authorized is not True
                or not _digest(grant.digest)
                or grant.digest != audible.get(key)
                or type(grant.samples) is not int
                or grant.samples != source.duration
                or not 0 < grant.samples <= audioscape.MAX_SAMPLES
            ):
                held.append(shot.id)
                shot = replace(shot, audio=None)
            else:
                shot = replace(shot, audio=replace(audio, available_samples=grant.samples))
        safe.append(shot)
    return direction.compile_edit(replace(video, shots=tuple(safe))), tuple(held), tuple(sorted((*key, digest) for key, digest in audible.items()))


@dataclass(frozen=True, kw_only=True)
class Media:
    times: dict[tuple[str, str], Fraction]
    missing: tuple[tuple[str, int], ...]
    verified: tuple[tuple[str, int, str], ...]
    effects: tuple[EffectReceipt, ...]


def _media(
    plan: Plan,
    video: direction.Timeline,
    stock: ReviewStock,
    preview: audioscape.Preview,
) -> Media:
    media = {("audio", cue.source): SAMPLES.start(cue.interval[0]) for cue in preview.cues if cue.status == "playing"}
    frame_stock = stock.frames
    missing = video.expected
    verified: tuple[tuple[str, int, str], ...] = ()
    if frame_stock is not None and frame_stock.authorized is True:
        if (frame_stock.take, frame_stock.scene, frame_stock.grade, frame_stock.rate) != (plan.take, plan.scene, plan.video.grade_digest, video.rate):
            raise ValueError("review frames have a stale take, scene, grade or clock")
        missing = direction.reopen_ppm(
            video,
            frame_stock.frames,
            frame_stock.inventory,
            rate=frame_stock.rate,
            take_digest=frame_stock.take,
            resume=True,
        ).missing
        verified = tuple(sorted((f.shot_id, f.source_frame, frame_stock.inventory[f.shot_id, f.source_frame]) for f in frame_stock.frames))
    absent = set(missing)
    clips = {clip.shot.id: clip for clip in video.clips}
    for clip in video.clips:
        shot = clip.shot
        start = clip.start_frame / video.rate
        if shot.caption:
            media["caption", shot.id] = start
        if all((shot.id, frame) not in absent for frame in range(shot.first, shot.first + shot.count)):
            media["image", shot.id] = start

    if len(plan.effects) > 16 or len(stock.effects) > 16:
        raise ValueError("effect handoff budget")
    edited = {row.shot: row for row in plan.effects}
    available = {row.shot: row for row in stock.effects}
    if len(edited) != len(plan.effects) or len(available) != len(stock.effects) or not available.keys() <= edited.keys() <= clips.keys():
        raise ValueError("ambiguous or unknown effect shot")
    receipts = []
    for shot_id, edit in edited.items():
        clip = clips[shot_id]
        retakes = edit.graph.registrations
        if (
            not retakes
            or not edit.camera
            or any(
                (frame.take, frame.scene, frame.camera) != (plan.take, plan.scene, edit.camera)
                or not clip.shot.first <= frame.frame < clip.shot.first + clip.shot.count
                for frame in retakes
            )
        ):
            raise ValueError("effect registration differs from frozen shot")
        reviewed = available.get(shot_id)
        if reviewed is None or reviewed.authorized is not True:
            continue
        result = effects.composite(edit.graph, reviewed.pictures)
        if not result[0].passes:
            continue
        media["motion", shot_id] = (clip.start_frame + retakes[0].frame - clip.shot.first) / video.rate
        receipts.append(
            EffectReceipt(
                shot=shot_id,
                images=tuple((f.registered.frame, sha256(f.rgb.astype("<f8", copy=False).tobytes()).hexdigest()) for f in result),
                maximum_screen_difference=max(
                    (
                        float(abs((after.rgb - after_ref.rgb.samples) - (before.rgb - before_ref.rgb.samples)).max())
                        for before, after, before_ref, after_ref in zip(result, result[1:], reviewed.pictures, reviewed.pictures[1:], strict=False)
                    ),
                    default=None,
                ),
            )
        )
    return Media(times=media, missing=missing, verified=verified, effects=tuple(receipts))


def _story(
    plan: Plan,
    line: Timeline,
    media: Mapping[tuple[str, str], Fraction],
    fired: Mapping[str, list[Fire]],
    *,
    active: bool,
) -> tuple[tuple[CueReceipt, ...], tuple[Audit, ...]]:
    if len(plan.links) > MAX_BEATS * MAX_EVENTS or not 1 <= len(plan.variants) <= 8:
        raise ValueError("production story budget")
    links = {link.story_cue: link for link in plan.links}
    story_cues = {cue.id for beat in plan.story.beats for cue in beat.cues}
    if (
        len(links) != len(plan.links)
        or not links.keys() <= story_cues
        or len({v.id for v in plan.variants}) != len(plan.variants)
        or any(
            link.show_cue not in line.cues or type(link.beat_starts) is not int or not 0 <= link.beat_starts <= line.duration for link in plan.links
        )
    ):
        raise ValueError("ambiguous or stale production cue binding")

    # Validate the authored story before removing unavailable cues from the variant audits.
    for variant in plan.variants:
        audit(plan.story, variant, active=False)
    receipts = []
    beats = []
    for beat in plan.story.beats:
        cues = []
        for cue in beat.cues:
            link = links.get(cue.id)
            occurrence = None
            expected, actual = None, None
            status = "inactive" if not active else "unlinked"
            if active and link is not None:
                firings = fired.get(link.show_cue, [])
                actual = media.get((cue.channel, link.media))
                status = "cue did not fire" if not firings else "ambiguous cue occurrence"
                if len(firings) == 1:
                    (occurrence,) = firings
                    expected = Fraction(occurrence.tick, TICKS)
                    status = "channel unavailable"
                    if actual is not None:
                        local_time = actual - Fraction(link.beat_starts, TICKS)
                        status = "cue outside beat clock"
                        if 0 <= local_time <= REVIEW_SECONDS:
                            sample, _ = SAMPLES.nearest(local_time)
                            cues.append(replace(cue, actual_tick=sample))
                            status = "on time" if actual == expected and sample == cue.expected_tick else "asynchronous"
            receipts.append(
                CueReceipt(
                    story_cue=cue.id,
                    channel=cue.channel,
                    media=link.media if link else None,
                    show_cue=link.show_cue if link else None,
                    occurrence=occurrence.occurrence if occurrence else None,
                    status=status,
                    planned_seconds=expected,
                    media_seconds=actual,
                    offset_seconds=actual - expected if actual is not None and expected is not None else None,
                )
            )
        beats.append(replace(beat, cues=tuple(cues)))
    confirmed = replace(plan.story, beats=tuple(beats))
    return tuple(receipts), tuple(audit(confirmed, variant, active=active) for variant in plan.variants)


def prepare(
    plan: Plan,
    line: Timeline,
    events: tuple[Event, ...],
    wall: tuple[int, ...],
    stock: ReviewStock,
    *,
    active: bool,
    every: int = TICKS,
) -> Packet:
    """Compile a read-only, variant-aware review packet. Stock is supplied by the authority adapter."""
    packet, _ = _prepare(plan, line, events, wall, stock, active=active, every=every)
    return packet


def _prepare(
    plan: Plan,
    line: Timeline,
    events: tuple[Event, ...],
    wall: tuple[int, ...],
    stock: ReviewStock,
    *,
    active: bool,
    every: int,
) -> tuple[Packet, audioscape.Preview]:
    if (
        not _digest(plan.take)
        or not _digest(plan.scene)
        or not _digest(line.digest)
        or plan.video.take_digest != plan.take
        or plan.score_digest != line.digest
    ):
        raise ValueError("invalid or stale production identity")
    if type(active) is not bool:
        raise ValueError("explicit review activity required")
    _times(line, wall, events, every)
    preview = audioscape.preview(plan.sound, plan.listener, stock.stems)
    video, held, stems = _review_audio(plan.video, preview, stock.editorial_stems, stock.stems)
    if line.rate.each != 1 / video.rate:
        raise ValueError("score and edit frame rates differ")
    if video.end_sample != plan.sound.samples or Fraction(video.last_frame + 1, 1) / video.rate != Fraction(line.duration, TICKS):
        raise ValueError("sound, edit and score end times differ")
    replay, playback = _replay(line, wall, events if active else (), every)
    fired: dict[str, list[Fire]] = defaultdict(list)
    for fire in playback:
        fired[fire.cue].append(fire)
    media = _media(plan, video, stock, preview)
    cues, audits = _story(plan, line, media.times, fired, active=active)
    packet = Packet(
        plan=plan,
        score_digest=line.digest,
        cues=cues,
        audits=audits,
        replay=replay,
        playback=playback,
        video=video,
        missing_frames=media.missing,
        held_editorial_audio=held,
        playable_stems=stems,
        effects=media.effects,
        verified_frames=media.verified,
        sound=SoundReceipt(peak_dbfs=preview.peak_dbfs, rms_dbfs=preview.rms_dbfs, clipped_samples=preview.clipped_samples),
    )
    return packet, preview
