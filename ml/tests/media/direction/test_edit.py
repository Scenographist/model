from dataclasses import replace
from fractions import Fraction
from hashlib import sha256

import pytest

from scenographist_ml.media.direction import Audio, Box, Camera, Frame, Plan, Shot, compile_edit, reopen_ppm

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
