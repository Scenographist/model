from dataclasses import replace
from fractions import Fraction as F
from typing import Any

import pytest

from scenographist_ml.errors import Refusal
from scenographist_ml.media.output_profile import Intent, Print, Raster, Rect, plan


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
