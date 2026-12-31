from dataclasses import replace
from typing import Any

import numpy as np
import pytest

from scenographist_ml.errors import Refusal
from scenographist_ml.media.colour import CONFIG_SHA256, Grade, Locks, Metadata, Source, proof

LOCKS = Locks("a" * 64, "b" * 64, "c" * 64, "d" * 64)
LINEAR = Metadata("rec709", "D65", "linear", "full", "straight", "beauty")


def source(rgb: list[list[float]], alpha: list[float] | None = None) -> Source:
    return Source(
        np.array([rgb], dtype=np.float32),
        np.array([alpha or [1.0] * len(rgb)], dtype=np.float32),
        Metadata("rec709", "D65", "linear", "full", "straight", "beauty"),
        LOCKS,
        "e" * 64,
    )


def test_known_linear_patches_transfer_breakpoint_and_hdr_preview_clip() -> None:
    raw = source([[0.18, 0.18, 0.18], [0.003, 0.0031308, 0.004], [2, 0.5, 1]])
    result = proof(raw, Grade(0, (1, 1, 1)), CONFIG_SHA256)
    # Independent reference bytes from the IEC piecewise formula, rounded to the closest code.
    assert result.rgb8.tolist() == [[[118, 118, 118], [10, 10, 13], [255, 188, 255]]]
    assert result.above_white_channels == 1
    assert result.linear[0, 2, 0] == 2  # HDR survives the display proof.
    assert result.delivery == Metadata("rec709", "D65", "srgb", "full", "straight", "beauty")


def test_srgb_receiver_round_trip_and_double_transform_refusal() -> None:
    raw = source([[0, 0, 0], [0.18, 0.18, 0.18], [1, 1, 1]])
    a = proof(raw, Grade(0, (1, 1, 1)), CONFIG_SHA256)
    rec = Source(a.rgb8, a.alpha, a.delivery, LOCKS, raw.camera)
    b = proof(rec, Grade(0, (1, 1, 1)), CONFIG_SHA256)
    np.testing.assert_array_equal(a.rgb8, b.rgb8)
    np.testing.assert_allclose(b.linear[0, 1, :], 0.181164, atol=0.000002, rtol=0)
    with pytest.raises(Refusal, match="TRANSFER_MISMATCH"):
        proof(replace(raw, metadata=a.delivery), Grade(0, (1, 1, 1)), CONFIG_SHA256)


def test_premultiplied_edge_and_two_locked_views_keep_recovery() -> None:
    raw = source([[0.125, 0.25, 0], [0, 0, 0]], [0.5, 0])
    raw = replace(raw, metadata=replace(LINEAR, alpha="premultiplied"))
    original = raw.rgb.copy()
    grade = Grade(1, (1, 0.5, 1))
    first = proof(raw, grade, CONFIG_SHA256)
    second = proof(replace(raw, camera="f" * 64), grade, CONFIG_SHA256)
    np.testing.assert_array_equal(first.linear, [[[0.5, 0.5, 0], [0, 0, 0]]])
    np.testing.assert_array_equal(first.rgb8, second.rgb8)
    np.testing.assert_array_equal(first.alpha, raw.alpha)
    np.testing.assert_array_equal(raw.rgb, original)
    assert first.locks == second.locks == LOCKS
    assert first.recipe_sha256 == second.recipe_sha256 and first.camera != second.camera
    neutral = proof(raw, Grade(0, (1, 1, 1)), CONFIG_SHA256)
    np.testing.assert_array_equal(neutral.linear[0, 0], [0.25, 0.5, 0])


@pytest.mark.parametrize("transfer", ["pq", "hlg", "rec709-video", None])
def test_unqualified_transfer_is_explicit(transfer: Any) -> None:
    raw = source([[1, 0, 0]])
    with pytest.raises(Refusal, match="COLOUR_UNSUPPORTED"):
        proof(replace(raw, metadata=replace(LINEAR, transfer=transfer)), Grade(0, (1, 1, 1)), CONFIG_SHA256)


def test_wrong_config_missing_metadata_data_maps_and_invalid_samples() -> None:
    raw = source([[1, 0, 0]])
    for sha, lut in [("0" * 64, None), (CONFIG_SHA256, "1" * 64)]:
        with pytest.raises(Refusal, match="CONFIG_REFUSED"):
            proof(raw, Grade(0, (1, 1, 1)), sha, lut=lut)
    for metadata in [None, replace(LINEAR, primaries="display-p3"), replace(LINEAR, role="normal")]:
        with pytest.raises(Refusal, match="COLOUR_UNSUPPORTED"):
            proof(replace(raw, metadata=metadata), Grade(0, (1, 1, 1)), CONFIG_SHA256)
    for value in [-0.01, float("nan"), float("inf")]:
        with pytest.raises(Refusal, match="SAMPLE_REFUSED"):
            proof(source([[value, 0, 0]]), Grade(0, (1, 1, 1)), CONFIG_SHA256)
