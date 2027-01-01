"""Original two-room rehearsal shared by golden reference and export tests."""

import wave
from dataclasses import replace
from fractions import Fraction
from hashlib import sha256
from pathlib import Path

import numpy as np
import pytest

from scenographist_ml.canonical import canonical
from scenographist_ml.design.experience_score import Beat, Cue, Edge, Story, Variant
from scenographist_ml.design.experience_score.production import (
    EditStem,
    EffectEdit,
    EffectStock,
    FrameStock,
    Link,
    Packet,
    Plan,
    ReviewStock,
    prepare,
)
from scenographist_ml.dimensions.timeline.clock import TICKS
from scenographist_ml.dimensions.timeline.score import Timeline, read
from scenographist_ml.dimensions.timeline.show import Event
from scenographist_ml.media import audioscape as audio
from scenographist_ml.media import direction as film
from scenographist_ml.media import effects as fx

TAKE = sha256(b"two-room-take").hexdigest()
SCENE = sha256(b"two-room-scene").hexdigest()
GRADE = sha256(b"two-room-grade").hexdigest()
FRAME = 29_400_000  # 1/24 s in the legacy Product clock.
END = FRAME * 7
VARIANTS = (
    Variant(id="standard", enabled=frozenset({"audio", "caption", "image", "motion"})),
    Variant(id="captions", enabled=frozenset({"caption"}), excluded_actions=frozenset({"stairs"})),
    Variant(id="quiet", enabled=frozenset({"caption", "image"})),
)


def score() -> Timeline:
    return read(
        {
            "schema": "scenographist.timeline/v1",
            "score": {
                "version": 1,
                "frameRate": {"num": 24, "den": 1},
                "durationTicks": END,
                "loop": None,
                "tracks": [],
                "cues": [
                    {"id": "material", "order": 2, "trigger": {"type": "time", "at": 2 * FRAME}, "changes": []},
                    {"id": "cut", "order": 1, "trigger": {"type": "time", "at": 2 * FRAME}, "changes": []},
                    {"id": "unsent", "order": 3, "trigger": {"type": "manual", "at": 6 * FRAME}, "changes": []},
                ],
            },
        }
    )


def _sound() -> tuple[audio.Plan, audio.Listener, audio.Stem]:
    pulse = np.zeros(8000, dtype="<f8")
    pulse[0] = 0.25
    stem = audio.Stem(
        asset_id="click",
        version=1,
        authorized=True,
        description="original impulse",
        duration=len(pulse),
        mono=pulse,
        digest=sha256(pulse.tobytes()).hexdigest(),
    )
    rooms = "hall", "gallery"
    inlet = audio.Mark(sample=0, position_m=(0, 0, 0), zone=rooms[0])
    gallery = audio.Mark(sample=0, position_m=(1, 0, 0), zone=rooms[1])
    start = audio.Source(
        id="bell",
        stem=stem.key,
        marks=(gallery,),
        start=4_000,
        stop=6_000,
        role="one-shot",
        essential=True,
        alternative="Gallery ahead.",
    )
    second = replace(start, id="reply", start=4_002, stop=6_002)
    route = audio.Listener(id="visitor", marks=(inlet, replace(gallery, sample=6_000, position_m=(0.5, 0, 0))))
    portal = audio.Portal(zones=rooms, changes=((0, 0), (6_000, None)), fade_samples=4)
    return audio.Plan(samples=14_000, zones=rooms, portals=(portal,), sources=(start, second)), route, stem


def _video() -> film.Plan:
    a = film.Camera(position_m=(0, 0, 1), target_m=(0, 0, 4))
    b = film.Camera(position_m=(1, 0, 1), target_m=(1, 0, 4))
    c = film.Camera(position_m=(2, 0, 1), target_m=(2, 0, 4))
    opening = film.Shot(
        id="entry",
        intent="Arrive in the hall",
        first=3,
        count=3,
        handles=(1, 1),
        available=(0, 9),
        path=(a, b),
        sensor_mm=(36, 24),
        lens_mm=35,
        grade_digest=GRADE,
    )
    middle = replace(opening, id="middle", intent="Reveal the gallery", first=5, path=(b, c), overlap=1, caption="Gallery ahead.")
    ending = replace(opening, id="end", intent="Read the exit", path=(c, c), overlap=1)
    return film.Plan(take_digest=TAKE, grade_digest=GRADE, rate=Fraction(24), shots=(opening, middle, ending), scenery=(), reveal_order=())


def _effects() -> tuple[EffectEdit, EffectStock]:
    pictures = []
    for frame in (5, 6):
        registered = fx.Registration(take=TAKE, scene=SCENE, camera="dolly", pose=f"key-{frame}", frame=frame, height=2, width=3)
        mask = np.array([[1.0, 0, 0], [0, 0, 1]])
        if frame == 6:
            mask = np.roll(mask, 1, axis=1)
        pictures.append(
            fx.Picture(
                registered=registered,
                rgb=fx.Plane(registered=registered, samples=np.full((2, 3, 3), 0.25)),
                depth=fx.Plane(registered=registered, samples=np.full((2, 3), 3.0)),
                transmission=fx.Plane(registered=registered, samples=np.zeros((2, 3))),
                protected=fx.Plane(registered=registered, samples=np.zeros((2, 3))),
                masks={"opening": fx.Plane(registered=registered, samples=mask)},
            )
        )
    effect = fx.Pass(id="warm-window", operation="over", parent="reference", opacity=0.5, depth_m=2, mask="opening", rgb=(1, 0, 0), seed=0)
    graph = fx.Graph(registrations=tuple(p.registered for p in pictures), nodes=(effect,), output=effect.id)
    return EffectEdit(shot="middle", camera="dolly", graph=graph), EffectStock(shot="middle", authorized=True, pictures=tuple(pictures))


def fixture() -> tuple[Plan, Timeline, tuple[Event, ...], ReviewStock]:
    timeline = score()
    channels = (
        ("arrival", "caption", "middle", "cut"),
        ("pulse", "audio", "bell", "material"),
        ("late", "audio", "reply", "material"),
        ("gallery-image", "image", "middle", "cut"),
        ("atmosphere", "motion", "middle", "cut"),
    )
    cues = tuple(Cue(id=id_, channel=channel, information="gallery", expected_tick=4000, actual_tick=4000) for id_, channel, *_ in channels)
    links = tuple(Link(story_cue=id_, show_cue=cue, media=asset, beat_starts=0) for id_, _, asset, cue in channels)
    entry = Beat(
        id="entry",
        purpose="Orient",
        zone="hall",
        dwell=1,
        deadline=6000,
        cues=cues,
        essential=frozenset({"gallery"}),
        edges=(Edge(action="ramp", target="gallery"), Edge(action="stairs", target="gallery")),
    )
    end = Beat(id="gallery", purpose="Conclude", zone="gallery", dwell=0, deadline=0, cues=(), edges=(), exit=True)
    story = Story(entry="entry", beats=(entry, end), required=frozenset({"gallery"}))
    sound, listener, stem = _sound()
    edit = _video()
    effect, picture_stock = _effects()
    cut = film.compile_edit(edit)
    frames = tuple(
        film.Frame(shot_id=shot, source_frame=i, pixels=b"P6\n3 2\n255\n" + bytes([i, j, 1]) * 6) for j, (shot, i) in enumerate(cut.expected)
    )
    frame_stock = FrameStock(
        authorized=True,
        take=TAKE,
        scene=SCENE,
        grade=GRADE,
        rate=edit.rate,
        frames=frames,
        inventory={(f.shot_id, f.source_frame): sha256(f.pixels).hexdigest() for f in frames},
    )
    stock = ReviewStock(stems=(stem,), frames=frame_stock, effects=(picture_stock,))
    plan = Plan(
        take=TAKE,
        scene=SCENE,
        score_digest=timeline.digest,
        sound=sound,
        listener=listener,
        video=edit,
        effects=(effect,),
        story=story,
        variants=VARIANTS,
        links=links,
    )
    # All wall checkpoints and events are independently stated in old Product ticks.
    events = (Event("play", 0, "play"), Event("pause", 3 * FRAME, "pause"), Event("resume", 4 * FRAME, "play"))
    return plan, timeline, events, stock


def _prepare(plan: Plan, timeline: Timeline, events: tuple[Event, ...], stock: ReviewStock, *, active: bool = True) -> Packet:
    return prepare(plan, timeline, events, (3 * FRAME, TICKS // 2, TICKS), stock, active=active, every=TICKS // 2)


def test_production_receipts_match_independent_timing_and_pixels() -> None:
    plan, timeline, events, stock = fixture()
    packet = _prepare(plan, timeline, tuple(reversed(events)), stock)
    assert packet.video.end_sample == 14_000
    assert [(clip.start_frame, clip.stop_frame) for clip in packet.video.clips] == [(0, 3), (2, 5), (4, 7)]
    assert [(fire.cue, fire.tick, fire.wall) for fire in packet.playback] == [("cut", 58_800_000, 58_800_000), ("material", 58_800_000, 58_800_000)]
    assert len(packet.replay) == 3 and not packet.missing_frames and len(packet.verified_frames) == 15
    results = {cue.story_cue: cue for cue in packet.cues}
    assert results["pulse"].offset_seconds == 0 and results["pulse"].status == "on time"
    assert results["late"].offset_seconds == Fraction(1, 24000) and results["late"].status == "asynchronous"
    assert results["atmosphere"].status == "on time"
    expected = np.tile([0.25, 0.25, 0.25], (2, 3, 1)).astype("<f8")
    expected[0, 0] = expected[1, 2] = [0.625, 0.125, 0.125]
    assert packet.effects[0].images[0] == (5, sha256(expected.tobytes()).hexdigest())
    assert packet.effects[0].maximum_screen_difference == 0.375
    standard, captions, quiet = packet.audits
    assert standard.max_sync_error_ticks == 2 and any(finding.code == "cue sync" for finding in standard.findings)
    assert all(a.exit_states and not a.findings for a in (captions, quiet))
    assert packet.digest == _prepare(plan, timeline, events, stock).digest
    assert canonical(packet.record()).count('"schema":"scenographist.av-production/v1"') == 1


def test_revoked_and_unavailable_channels_leave_editable_alternatives() -> None:
    plan, timeline, events, stock = fixture()
    packet = _prepare(plan, timeline, events, replace(stock, frames=None, effects=(), stems=(replace(stock.stems[0], authorized=False),)))
    assert not packet.playable_stems and not packet.effects and not packet.verified_frames
    assert packet.missing_frames == packet.video.expected
    assert packet.sound.peak_dbfs is None
    assert [cue.channel for cue in packet.cues if cue.status == "on time"] == ["caption"]
    assert {cue.channel for cue in packet.cues if cue.status == "channel unavailable"} == {"audio", "image", "motion"}
    assert all(a.exit_states and not a.findings for a in packet.audits)
    assert packet.plan == plan
    inactive = _prepare(plan, timeline, events, stock, active=False)
    assert not inactive.playback and all(c.status == "inactive" for c in inactive.cues)
    assert all(not a.exit_states for a in inactive.audits)


def test_stale_and_untrusted_inputs() -> None:
    plan, timeline, events, stock = fixture()
    frames = stock.frames
    assert frames is not None
    with pytest.raises(ValueError, match="stale take"):
        _prepare(plan, timeline, events, replace(stock, frames=replace(frames, take="0" * 64)))
    with pytest.raises(ValueError, match="grade"):
        _prepare(plan, timeline, events, replace(stock, frames=replace(frames, grade="0" * 64)))
    with pytest.raises(ValueError, match="stale production identity"):
        _prepare(replace(plan, score_digest="0" * 64), timeline, events, stock)
    with pytest.raises(ValueError, match="differs from frozen shot"):
        _prepare(replace(plan, scene="0" * 64), timeline, events, replace(stock, frames=None))
    with pytest.raises(ValueError, match="stale production cue"):
        _prepare(replace(plan, links=(*plan.links[:-1], replace(plan.links[-1], show_cue="old"))), timeline, events, stock)
    with pytest.raises(ValueError, match="end times"):
        _prepare(
            replace(plan, sound=replace(plan.sound, samples=14_001)), timeline, events, replace(stock, stems=())
        )  # A separate sound edit cannot be applied as a partial frozen packet.


def test_resumption_and_current_editorial_rights() -> None:
    plan, timeline, events, stock = fixture()
    stem = stock.stems[0]
    opening, middle, ending = plan.video.shots
    direct = film.Audio(asset_id=stem.asset_id, version=stem.version, authorized=True, source_start=0, offset_samples=0, available_samples=12000)
    change = replace(plan, video=replace(plan.video, shots=(opening, replace(middle, audio=direct), ending)))
    assert _prepare(change, timeline, events, stock).held_editorial_audio == ("middle",)
    grant = EditStem(asset_id=stem.asset_id, version=stem.version, digest=stem.digest, samples=8000, authorized=True)
    assert _prepare(change, timeline, events, replace(stock, editorial_stems=(grant,))).video.clips[1].audio_source_start == 0
    assert _prepare(change, timeline, events, replace(stock, editorial_stems=(replace(grant, digest="0" * 64),))).held_editorial_audio == ("middle",)
    frames = stock.frames
    assert frames is not None
    subset = replace(frames, frames=tuple(f for f in frames.frames if (f.shot_id, f.source_frame) != ("middle", 5)))
    packet = _prepare(plan, timeline, events, replace(stock, frames=subset))
    assert packet.missing_frames == (("middle", 5),)
    assert next(c.status for c in packet.cues if c.channel == "image") == "channel unavailable"


def export_fixture(directory: Path) -> None:
    """Write editable recipe, an original review sequence, and two original scene-linear NumPy frames."""
    plan, timeline, events, stock = fixture()
    packet = _prepare(plan, timeline, events, stock)
    directory.mkdir()
    (directory / "production.json").write_text(canonical(packet.record()) + "\n", encoding="utf-8")
    assert stock.frames is not None
    for frame in stock.frames.frames:
        (directory / f"{frame.shot_id}-{frame.source_frame}.ppm").write_bytes(frame.pixels)
    stereo = audio.preview(plan.sound, plan.listener, stock.stems).stereo
    np.save(directory / "sound-48000-stereo.npy", stereo, allow_pickle=False)
    assert np.abs(stereo).max() < 1  # The original synthetic fixture leaves headroom before PCM conversion.
    pcm = np.rint(stereo * 32767).astype("<i2")
    with wave.open(str(directory / "sound-48000-stereo.wav"), "wb") as file:
        file.setparams((2, 2, 48_000, 0, "NONE", "not compressed"))
        file.writeframes(pcm.tobytes())
    for result in fx.composite(plan.effects[0].graph, stock.effects[0].pictures):
        np.save(directory / f"effect-{result.registered.frame}.npy", result.rgb, allow_pickle=False)


def test_export(tmp_path: Path) -> None:
    target = tmp_path / "av"
    export_fixture(target)
    assert len(list(target.glob("*.ppm"))) == 15
    assert np.load(target / "sound-48000-stereo.npy", allow_pickle=False).shape == (14000, 2)
    with wave.open(str(target / "sound-48000-stereo.wav"), "rb") as file:
        assert (file.getnchannels(), file.getframerate(), file.getnframes()) == (2, 48000, 14000)
        pcm = np.frombuffer(file.readframes(14000), dtype="<i2").reshape(-1, 2)
    assert np.flatnonzero(pcm.any(axis=1)).tolist() == [4000, 4002]
    assert np.load(target / "effect-5.npy", allow_pickle=False).shape == (2, 3, 3)
