"""Something said after a complete request must never vanish (#340). Two of these went ahead before the review."""

from dataclasses import replace

import pytest

from scenographist_ml.brief_comparison.evaluate import scenes
from scenographist_ml.brief_comparison.ground import ground

HEADS = (
    "Move the bench 0.5 m along +x", "Move the case 0.5 m away from the pillar", "Move the case 0.5 m away from the pillar so the gap is 1 m",
    "Raise the bench by 0.2 m", "Turn the bench to face the door", "Aim camera 1 at the bench", "Keep 1 m between the bench and the white plinth",
)  # fmt: skip
THINGS = (
    " and the screen", ", the screen", ", no, the screen", " or the screen", ", the screen too", " with the screen", " like the screen",
    " from the screen",
    " to the screen",    ", also the screen", " then the screen", ", but the screen", ", wait, the screen", " / the screen",
    " (the screen)", "; the screen", ". The screen",
    ", rather the screen",    " for the screen", " in the screen", " on the screen", " by the screen", " at the screen", " near the screen",
)  # fmt: skip
MORE = (
    " and 2 m",
    ", 2 m",
    " or 2 m",
    " (2 m)",
    ". 2 m",
    " to 2 m",
    " by 2 m",
    " in 3 s",
    " at 3 s",
    " along +z",
    " and +z",
    ", +z",
    " left",
    ", left",
    " down",
)


@pytest.mark.parametrize("head", HEADS)
def test_an_afterthought_stops_the_request(head: str) -> None:
    b = scenes()["gallery"]
    assert ground(replace(b, text=f"{head}.")).decision == "PROCEED"
    ahead = [t for t in (*THINGS, *MORE) if ground(replace(b, text=f"{head}{t}.")).decision == "PROCEED"]
    assert ahead == []


@pytest.mark.parametrize(("locale", "text"), [
    ("fr", "Déplace le banc de 0,5 m le long de +x et la vitrine."), ("fr", "Déplace le banc de 0,5 m le long de +x, non, la vitrine."),
    ("de", "Verschiebe die Bank um 0,5 m entlang +x und die Vitrine."), ("de", "Verschiebe die Bank um 0,5 m entlang +x, nein, die Vitrine."),
])  # fmt: skip
def test_so_it_is_in_the_other_languages(locale: str, text: str) -> None:
    assert ground(replace(scenes()["gallery"], text=text, locale=locale)).decision == "REFUSE"


def test_what_belongs_to_the_request_still_goes_ahead() -> None:
    b = scenes()["gallery"]
    of = ground(replace(b, text="Move the bench 0.5 m along the +x axis of the sculpture."))
    assert of.decision == "PROCEED" and of.intents[0].frame is not None and of.intents[0].frame.value == "object:sculpture-1"
    other = ground(replace(b, text="Move the bench 0.5 m along +x, not the case."))
    assert [i.target.value for i in other.intents] == ["bench-1"]
