"""The replay against the slow trace, on thousands of small random shows."""

import random
from typing import Any

import pytest

from scenographist_ml.dimensions.timeline.recording import Recording, event, recording
from scenographist_ml.dimensions.timeline.score import read

from .made import events, show
from .trace import run

SEEDS = range(40)
UNTIL = 80


def made(seed: int, i: int) -> tuple[dict[str, Any], list[dict[str, Any]], random.Random]:
    r = random.Random(seed * 1000 + i)  # noqa: S311
    doc = show(r, product=False)
    return doc, events(r, doc, product=False), r


@pytest.mark.parametrize("seed", SEEDS)
def test_every_stream_agrees_with_the_trace(seed: int) -> None:
    for i in range(50):
        doc, raw, r = made(seed, i)
        told = Recording(read(doc), map(event, raw), every=7)
        for until in sorted(r.sample(range(UNTIL), 3)):
            want = run(doc, [e for e in raw if e["at"] <= until], until).state()
            for fresh in (True, False):
                got = told.at(until, fresh=fresh).state()
                assert {k: got[k] for k in want} == want, (seed, i, until, fresh)
            assert told.at(until, fresh=True).state() == told.at(until).state()


@pytest.mark.parametrize("seed", range(8))
def test_late_and_repeated_events_change_nothing_in_the_end(seed: int) -> None:
    for i in range(50):
        doc, raw, r = made(seed + 500, i)
        line = read(doc)
        want = recording(line, raw).at(UNTIL, fresh=True).state()
        told = Recording(line, every=5)
        for e in r.sample(raw + raw, 2 * len(raw)):
            told.add(event(e))
            told.at(r.randrange(UNTIL))
        assert told.at(UNTIL).state() == want


@pytest.mark.parametrize("seed", range(8))
def test_in_how_many_steps_the_clock_runs_makes_no_difference(seed: int) -> None:
    for i in range(50):
        doc, raw, r = made(seed + 900, i)
        told = recording(read(doc), raw)
        want = told.at(UNTIL, fresh=True)
        start = r.randrange(UNTIL)
        show = told.at(start, fresh=True)
        for e in [e for e in told.events if e.at > start]:
            while show.wall < e.at:
                show.advance(min(e.at, show.wall + r.randint(1, 5)))
            show.apply(e)
        while show.wall < UNTIL:
            show.advance(show.wall + 1)
        assert show.state() == want.state()
        occurrences = [f.occurrence for f in want.sent]
        assert len(set(occurrences)) == len(occurrences)


@pytest.mark.parametrize("seed", range(8))
def test_running_backwards_to_a_tick_shows_what_a_seek_there_shows(seed: int) -> None:
    for i in range(50):
        doc, raw, r = made(seed + 1300, i)
        line, at = read(doc), r.randrange(UNTIL)
        raw = [e for e in raw if e["at"] < at]
        now = recording(line, raw).at(at)
        back = r.randint(1, 10)
        ran = recording(line, [*raw, {"id": "x", "at": at, "kind": "reverse"}]).at(at + back)
        to = max(0, now.tick - back)
        jumped = recording(line, [*raw, {"id": "x", "at": at, "kind": "seek", "to": to}]).at(at)
        assert (ran.tick, ran.values(), [f.occurrence for f in ran.fires]) == (to, jumped.values(), [f.occurrence for f in jumped.fires])
