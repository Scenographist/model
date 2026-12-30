"""A made-up show of 30 minutes, played in different steps, and what that says about drift, lost cues, seeks and memory."""

import json
import random
import sys
import time
import tracemalloc
from collections import Counter
from collections.abc import Mapping
from fractions import Fraction
from pathlib import Path
from typing import Any

from ...canonical import Json, digest_of
from ...evaluation.cue_time import CLOCKS, Rate, text
from .clock import TICKS, Grid, TimeMap
from .recording import Recording, recording
from .score import Timeline, read
from .show import Show
from .walk import Walk

FILES = Path(__file__).parents[5] / "contracts/experience/dimensions/timeline"
MINUTES = 30
RATES = {
    "25": Rate(25, 1),
    "24000/1001": Rate(24000, 1001),
    "30000/1001": Rate(30000, 1001),
    "60": Rate(60, 1),
    "blocks of 1024 at 48000": Rate(48000, 1024),
}


def load(name: str) -> dict[str, Any]:
    out: dict[str, Any] = json.loads((FILES / name).read_text())
    return out


def long_show(minutes: int = MINUTES) -> tuple[Timeline, Recording]:
    r = random.Random(30)  # noqa: S311  the same show every time
    end = minutes * 60
    tracks = [{"id": f"t{i}", "target": {"kind": "light", "id": f"lamp-{i}"}, "param": "intensity", "base": 0} for i in range(40)]

    def change() -> dict[str, Any]:
        ats = sorted(r.sample(range(1, 200), 3))
        points = [{"at": a * TICKS // 25, "value": round(r.random(), 3)} for a in ats]
        return {"trackId": f"t{r.randrange(40)}", "curve": r.choice(["linear", "step"]), "points": points}

    def cue(id: str, trigger: Mapping[str, Any]) -> dict[str, Any]:
        return {"id": id, "order": r.randrange(5), "trigger": dict(trigger), "changes": [change() for _ in range(2)]}

    frames = [r.randrange(end * 30000 // 1001) for _ in range(900)]
    cues = [cue(f"time-{i}", {"type": "time", "at": f * 1001 * TICKS // 30000}) for i, f in enumerate(frames)]
    cues += [cue(f"room-{i}", {"type": "zone-entry", "zoneId": f"room-{i % 6}", "after": 0, "rearm": "every-entry"}) for i in range(30)]
    follows = [{"id": f"after-{i}", "order": 0, "after": {"cueId": f"room-{i}", "delay": TICKS * i}, "changes": [change()]} for i in range(30)]
    score = {
        "version": 1, "frameRate": {"num": 30000, "den": 1001}, "durationTicks": end * TICKS, "loop": None, "tracks": tracks, "cues": cues,
    }  # fmt: skip
    line = read({"schema": "scenographist.timeline/v1", "score": score, "follows": follows})
    marks, station = [], Fraction(0)
    for t in range(0, end + 1, 10):
        marks.append((Fraction(t), station))
        station = min(Fraction(60), max(Fraction(0), station + r.choice([-6, 0, 4, 8])))
    walk = Walk("visitor", "main", tuple(marks))
    said: list[dict[str, Any]] = [{"id": "start", "at": 0, "kind": "play"}]
    for i in range(1, 12):
        at = i * end * TICKS // 12
        said += [{"id": f"pause-{i}", "at": at, "kind": "pause"}, {"id": f"play-{i}", "at": at + 7 * TICKS, "kind": "play"}]
    out = recording(line, said)
    for e in walk.events({f"room-{i}": (Fraction(10 * i), Fraction(10 * i + 8)) for i in range(6)}):
        out.add(e)
    return line, out


def stepped(told: Recording, rate: Rate, until: int) -> Show:
    """As a display or a sound card does it: up to the start of each frame, with every frame counted from zero."""
    show, grid, frame = Show(told.line), Grid(rate), 1
    for e in (*told.events, None):
        to = e.at if e else until
        while (at := int(grid.start(frame) * TICKS)) < to:
            show.advance(at)
            frame += 1
        show.advance(to)
        if e:
            show.apply(e)
    return show


def report(minutes: int = MINUTES) -> dict[str, Json]:
    line, told = long_show(minutes)
    until = minutes * 60 * TICKS
    whole = told.at(until, fresh=True)
    want = Counter((f.occurrence, f.tick, f.wall) for f in whole.sent)
    rates: dict[str, Json] = {}
    for name, rate in RATES.items():
        got = [Counter((f.occurrence, f.tick, f.wall) for f in stepped(told, rate, until).sent) for _ in range(2)]
        last = Grid(rate).locate(Fraction(minutes * 60)).index
        drift = {}
        for version, ticks in CLOCKS.items():
            at = TimeMap(Grid(rate), Grid(Rate(48000, 1)), ticks)
            drift[f"version{version}"] = text(max(abs(at.tick(at.frames.start(i))[1]) for i in range(max(0, last - 2000), last + 1)))
        rates[name] = {
            "lastFrame": last,
            "dropped": (want - got[0]).total(),
            "sentTwice": (got[0] - want).total(),
            "secondReplayDiffers": got[0] != got[1],
            "farthestFrameFromATick": drift,
        }
    return {
        "schema": "scenographist.timeline.report/v1",
        "evidence": "synthetic",
        "minutes": minutes,
        "score": line.digest,
        "cues": len(line.cues),
        "events": len(told.events),
        "sent": len(whole.sent),
        "sentDigest": digest_of([[f.occurrence, f.tick, f.wall] for f in whole.sent]),
        "rates": rates,
    }


def measure() -> None:
    _, told = long_show()
    until, r = MINUTES * 60 * TICKS, random.Random(1)  # noqa: S311
    tracemalloc.start()
    start = time.perf_counter()
    told.at(until)
    print(f"first replay with checkpoints: {(time.perf_counter() - start) * 1000:.0f} ms (with memory counted)")
    print(f"most memory {tracemalloc.get_traced_memory()[1] / 2**20:.1f} MiB")
    tracemalloc.stop()
    for fresh, runs in ((False, 1000), (True, 60)):
        took = []
        for _ in range(runs):
            at = r.randrange(until)
            start = time.perf_counter()
            told.at(at, fresh=fresh).values()
            took.append((time.perf_counter() - start) * 1000)
        took.sort()
        way = "from the beginning" if fresh else "with checkpoints"
        print(f"{way}: p50 {took[runs // 2]:.2f} ms, p95 {took[int(runs * 0.95)]:.2f} ms, {runs} times")


if __name__ == "__main__":
    if sys.argv[1:] == ["--measure"]:
        measure()
    else:
        print(json.dumps(report(), indent=1))
