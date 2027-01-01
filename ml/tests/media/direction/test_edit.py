from dataclasses import replace
from fractions import Fraction
from hashlib import sha256

import pytest

from scenographist_ml.media.direction import Audio, Box, Camera, Frame, Plan, Shot, compile_edit, reopen_ppm
from scenographist_ml.media.direction.conform import CueLink, camera_at, conform

TAKE = "1" * 64
GRADE = "2" * 64


def plan(rate: Fraction) -> Plan:
    a = Camera(position_m=(0, 0, 0), target_m=(0, 0, 4))
    b = Camera(position_m=(1, 0, 0), target_m=(1, 0, 4))
    c = Camera(position_m=(2, 0, 0), target_m=(2, 0, 4))
    shot = Shot(
        id="arrival",
        intent="Wide",
        first=5,
        count=8,
        handles=(2, 1),
        available=(0, 30),
        path=(a, b),
        sensor_mm=(36, 24),
        lens_mm=35,
        grade_digest=GRADE,
        reveal="door",
    )
    middle = replace(
        shot,
        id="crossing",
        path=(b, c),
        count=7,
        overlap=2,
        reveal=None,
        caption="Across the hall",
        audio=Audio(asset_id="pulse", version=1, authorized=True, source_start=17, offset_samples=-3, available_samples=20_000),
    )
    final = replace(shot, id="reveal", path=(c, c), count=5, overlap=1, reveal="window")
    return Plan(take_digest=TAKE, grade_digest=GRADE, rate=rate, shots=(shot, middle, final), scenery=(), reveal_order=("door", "window"))


@pytest.mark.parametrize(
    ("num", "den", "samples"),
    [
        (24, 1, (0, 16000, 12000, 26000, 24000, 34000)),
        (25, 1, (0, 15360, 11520, 24960, 23040, 32640)),
        (30000, 1001, (0, 12813, 9610, 20821, 19219, 27227)),
    ],
)
def test_three_shots_and_reopen(num: int, den: int, samples: tuple[int, ...]) -> None:
    rate = Fraction(num, den)
    timeline = compile_edit(plan(rate))
    assert [(c.start_frame, c.stop_frame) for c in timeline.clips] == [(0, 8), (6, 13), (12, 17)]
    assert tuple(s for c in timeline.clips for s in c.sound_span) == samples
    assert (timeline.last_frame, timeline.end_sample) == (16, samples[-1])
    assert timeline.clips[1].audio_source_start == 14
    assert timeline.expected == tuple((name, i) for name, end in [("arrival", 14), ("crossing", 13), ("reveal", 11)] for i in range(3, end))
    frames = tuple(
        Frame(shot_id=name, source_frame=i, pixels=b"P6\n2 1\n255\n" + bytes([i, j, 0]) * 2) for j, (name, i) in enumerate(timeline.expected)
    )
    inventory = {(f.shot_id, f.source_frame): sha256(f.pixels).hexdigest() for f in frames}
    review = reopen_ppm(timeline, frames, inventory, rate=rate, take_digest=TAKE)
    assert (review.verified, review.missing, review.size) == (29, (), (2, 1))
    with pytest.raises(ValueError, match="duplicate"):
        reopen_ppm(timeline, (*frames[:-1], frames[0]), inventory, rate=rate, take_digest=TAKE)
    with pytest.raises(ValueError, match="missing frame"):
        reopen_ppm(timeline, frames[:-1], inventory, rate=rate, take_digest=TAKE)
    assert reopen_ppm(timeline, frames[:-1], inventory, rate=rate, take_digest=TAKE, resume=True).missing == (timeline.expected[-1],)
    with pytest.raises(ValueError, match="bytes differ"):
        reopen_ppm(timeline, (replace(frames[0], pixels=frames[1].pixels), *frames[1:]), inventory, rate=rate, take_digest=TAKE)
    with pytest.raises(ValueError, match="changed clock"):
        reopen_ppm(timeline, frames, inventory, rate=Fraction(30), take_digest=TAKE)
    assert reopen_ppm(timeline, frames, inventory, rate=rate, take_digest=TAKE) == review


def test_preconditions() -> None:
    edit = plan(Fraction(24))
    opening, middle, ending = edit.shots
    barrier = Box(minimum=(0.4, -0.1, -0.1), maximum=(0.6, 0.1, 0.1))
    with pytest.raises(ValueError, match="swept"):
        compile_edit(replace(edit, scenery=(barrier,)))
    with pytest.raises(ValueError, match="reveal order"):
        compile_edit(replace(edit, reveal_order=("window", "door")))
    with pytest.raises(ValueError, match="stale grade"):
        compile_edit(replace(edit, shots=(replace(opening, grade_digest="3" * 64), middle, ending)))
    assert middle.audio is not None
    with pytest.raises(ValueError, match="stem rights"):
        compile_edit(replace(edit, shots=(opening, replace(middle, audio=replace(middle.audio, authorized=False)), ending)))
    changed = replace(middle, path=(middle.path[1], middle.path[1]))
    with pytest.raises(ValueError, match="discontinuity"):
        compile_edit(replace(edit, shots=(opening, changed, ending)))
    result = compile_edit(replace(edit, shots=(opening, replace(changed, creative_cut=True), ending)))
    assert result.clips[1].shot.creative_cut
    assert compile_edit(edit).clips[1].shot == middle


def test_conform_visits_both_layers_without_retiming_audio() -> None:
    timeline = compile_edit(plan(Fraction(24)))
    result = conform(
        timeline,
        Fraction(30),
        links=(
            CueLink(cue="light", shot="crossing", offset_frames=0, order=1, observed_sample=12001),
            CueLink(cue="sound", shot="crossing", offset_frames=0, order=0, observed_sample=12000),
        ),
    )
    # 17 source frames last 17/24 s. At 30 Hz this occupies 22 output frames.
    assert (result.content_end_s, result.delivery_end_s, result.audio_end_sample) == (Fraction(17, 24), Fraction(11, 15), 34000)
    assert len(result.frames) == 22 and not result.omitted_shots
    assert result.frames[7].source_frames == (("arrival", 10),)
    assert result.frames[8].source_frames == (("arrival", 11), ("crossing", 5))
    assert result.frames[15].source_frames == (("crossing", 11), ("reveal", 5))
    assert result.frames[-1].source_frames == (("reveal", 9),)
    sound, light = result.cues
    assert (sound.link.cue, sound.intended_s, sound.first_delivery_frame) == ("sound", Fraction(1, 4), 8)
    assert (sound.video_delay_s, sound.delivery_skew_s, sound.audio_error_samples) == (Fraction(1, 60), Fraction(-1, 60), 0)
    assert light.audio_error_samples == 1


def test_ntsc_conversion_exposes_source_frame_drops_and_sample_rounding() -> None:
    timeline = compile_edit(plan(Fraction(30000, 1001)))
    result = conform(timeline, Fraction(24), links=(CueLink(cue="arrival", shot="arrival", offset_frames=1),))
    assert len(result.frames) == 14
    assert result.frames[4].source_frames == (("arrival", 9),)  # floor(4/24 * 30000/1001) == 4.
    assert result.frames[5].source_frames == (("arrival", 11), ("crossing", 5))
    assert result.content_end_s == Fraction(17017, 30000)
    cue = result.cues[0]
    assert cue.expected_sample == 1602 and cue.sample_rounding_s == Fraction(1, 120000)
    assert cue.audio_error_samples is None and cue.delivery_skew_s is None


def test_conform_reports_when_an_entire_shot_and_its_cue_are_unsampled() -> None:
    edit = plan(Fraction(24))
    opening, middle, ending = edit.shots
    timeline = compile_edit(replace(edit, shots=(opening, replace(middle, count=1, overlap=0), replace(ending, overlap=0))))
    result = conform(timeline, Fraction(3), links=(CueLink(cue="end", shot="reveal", offset_frames=0),))
    # Frame 8 starts at 1/3 and is sampled; the last shot starts at frame 9 (3/8 s).
    assert result.omitted_shots == ("reveal",)
    assert result.cues[0].first_delivery_frame is None
    assert result.cues[0].video_delay_s is None


def test_conform_refuses_ambiguous_stale_or_over_budget_inputs() -> None:
    edit = plan(Fraction(1))
    timeline = compile_edit(replace(edit, shots=tuple(replace(shot, audio=None) for shot in edit.shots)))
    with pytest.raises(ValueError, match="frame budget"):
        conform(timeline, Fraction(240))
    with pytest.raises(ValueError, match="frame rate"):
        conform(timeline, Fraction(0))
    cue = CueLink(cue="open", shot="arrival", offset_frames=0)
    with pytest.raises(ValueError, match="ambiguous"):
        conform(timeline, Fraction(1), links=(cue, cue))
    for bad in (replace(cue, shot="old"), replace(cue, offset_frames=8), replace(cue, observed_sample=timeline.end_sample)):
        with pytest.raises(ValueError, match="cue link"):
            conform(timeline, Fraction(1), links=(bad,))


def test_camera_keys_use_source_frame_offsets() -> None:
    edit = plan(Fraction(24))
    opening, middle, ending = edit.shots
    assert camera_at(compile_edit(edit).clips[0], 5) is None
    middle_pose = Camera(position_m=(0.5, 0, 0), target_m=(0.5, 1, 4))
    keyed = replace(opening, path=(opening.path[0], middle_pose, opening.path[-1]), pose_frames=(0, 2, 7))
    clip = compile_edit(replace(edit, shots=(keyed, middle, ending))).clips[0]
    assert camera_at(clip, 6) == Camera(position_m=(0.25, 0, 0), target_m=(0.25, 0.5, 4))
    assert camera_at(clip, 7) == middle_pose
    for marks in ((1, 2, 7), (0, 2, 2), (0, 3, 8), (0, True, 7)):
        with pytest.raises(ValueError, match="pose frames"):
            compile_edit(replace(edit, shots=(replace(keyed, pose_frames=marks), middle, ending)))
    with pytest.raises(ValueError, match="outside shot"):
        camera_at(clip, 4)
