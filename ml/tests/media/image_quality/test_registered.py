from dataclasses import replace
from typing import Any

import numpy as np
import pytest
from numpy.typing import NDArray

from scenographist_ml.media.image_quality import Frame, Registration, compare

APPROVAL = "f" * 64
REG = Registration("a" * 64, 3, "b" * 64, "c" * 64, (0, 0, 8, 8), "aligned-box/v1", APPROVAL)


def target() -> Frame:
    rgb = np.full((8, 8, 3), 0.4, dtype=np.float32)
    rgb[2:6, 2:4] = 0.6
    ids = np.zeros((8, 8), dtype=np.int32)
    ids[2:6, 2:4] = 1  # Door.
    ids[0:2, 6:8] = 2  # Sign.
    return Frame(REG, rgb, ids, np.ones((8, 8), dtype=np.float32), np.ones((8, 8), dtype=np.float32))


def upscale(frame: Frame) -> Frame:
    def repeat(v: NDArray[Any]) -> NDArray[Any]:
        return v.repeat(2, 0).repeat(2, 1)

    return Frame(frame.registration, repeat(frame.rgb), repeat(frame.ids), repeat(frame.alpha), repeat(frame.confidence))


def test_an_exact_rescale_passes_with_no_reconstructed_detail_claim() -> None:
    a = target()
    for b in (target(), upscale(a)):
        decision = compare(a, b, approved=APPROVAL)
        assert decision.status == "accepted"
        assert decision.max_colour_error == 0
        assert decision.detail == "reference-band-only"


@pytest.mark.parametrize("damage", ["door", "sign", "noise", "lettering", "clipped"])
def test_local_faults_are_not_hidden_by_similar_pixels(damage: str) -> None:
    a, b = target(), upscale(target())
    if damage == "door":
        b.ids[b.ids == 1] = 0
    if damage == "sign":
        b.ids[:4, 12:16] = 0
        b.ids[:4, 8:12] = 2
    if damage == "noise":
        b.rgb[6, 6] += 0.2
        b.rgb[6, 7] -= 0.2
    if damage == "lettering":
        b.rgb[0:3, 14] = 0.85
    if damage == "clipped":
        b.rgb[6:8, 4:6] = 1.0
    decision = compare(a, b, approved=APPROVAL)
    assert decision.status == "rejected"
    if damage in {"door", "sign"}:
        assert decision.reasons == ("structure-changed",)
        assert decision.max_colour_error is None
    if damage == "noise":
        assert "unverified-detail" in decision.reasons
    if damage == "clipped":
        assert "new-clipping" in decision.reasons


def test_registration_and_shape_gates_withhold_numeric_verdicts() -> None:
    a = target()
    for b in (
        replace(a, registration=replace(REG, revision=2)),
        replace(a, registration=replace(REG, camera="d" * 64)),
        replace(a, registration=replace(REG, transform="unknown")),
        replace(a, registration=replace(REG, region=(1, 0, 8, 8))),
        replace(a, rgb=a.rgb[:7]),
    ):
        result = compare(a, b, approved=APPROVAL)
        assert result.status == "blocked" and result.max_colour_error is None
    assert compare(a, a, approved="e" * 64).status == "blocked"


def test_excluded_samples_are_counted_and_cannot_hide_a_door() -> None:
    a, b = target(), target()
    for f in (a, b):
        f.alpha[0, 0] = 0.0
        f.confidence[0, 1] = 0.25
    b.rgb[0, :2] = 1.0
    result = compare(a, b, approved=APPROVAL)
    assert result.status == "accepted"
    assert (result.transparent_pixels, result.low_confidence_pixels, result.compared_pixels) == (1, 1, 62)
    assert result.transparent_rgb_error == pytest.approx(0.6)
    assert result.low_confidence_rgb_error == pytest.approx(0.6)
    b.alpha[b.ids == 1] = 0.0
    assert compare(a, b, approved=APPROVAL).reasons == ("coverage-changed",)


def test_changed_partial_transparency_rejects_even_when_both_samples_stay_transparent() -> None:
    a, b = target(), target()
    a.alpha[0, 0] = 0.5
    b.alpha[0, 0] = 0.25
    result = compare(a, b, approved=APPROVAL)
    assert result.status == "rejected"
    assert result.reasons == ("alpha-changed",)
    assert result.max_alpha_error == 0.25
    assert result.max_colour_error is None


def test_downsampling_reports_reference_detail_that_an_exact_average_hides() -> None:
    candidate = target()
    smooth = upscale(candidate)
    accepted = compare(smooth, candidate, approved=APPROVAL)
    assert accepted.status == "accepted" and accepted.detail == "candidate-band-only"
    assert accepted.peak_lost_reference_detail == 0
    # Positive and negative linework cancel in the independent four-pixel box average.
    fine = upscale(candidate)
    fine.rgb[0, 0] = 0.2
    fine.rgb[0, 1] = 0.6
    lost = compare(fine, candidate, approved=APPROVAL)
    assert lost.status == "rejected" and lost.reasons == ("native-detail-lost",)
    assert lost.max_colour_error == pytest.approx(0, abs=1e-7)
    assert lost.peak_lost_reference_detail == pytest.approx(0.2)
    assert lost.peak_unverified_detail == 0


def test_a_clipped_fine_pixel_is_not_hidden_by_its_box_average() -> None:
    reference = target()
    reference.rgb[0, 0] = 0.96
    fine = upscale(reference)
    fine.rgb[0, 0] = 1
    comparison = compare(reference, fine, approved=APPROVAL)
    assert comparison.status == "rejected" and comparison.reasons == ("new-clipping",)
    assert comparison.newly_clipped_channels == 3
    assert comparison.max_colour_error == pytest.approx(0.01)


@pytest.mark.parametrize("bad", [None, "0008", (2**31 - 1, 0, 8, 8)])
def test_bad_common_region_never_produces_scores(bad: Any) -> None:
    frame = replace(target(), registration=replace(REG, region=bad))
    result = compare(frame, frame, approved=APPROVAL)
    assert result.status == "blocked" and result.reasons == ("registration-mismatch",)
    assert result.max_colour_error is None and result.peak_lost_reference_detail is None
