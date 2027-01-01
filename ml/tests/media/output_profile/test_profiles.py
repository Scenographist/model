from dataclasses import replace
from fractions import Fraction as F
from typing import Any

import numpy as np
import pytest

from scenographist_ml.errors import Refusal
from scenographist_ml.media.output_profile import DisplayLimits, Intent, Print, Raster, Rect, plan


def test_hd_par_rotation_and_framing() -> None:
    square = Raster(1920, 1080)
    hd = plan(Intent("hd", square, "crop"), approved=frozenset({"hd"}))
    assert hd.status == "supported"
    assert hd.profile and hd.profile.delivery.aspect == F(16, 9)
    assert hd.profile.crop == Rect(F(0), F(0), F(1920), F(1080))
    portrait = plan(Intent("portrait", Raster(1080, 1920), "letterbox", rotation=90))
    assert portrait.profile and portrait.profile.oriented == square
    assert portrait.profile.content == Rect(F(0), F(2625, 4), F(1080), F(1215, 2))
    wide = plan(Intent("hd", Raster(720, 576, F(16, 15)), "crop"))
    assert wide.profile and wide.profile.crop == Rect(F(0), F(72), F(720), F(432))


def test_distinct_4k_presets_print_and_8k() -> None:
    source = Raster(4096, 2160)
    for name, width in [("uhd", 3840), ("dci", 4096)]:
        result = plan(Intent(name, source, "crop"))
        assert result.profile and result.profile.delivery == Raster(width, 2160)
    assert plan(Intent("4k", source, "crop")).status == "needs-clarification"
    result = plan(Intent("print", source, "crop", print_size=Print(F(24), F(36), 300, 1200)), approved=frozenset({"print"}))
    assert result.status == "requires-measured-capacity"
    assert result.profile and result.profile.delivery == Raster(7200, 10800)
    assert result.profile.peak_bytes >= 7200 * 10800 * 4
    assert "comparison-pixel-limit" in result.reasons
    assert plan(Intent("8k", source, "crop")).status == "requires-measured-capacity"


def test_plan_scale_keeps_world_size_and_density_is_explicit() -> None:
    paper = Print(F(500), F(1000), 300, scale=50)
    intent = Intent("print", Raster(3000, 6000), "crop", print_size=paper)
    result = plan(intent)
    assert result.profile and result.profile.delivery == Raster(3000, 6000)
    assert result.profile.paper_inches == (F(10), F(20))
    assert result.profile.print_size == paper
    assert plan(replace(intent, source=None)).status == "needs-clarification"


def test_xr_led_panorama_codec_and_titles() -> None:
    stereo = Intent("xr", Raster(960, 960), "crop", delivery=Raster(960, 960), eyes=(Raster(960, 960), Raster(960, 960)))
    result = plan(stereo)
    assert result.profile and result.profile.peak_bytes == 960 * 960 * 2 * (4 + 4 + 2 * 16)
    assert plan(replace(stereo, eyes=(Raster(960, 960), Raster(961, 960)))).reasons == ("eye-mismatch",)
    led = plan(Intent("led", Raster(640, 320), "crop", delivery=Raster(320, 160)))
    assert led.profile and led.profile.delivery == Raster(320, 160)
    assert plan(Intent("360", Raster(1200, 600), "crop")).profile is not None
    assert plan(Intent("360", Raster(1200, 599), "crop")).reasons == ("panorama-aspect",)
    odd = Intent("custom", Raster(7, 5), "crop", delivery=Raster(7, 5), codec="yuv420")
    assert plan(odd).reasons == ("codec-needs-even-axes",)
    title = Rect(F(0), F(0), F(400), F(50))
    cropped = plan(Intent("portrait", Raster(1920, 1080), "crop", title_safe=title))
    assert cropped.status == "needs-clarification" and "title-cropped" in cropped.reasons


def test_approval_does_not_restore_missing_source_detail() -> None:
    result = plan(Intent("hd", Raster(640, 360), "crop"), approved=frozenset({"hd"}))
    assert result.profile and result.profile.native_samples == (640, 360)
    assert result.reasons == ("source-below-delivery-detail",)


@pytest.mark.parametrize("bad", [True, None, "8", 0, -2, 0.5, float("nan"), 2**53])
def test_bad_axes_never_reach_layout(bad: Any) -> None:
    with pytest.raises(Refusal, match="RASTER_REFUSED"):
        Raster(bad, 4)


def test_render_scale_prices_distinct_surfaces_and_preserves_delivery_framing() -> None:
    delivery = Raster(640, 360)
    intent = Intent("web", delivery, "crop", delivery=delivery, render_scale=F(1, 2))
    reduced = plan(intent, approved=frozenset({"web"}))
    assert reduced.reasons == ("working-below-delivery-detail",)
    assert reduced.profile and reduced.profile.working == Raster(320, 180)
    assert reduced.profile.delivery == delivery and reduced.profile.native_samples == (640, 360)
    assert reduced.profile.effective_samples == (320, 180)
    # The source and delivery each have RGBA8, and two half-scale buffers have float32 RGBA.
    arrays = [np.empty((360, 640, 4), dtype=np.uint8) for _ in range(2)]
    arrays += [np.empty((180, 320, 4), dtype=np.float32) for _ in range(2)]
    assert reduced.profile.peak_bytes == sum(array.nbytes for array in arrays) == 3_686_400
    assert reduced.profile.crop == Rect(F(0), F(0), F(640), F(360))
    assert plan(intent, byte_budget=3_686_399).reasons == ("allocation-budget",)
    assert plan(intent, byte_budget=3_686_399).profile.preview is None  # type: ignore[union-attr]
    larger = plan(replace(intent, render_scale=F(8)))
    assert larger.profile and larger.profile.preview is None and "comparison-pixel-limit" in larger.reasons

    odd = Raster(7, 5)
    rounded = plan(Intent("web", odd, "crop", delivery=odd, render_scale=F(1, 2)))
    assert rounded.profile and rounded.profile.working == Raster(4, 3, F(21, 20))
    assert rounded.profile.working.aspect == rounded.profile.delivery.aspect == F(7, 5)


def test_declared_receiver_limits_and_transfer_metadata() -> None:
    limits = DisplayLimits(Raster(1920, 1080), frozenset({"sRGB", "Display-P3"}), frozenset({8, 10}), F(30))
    intent = Intent("film", Raster(640, 360), "crop", delivery=Raster(640, 360), codec="yuv420", colour="Display-P3")
    unqualified = plan(intent)
    assert unqualified.profile and unqualified.profile.preview is None and unqualified.reasons == ("display-profile-required",)
    assert plan(intent, approved=frozenset({"film"}), limits=limits).status == "supported"
    refused = plan(replace(intent, delivery=Raster(2048, 1080), bit_depth=16, rate=F(60)), limits=limits)
    assert refused.profile is None and refused.reasons == ("receiver-raster-limit", "receiver-bit-depth-unsupported", "receiver-frame-rate-limit")
    hd = Raster(640, 360)
    assert plan(Intent("xr", hd, "crop", delivery=hd, eyes=(hd, hd)), limits=limits).reasons == ("receiver-stereo-unsupported",)
    assert plan(replace(intent, colour="Rec2020-PQ"), limits=limits).reasons == ("receiver-colour-unsupported",)


@pytest.mark.parametrize("scale", [0.5, F(0), F(-1), F(1, 2**31), True, "1:2"])
def test_malformed_render_scale_is_refused_before_planning(scale: Any) -> None:
    with pytest.raises(Refusal, match="PROFILE_REFUSED"):
        plan(Intent("hd", Raster(1920, 1080), "crop", render_scale=scale))
