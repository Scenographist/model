from dataclasses import replace
from fractions import Fraction as F
from math import atan, degrees

import pytest

from scenographist_ml.errors import Refusal
from scenographist_ml.media.displays import Calibration, Content, Led, Rect, Region, Surface, Tile, Viewer, ViewReading, plan
from scenographist_ml.vision.camera import Camera, Sight

FULL = Rect(0, 0, 1, 1)
TITLE = Region("subtitles", Rect(0.35, 0.13, 0.65, 0.22))
VIEWERS = (Viewer("front", (0.0, 0.0, 4.0)), Viewer("back", (0.0, 0.0, 8.0)))
MEDIA = Content((1920, 1080), FULL)
RECT = Surface("wall", "a" * 64, "m", (0, 0, 0), (1, 0, 0), (0, 1, 0), (0, 0, 1), F("4.8"), F("2.7"))


def ppd(reading: ViewReading) -> float:
    assert reading.worst_ppd is not None
    return reading.worst_ppd


def tile(id: str = "lamp", *, region: Rect = FULL, x: float = 0, z: float = 4.8) -> Tile:
    # z=4.8 m and fx=1920 px give 1 m of depth per metre of image width.
    camera = Camera(id, 1920, 1920, 960, 540, (x, 0, z), 0, 0)
    width, height = z / 2, z * 1080 / (2 * 1920)
    pairs = [
        ((-width + x, height, 0), (0, 0)),
        ((width + x, height, 0), (1920, 0)),
        ((width + x, -height, 0), (1920, 1080)),
        ((-width + x, -height, 0), (0, 1080)),
    ]
    controls = tuple(Sight(f"corner-{i}", p, pixel, 0.25) for i, (p, pixel) in enumerate(pairs))
    return Tile(id, camera, (1920, 1080), region, (0.9, 1.1), Calibration("b" * 64, controls, 1.0))


def test_ideal_wall_and_cabinet_rounding() -> None:
    ideal = plan(RECT, MEDIA, VIEWERS, (TITLE,), led=Led(F("0.0025")))
    assert ideal.state == "sampled"
    assert ideal.raster == (1920, 1080)
    rounded = plan(RECT, MEDIA, VIEWERS, (TITLE,), led=Led(F("0.0025"), (256, 256)))
    assert rounded.state == "hold"
    assert rounded.cabinets == (8, 5)
    assert rounded.raster == (2048, 1280)
    assert rounded.active_metres == (F("5.12"), F("3.2"))


def test_two_surface_gallery_and_independent_corner_projection() -> None:
    p = plan(RECT, MEDIA, VIEWERS, (TITLE,), tiles=(tile(),))
    assert p.state == "sampled"
    assert p.regions[0].geometric_coverage == pytest.approx(1.0)
    for actual, expected in zip(p.projectors[0].corners, [(-2.4, 1.35, 0), (2.4, 1.35, 0), (2.4, -1.35, 0), (-2.4, -1.35, 0)], strict=True):
        assert actual == pytest.approx(expected)
    assert p.projectors[0].control_error_px == pytest.approx(0.0)
    portrait = replace(RECT, id="panel", right=(0, 1, 0), up=(-1, 0, 0), width=F("2.7"), height=F("4.8"))
    failure = plan(portrait, MEDIA, VIEWERS, (TITLE,), led=Led(F("0.0025")))
    assert failure.raster == (1080, 1920)
    assert failure.state == "failed"
    portrait_content = Content((1080, 1920), FULL)
    fixed = plan(portrait, portrait_content, VIEWERS, (TITLE,), led=Led(F("0.0025")))
    assert fixed.state == "sampled"
    assert portrait == replace(portrait)


def test_tiling_counts_overlaps_and_refuses_a_gap_inside_the_title() -> None:
    # This title is centered in the vertical span both tiles can actually light.
    title = Region("centre-title", Rect(0.35, 0.42, 0.65, 0.58))
    left = tile("left", region=Rect(0, 0, 0.51, 1), x=-1.2, z=2.6)
    right = tile("right", region=Rect(0.49, 0, 1, 1), x=1.2, z=2.6)
    overlap = plan(RECT, MEDIA, VIEWERS, (title,), tiles=(left, right))
    assert overlap.regions[0].geometric_coverage == pytest.approx(1.0)
    assert overlap.regions[0].overlap_fraction == pytest.approx(0.02 / 0.30)
    gap = plan(RECT, MEDIA, VIEWERS, (title,), tiles=(left, replace(right, region=Rect(0.52, 0, 1, 1))))
    assert gap.state == "failed"
    assert gap.regions[0].region_error == pytest.approx(0.01 / 0.30)


def test_missing_calibration_bad_throw_mirror_and_warp() -> None:
    for t, reason in (
        (replace(tile(), calibration=None), "missing-calibration"),
        (replace(tile(), throw_range=(1.1, 1.5)), "incompatible-throw"),
        (replace(tile(), mirrored=True), "unsupported-mirror"),
    ):
        report = plan(RECT, MEDIA, VIEWERS, (TITLE,), tiles=(t,))
        assert report.state in ("hold", "failed")
        assert report.projectors[0].reason == reason
        assert report.regions[0].geometric_coverage is None
    wrong = replace(RECT, normal=(0, 0, -1))
    with pytest.raises(Refusal, match="DISPLAY_REFUSED"):
        plan(wrong, MEDIA, VIEWERS, (TITLE,), led=Led(F("0.0025")))
    warped = plan(replace(RECT, warp_metres=F("0.02")), MEDIA, VIEWERS, (TITLE,), led=Led(F("0.0025")))
    assert warped.state == "hold"
    assert warped.findings == ("unsupported-warp",)
    assert warped.regions == ()


def test_viewer_sightline_sampling_and_content_are_recomputed() -> None:
    faces = (((-10.0, -10.0, 2.0), (10.0, -10.0, 2.0), (10.0, 10.0, 2.0)), ((-10.0, -10.0, 2.0), (10.0, 10.0, 2.0), (-10.0, 10.0, 2.0)))
    baseline = plan(RECT, MEDIA, VIEWERS, (TITLE,), led=Led(F("0.0025")))
    assert ppd(baseline.regions[0].views[0]) < ppd(baseline.regions[0].views[1])
    closer = plan(RECT, MEDIA, (Viewer("front", (0.0, 0.0, 2.0)),), (TITLE,), led=Led(F("0.0025")))
    assert ppd(closer.regions[0].views[0]) < ppd(baseline.regions[0].views[0])
    blocked = plan(RECT, MEDIA, VIEWERS, (TITLE,), led=Led(F("0.0025")), occluders=faces)
    assert blocked.state == "failed"
    assert all(v.visible_samples == 0 for v in blocked.regions[0].views)
    cropped = plan(RECT, Content((1920, 1080), Rect(0.25, 0.25, 0.75, 0.75)), VIEWERS, (TITLE,), led=Led(F("0.0025")))
    assert ppd(cropped.regions[0].views[0]) < ppd(baseline.regions[0].views[0])
    assert cropped.source_fraction == 0.25
    with pytest.raises(Refusal, match="DISPLAY_BUDGET"):
        plan(RECT, MEDIA, VIEWERS, (TITLE,), led=Led(F("0.0025")), max_work=1)


def test_missing_device_and_photometry_never_invent_a_number() -> None:
    no_pitch = plan(RECT, MEDIA, VIEWERS, (TITLE,), led=Led(None))
    assert no_pitch.state == "hold"
    assert no_pitch.regions[0].geometric_coverage is None and no_pitch.regions[0].views[0].worst_ppd is None
    target = replace(TITLE, minimum_lux=80.0)
    missing = plan(RECT, MEDIA, VIEWERS, (target,), tiles=(tile(),))
    assert missing.state == "hold" and missing.regions[0].brightness == "unknown"
    dark = plan(RECT, MEDIA, VIEWERS, (replace(target, calibrated_lux=70, photometry_source="2" * 64),), tiles=(tile(),))
    assert dark.state == "failed" and dark.regions[0].brightness == "below-stated-minimum"
    candidate = plan(RECT, MEDIA, VIEWERS, (TITLE,), tiles=(replace(tile(), throw_range=(1.1, 1.5)),))
    assert candidate.projectors[0].square_on_distance_m == pytest.approx((5.28, 7.2))


def test_overlap_uses_the_worst_contributing_sampling_density() -> None:
    full = tile()
    c, cal = full.camera, full.calibration
    assert cal is not None
    lower = replace(
        full,
        id="lower-resolution",
        raster=(960, 540),
        camera=replace(c, fx=c.fx / 2, fy=c.fy / 2, cx=c.cx / 2, cy=c.cy / 2),
        calibration=replace(cal, targets=tuple(replace(s, pixel=(s.pixel[0] / 2, s.pixel[1] / 2)) for s in cal.targets)),
    )
    only_high = plan(RECT, MEDIA, VIEWERS, (TITLE,), tiles=(full,))
    only_low = plan(RECT, MEDIA, VIEWERS, (TITLE,), tiles=(lower,))
    paired = plan(RECT, MEDIA, VIEWERS, (TITLE,), tiles=(full, lower))
    assert ppd(only_low.regions[0].views[0]) < ppd(only_high.regions[0].views[0])
    assert ppd(paired.regions[0].views[0]) == ppd(only_low.regions[0].views[0])


def test_pixel_aspect_keeps_surface_framing_and_exposes_anisotropic_detail() -> None:
    format_with_wide_pixels = Content((960, 1080), FULL, F(2))
    centre = replace(TITLE, bounds=Rect(0.5 - 1e-6, 0.5 - 1e-6, 0.5 + 1e-6, 0.5 + 1e-6))
    report = plan(RECT, format_with_wide_pixels, VIEWERS, (centre,), led=Led(F("0.0025")), expected_revision=RECT.revision)
    assert report.state == "sampled" and report.content_rect == FULL and report.raster == (1920, 1080)
    assert report.regions[0].geometric_coverage == pytest.approx(1.0)
    front = report.regions[0].views[0]
    # At centre a native content sample spans 5 mm horizontally and 2.5 mm vertically.
    expected = (1 / degrees(atan(0.005 / 4)), 1 / degrees(atan(0.0025 / 4)))
    assert front.worst_ppd_xy == pytest.approx(expected, rel=3e-7)
    assert front.worst_ppd == pytest.approx(expected[0], rel=3e-7)
    required = replace(centre, minimum_ppd=20)
    rejected = plan(RECT, format_with_wide_pixels, VIEWERS, (required,), led=Led(F("0.0025")))
    assert rejected.state == "failed"
    assert rejected.findings == ("subtitles/front: below required pixels per degree",)
    unknown = plan(RECT, format_with_wide_pixels, VIEWERS, (required,), led=Led(None))
    assert unknown.state == "hold" and unknown.regions[0].views[0].worst_ppd_xy is None
    with pytest.raises(Refusal, match="pixel aspect"):
        plan(RECT, replace(format_with_wide_pixels, pixel_aspect=F(-1)), VIEWERS, (centre,), led=Led(F("0.0025")))


def test_current_surface_and_planar_control_registration() -> None:
    projector = tile()
    controls = projector.calibration
    assert controls is not None
    old = replace(projector, calibration=replace(controls, surface_revision="0" * 64))
    stale = plan(RECT, MEDIA, VIEWERS, (TITLE,), tiles=(old,))
    assert stale.state == "hold" and stale.regions[0].geometric_coverage is None
    assert stale.projectors[0].reason == "stale-control-registration"
    with pytest.raises(Refusal, match="STALE_DISPLAY"):
        plan(RECT, MEDIA, VIEWERS, (TITLE,), tiles=(projector,), expected_revision="0" * 64)

    x_points = (-1.0, -0.5, 0.5, 1.0)
    collinear = tuple(Sight(f"line-{i}", (x, 0, 0), (960 + x * 400, 540), 0.25) for i, x in enumerate(x_points))
    line = replace(projector, calibration=replace(controls, targets=collinear))
    refused = plan(RECT, MEDIA, VIEWERS, (TITLE,), tiles=(line,))
    assert refused.state == "hold" and refused.projectors[0].reason == "controls-do-not-span-plane"
    off = replace(controls.targets[0], place=(-2.4, 1.35, 0.01))
    off_plane = replace(projector, calibration=replace(controls, targets=(off, *controls.targets[1:])))
    held = plan(RECT, MEDIA, VIEWERS, (TITLE,), tiles=(off_plane,))
    assert held.state == "hold" and held.projectors[0].reason == "controls-off-surface-plane"


@pytest.mark.parametrize(("width", "pitch"), [(F("0.001"), F("0.0025")), (F(800), F("0.00001"))])
def test_unresolved_led_axes_are_held_before_surface_quality_claims(width: F, pitch: F) -> None:
    surface = replace(RECT, width=width)
    held = plan(surface, MEDIA, (Viewer("far", (0.0, 0.0, 1000.0)),), (TITLE,), led=Led(pitch))
    assert held.state == "hold" and held.raster is None and held.active_metres is None
    assert "active-raster-unresolved" in held.findings
    assert held.regions[0].views[0].worst_ppd is None
