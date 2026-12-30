import json

from scenographist_ml.dimensions.timeline.report import load, report

from .product import FILE, text


def test_the_published_report_lost_and_repeated_nothing() -> None:
    told = load("report.v1.json")
    assert (told["minutes"], told["sent"] > 1000) == (30, True)
    for r in told["rates"].values():
        assert (r["dropped"], r["sentTwice"], r["secondReplayDiffers"], r["farthestFrameFromATick"]["version1"]) == (0, 0, False, "0")


def test_two_minutes_of_it_are_computed_again() -> None:
    now = report(2)
    assert isinstance(now["rates"], dict)
    assert all(isinstance(r, dict) and (r["dropped"], r["sentTwice"], r["secondReplayDiffers"]) == (0, 0, False) for r in now["rates"].values())


def test_the_shows_for_the_product_are_what_the_replay_says_now() -> None:
    assert FILE.read_text() == text()
    assert json.loads(text())
