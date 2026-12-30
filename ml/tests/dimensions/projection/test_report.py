from scenographist_ml.dimensions.projection.report import FILES, load, overlay, report


def test_points_come_back_as_closely_as_the_published_report_says() -> None:
    told, now = load("report.v1.json"), report(500)
    assert {k: now[k] for k in ("schema", "cases", "route")} == {k: told[k] for k in ("schema", "cases", "route")}
    # The last digit of a rounding error may differ between machines, so the limit is the one that the page states.
    for key, limit in (("largestResidualMetresBelow", 1e-9), ("largestResidualPixelsBelow", 1e-6)):
        for r in (told, now):
            values = r[key]
            assert isinstance(values, dict)
            assert values
            assert all(float(v) <= limit for v in values.values())


def test_the_published_overlay_is_what_the_code_draws() -> None:
    assert (FILES / "overlay.svg").read_text() == overlay()
