from dataclasses import replace
from hashlib import sha256
from math import sqrt

import numpy as np
import pytest

from scenographist_ml.media.audioscape import Listener, Mark, Plan, Portal, Source, Stem, preview
from scenographist_ml.scientific.audio import drift, offset


def stem(*samples: float) -> Stem:
    mono = np.array(samples, dtype="<f8")
    return Stem(
        asset_id="click",
        version=1,
        digest=sha256(mono.tobytes()).hexdigest(),
        duration=len(mono),
        authorized=True,
        description="authored impulse",
        mono=mono,
    )


def mark(x: float, zone: str, at: int = 0) -> Mark:
    return Mark(sample=at, position_m=(x, 0, 0), zone=zone)


@pytest.mark.parametrize(("zone", "distance", "expected"), [("dry", 1, 1), ("corridor", 2, 0.5), ("outdoor", 4, 0.25)])
def test_impulse_positions(zone: str, distance: float, expected: float) -> None:
    click = stem(1, 0, 0)
    source = Source(id="entry", stem=click.key, marks=(mark(0, zone),), start=4, stop=16, role="one-shot")
    plan = Plan(samples=16, zones=(zone,), portals=(), sources=(source,))
    for x, channel in [(-distance, 1), (distance, 0)]:
        result = preview(plan, Listener(id=str(x), marks=(mark(x, zone),)), (click,))
        reference = np.zeros((16, 2))
        reference[4, channel] = expected
        np.testing.assert_allclose(result.stereo, reference)
        assert offset(reference[:, channel], result.stereo[:, channel], 3)[0] == 0
        assert result.clipped_samples == 0
        assert result.rms_dbfs == pytest.approx(20 * np.log10(expected / sqrt(32)))


def test_connected_rooms_moving_and_closing() -> None:
    click = stem(1, 1, 1)
    source = Source(id="ambience", stem=click.key, marks=(mark(1, "b"), mark(3, "b", 8)), start=0, stop=12, role="bed", loop=True)
    door = Portal(zones=("a", "b"), changes=((0, 0), (4, None)), fade_samples=4)
    plan = Plan(samples=12, zones=("a", "b"), portals=(door,), sources=(source,))
    result = preview(plan, Listener(id="a", marks=(mark(0, "a"),)), (click,))
    np.testing.assert_allclose(result.stereo[:, 1], [1, 4 / 5, 2 / 3, 4 / 7, 1 / 2, 1 / 3, 1 / 5, 1 / 11, 0, 0, 0, 0])
    assert not result.stereo[:, 0].any()
    inside = preview(plan, Listener(id="b", marks=(mark(0, "b"),)), (click,))
    assert inside.stereo[8, 1] == pytest.approx(1 / 3)


def test_seam_rights_quiet_mute_and_clip() -> None:
    click = stem(1, 0)
    source = Source(id="cue", stem=click.key, marks=(mark(1, "dry"),), start=2, stop=8, role="bed", essential=True, alternative="Door closes.")
    plan = Plan(samples=8, zones=("dry",), portals=(), sources=(source,))
    listener = Listener(id="a", marks=(mark(0, "dry"),))
    for plan_variant, actual_stem, quiet, status in (
        (plan, replace(click, authorized=False), False, "rights unavailable"),
        (plan, replace(click, duration=None), False, "duration unavailable"),
        (plan, replace(click, digest="0" * 64), False, "stem bytes differ"),
        (replace(plan, sources=(replace(source, loop=True),)), click, False, "loop seam"),
        (replace(plan, sources=(replace(source, muted=True),)), click, False, "muted"),
        (plan, click, True, "muted"),
    ):
        result = preview(plan_variant, listener, (actual_stem,), quiet=quiet)
        assert not result.stereo.any()
        assert result.cues[0].status == status
        assert result.cues[0].alternative == "Door closes."
    doubled = replace(plan, sources=(source, replace(source, id="second")))
    result = preview(doubled, listener, (click,))
    assert result.clipped_samples == 1
    assert result.stereo[2, 1] == 2


def test_separated_impulses_expose_drift_and_duplicate_occurrences() -> None:
    click = stem(0.25)
    first = Source(id="one", stem=click.key, marks=(mark(1, "dry"),), start=4, stop=8, role="one-shot")
    second = replace(first, id="two", start=12, stop=16)
    third = replace(first, id="three", start=20, stop=24)
    plan = Plan(samples=24, zones=("dry",), portals=(), sources=(first, second, third))
    listener = Listener(id="a", marks=(mark(0, "dry"),))
    indices = np.flatnonzero(preview(plan, listener, (click,)).stereo[:, 1])
    assert indices.tolist() == [4, 12, 20]
    residual = drift(np.column_stack(([4, 12, 20], indices)))
    assert residual == (0, 0, 0)
    with pytest.raises(ValueError, match="ambiguous"):
        preview(replace(plan, sources=(first, first)), listener, (click,))
