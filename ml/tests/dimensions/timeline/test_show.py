"""The show of `gallery.v1.json`, worked out by hand. Times are in seconds."""

import copy
from fractions import Fraction as F
from typing import Any

import pytest

from scenographist_ml.canonical import Json
from scenographist_ml.dimensions.timeline.clock import TICKS as S
from scenographist_ml.dimensions.timeline.clock import Grid
from scenographist_ml.dimensions.timeline.handover import hand_over, product_score
from scenographist_ml.dimensions.timeline.moment import Clip, clip, envelope, when
from scenographist_ml.dimensions.timeline.recording import Recording, event, product_events, recording
from scenographist_ml.dimensions.timeline.report import load
from scenographist_ml.dimensions.timeline.score import read
from scenographist_ml.dimensions.timeline.walk import Walk
from scenographist_ml.evaluation.cue_time import Rate

from .test_clock import code

DOC = load("gallery.v1.json")
LINE = read(DOC)
PLAY = {"id": "play", "at": 0, "kind": "play"}


def told(*events: dict[str, Any]) -> Recording:
    return recording(LINE, [PLAY, *[{**e, "at": int(e["at"] * S), **({"to": int(e["to"] * S)} if "to" in e else {})} for e in events]])


def sent(r: Recording, until: float) -> dict[str, float]:
    return {f.cue: f.tick / S for f in r.at(int(until * S)).sent}


def walk(*marks: tuple[int, int]) -> Walk:
    return Walk("w", "main", tuple((F(t), F(s)) for t, s in marks))


INNER = {"inner": (F(3), F(7))}


def test_lingering_delays_the_reveal_and_not_the_clock() -> None:
    # The threshold is at 3 m. One goes there in 6 s. The other stands at 2 m until second 20 and is there at 22.
    for w, at in ((walk((0, 0), (8, 4)), 6), (walk((0, 0), (4, 2), (20, 2), (22, 3)), 22)):
        r = Recording(LINE, [event(PLAY), *w.events(INNER)])
        assert sent(r, 39) == {"dim": 4, "flash": 12, "reveal": at, "step": at, "chime": at + 2}
    # Somebody who never crosses it sees no reveal, and nobody says when it would have been.
    r = Recording(LINE, [event(PLAY), *walk((0, 0), (30, 2)).events(INNER)])
    assert sent(r, 39) == {"dim": 4, "flash": 12}
    assert code(lambda: when(r.at(39 * S), "chime")) == "NOT_FIRED"


def test_without_go_nothing_fires_and_the_show_waits() -> None:
    show = told().at(500 * S)
    assert (show.held, show.tick, show.last("finale")) == ("finale", 40 * S, None)
    r = told({"id": "g", "at": 47, "kind": "go"})
    fire = when(r.at(50 * S), "finale")
    assert (fire.tick, fire.wall, r.at(50 * S).value("lamp")) == (40 * S, 47 * S, F(2, 5))
    # Said too early, it is not kept for later.
    assert told({"id": "g", "at": 10, "kind": "go"}).at(60 * S).held == "finale"


def test_an_event_that_is_told_twice_happens_once() -> None:
    r = told({"id": "in", "at": 5, "kind": "visitor", "zones": ["inner"]})
    assert r.add(event({"id": "in", "at": 5 * S, "kind": "visitor", "zones": ["inner"]})) is False
    assert [f.cue for f in r.at(9 * S).sent] == ["dim", "reveal", "step", "chime"]
    assert code(lambda: r.add(event({"id": "in", "at": 6 * S, "kind": "visitor", "zones": ["inner"]}))) == "EVENT_DIFFERS"


def test_coming_back_repeats_only_what_repeats_and_only_as_often_as_it_may() -> None:
    r = Recording(LINE, [event(PLAY), *walk((0, 0), (6, 6), (12, 0), (18, 6), (24, 0), (30, 6)).events(INNER)])
    assert [(f.cue, f.tick / S) for f in r.at(39 * S).sent if f.cue in {"reveal", "step"}] == [("reveal", 3), ("step", 3), ("step", 15)]


def test_an_event_that_comes_late_says_what_should_have_been() -> None:
    r = told({"id": "in-2", "at": 9, "kind": "visitor", "zones": ["inner"]})
    late = r.late(event({"id": "in-1", "at": 5 * S, "kind": "visitor", "zones": ["inner"]}), 12 * S)
    assert [f.occurrence for f in late.undue] == ["reveal/in-2", "step/in-2", "reveal/in-2>chime/0/start"]
    assert [(f.cue, f.wall / S) for f in late.missing] == [("reveal", 5), ("step", 5), ("chime", 7)]


def test_all_streams_are_right_after_a_pause_a_jump_and_the_way_back() -> None:
    r = told(
        {"id": "in", "at": 5, "kind": "visitor", "zones": ["inner"]},
        {"id": "p", "at": 6, "kind": "pause"},
        {"id": "q", "at": 16, "kind": "play"},
        {"id": "s", "at": 17, "kind": "seek", "to": 13.5},
        {"id": "b", "at": 18, "kind": "reverse"},
    )
    film = Clip("film", "reveal", F(10), Grid(Rate(24000, 1001)))
    # One second into the slide, 1 of 3 m in 2 s. It stands still for the pause.
    for wall in (6, 16):
        show = r.at(wall * S)
        assert (show.tick, show.value("slide"), show.value("screen"), show.value("hum")) == (6 * S, F(3, 2), F(0), F(0))
        assert clip(show, film).index == 23
    # The jump comes on the very tick of the chime, 7 s, and goes past that and the flash at 12 s. Neither is sent, and both have left their mark.
    show = r.at(17 * S)
    assert (show.tick, show.value("lamp"), show.value("slide")) == (27 * S // 2, F(1), F(3))
    assert [f.cue for f in show.fires if f.chased] == ["chime", "flash"]
    assert [f.cue for f in show.sent] == ["dim", "reveal", "step"]
    # Backwards from 14.5 s: at 23.5 s on the wall it is 9 s, two seconds into the chime.
    show = r.at(47 * S // 2)
    assert (show.tick, show.value("hum"), clip(show, film).index) == (9 * S, F(1, 2), 95)
    # At 4.5 s nobody has come in yet.
    show = r.at(28 * S)
    assert (show.value("screen"), clip(show, film).status, show.value("lamp")) == (F(1), "waiting", F(3, 10))


def test_a_cancelled_cue_does_not_come_and_one_that_has_fired_stays() -> None:
    enter = {"id": "in", "at": 5, "kind": "visitor", "zones": ["inner"]}
    assert "chime" not in sent(told(enter, {"id": "x", "at": 6, "kind": "cancel", "cue": "chime"}), 39)
    late = told(enter, {"id": "x", "at": 7.5, "kind": "cancel", "cue": "chime"}).at(8 * S)
    assert (late.last("chime") is not None, late.value("hum")) == (True, F(1))
    # Back before the moment it was cancelled, it is as if nobody had.
    again = told(enter, {"id": "x", "at": 6, "kind": "cancel", "cue": "flash"}, {"id": "s", "at": 8, "kind": "seek", "to": 5.5})
    assert "flash" in sent(again, 39)


def test_what_comes_later_is_not_told() -> None:
    show = told().at(6 * S)
    assert show.value("lamp", 6 * S) == F(3, 5)
    assert code(lambda: show.value("lamp", 7 * S)) == "NOT_YET"
    assert envelope(show, "lamp", Grid(Rate(25, 1)), 100, 3) == [F(1, 5), F(26, 125), F(27, 125)]
    assert code(lambda: envelope(show, "lamp", Grid(Rate(25, 1)), 149, 3)) == "NOT_YET"
    assert code(lambda: envelope(show, "lamp", Grid(Rate(11, 1)), 0, 9)) == "NOT_WHOLE"


def test_a_recording_that_is_over_or_starts_again() -> None:
    show = told({"id": "in", "at": 5, "kind": "presence", "zones": ["inner"]}).at(30 * S)
    grid = Grid(Rate(48000, 1))
    assert clip(show, Clip("c", "reveal", F(25), grid)).status == "over"
    around = clip(show, Clip("c", "reveal", F(10), grid, again=True))
    assert (around.index, around.turns) == (5 * 48000, 2)
    assert clip(show, Clip("c", "finale", F(10), grid)).status == "waiting"


def test_the_take_is_never_changed() -> None:
    before = copy.deepcopy(DOC)
    told({"id": "s", "at": 5, "kind": "seek", "to": 20}).at(30 * S)
    assert (before, read(DOC).digest) == (DOC, LINE.digest)


def test_a_show_that_the_product_can_not_hold_is_given_to_a_person_whole() -> None:
    assert code(lambda: product_score(DOC)) == "PRODUCT_CANNOT"
    move: Json = {"op": "move", "object": "plinth", "x": 1}
    plain = {"schema": DOC["schema"], "score": DOC["score"]}
    assert product_score(plain) is DOC["score"]
    only = hand_over(plain, copy.deepcopy(plain), [move])
    assert (only.status, only.operations) == ("edit", (move,))
    # The room could be changed by itself. Together with a cue it isn't.
    both = hand_over(plain, DOC, [move])
    assert (both.status, both.operations, both.cues) == ("manual", (), ("chime", "step"))
    assert both.together[0] == move
    assert both.unsupported == {"chime": "comes after another cue", "step": "fires 2 times at most"}
    longer = copy.deepcopy(plain)
    longer["score"]["durationTicks"] += 1
    assert hand_over(plain, longer, []).status == "manual"
    assert [e.kind for e in product_events([event(PLAY)])] == ["play"]
    assert code(lambda: product_events([event({"id": "r", "at": 0, "kind": "reverse"})])) == "PRODUCT_CANNOT"


@pytest.mark.parametrize(
    ("path", "value", "want"),
    [
        (("schema",), "x", "SCHEMA_UNKNOWN"),
        (("score", "version"), 2, "SCORE_UNSUPPORTED"),
        (("score", "durationTicks"), 1.5, "SCORE_REFUSED"),
        (("score", "cues", 0, "trigger"), {"type": "sunset"}, "SCORE_REFUSED"),
        (("score", "cues", 0, "trigger", "at"), -1, "SCORE_REFUSED"),
        (("score", "cues", 0, "changes", 0, "trackId"), "nobody", "SCORE_REFUSED"),
        (("score", "tracks", 0, "base"), float("nan"), "SCORE_REFUSED"),
        (("score", "cues", 0, "id"), "flash", "ID_TWICE"),
        (("follows", 0, "after", "cueId"), "chime", "FOLLOWS_ITSELF"),
        (("follows", 0, "after", "cueId"), "nobody", "SCORE_REFUSED"),
        (("most", "step"), 1, "SCORE_REFUSED"),
        (("extra",), 1, "SCORE_REFUSED"),
    ],
)
def test_a_score_that_says_something_else_is_refused(path: tuple[Any, ...], value: object, want: str) -> None:
    doc = copy.deepcopy(DOC)
    at: Any = doc
    for p in path[:-1]:
        at = at[p]
    at[path[-1]] = value
    assert code(lambda: read(doc)) == want


@pytest.mark.parametrize(
    "raw",
    [
        {"kind": "explode"},
        {"kind": "seek"},
        {"kind": "play", "to": 1},
        {"kind": "play", "at": 0.5},
        {"kind": "play", "at": -1},
        {"kind": "presence", "zones": "inner"},
        {"kind": "seek", "to": 61 * S},
        {"kind": "cancel", "cue": "nobody"},
    ],
)
def test_an_event_that_makes_no_sense_is_refused(raw: dict[str, Any]) -> None:
    assert code(lambda: told().add(event({"id": "e", "at": 1, **raw}))) in {"EVENT_UNKNOWN", "EVENT_REFUSED", "OUT_OF_RANGE", "CUE_UNKNOWN"}
