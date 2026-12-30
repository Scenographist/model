"""The product's playback score, version 1, read as it is, and three things beside it that the product has no words for."""

from collections.abc import Mapping, Sequence
from dataclasses import dataclass, field
from fractions import Fraction
from math import isfinite
from typing import Any

from ...canonical import digest_of
from ...errors import Refusal, need
from ...evaluation.cue_time import MAX_TICK, Rate

#: Of `shared/playback/score.ts`.
PARAMS = ("intensity", "gain", "level", "visible", "move-x", "move-y", "move-z", "turn")
KINDS = ("object", "zone", "stop", "light", "camera", "media")
SCHEMA = "scenographist.timeline/v1"


@dataclass(frozen=True, slots=True)
class Change:
    track: str
    step: bool
    points: tuple[tuple[int, Fraction], ...]


@dataclass(frozen=True, slots=True)
class Track:
    id: str
    kind: str
    target: str
    param: str
    base: Fraction


@dataclass(frozen=True, slots=True)
class Cue:
    id: str
    order: int
    #: time, manual, zone-entry, or after-cue, which the product doesn't have.
    trigger: str
    #: For a zone, the earliest tick. After another cue, the ticks in between.
    at: int
    changes: tuple[Change, ...]
    #: The zone, or the cue that comes before.
    of: str = ""
    #: How often one pass may fire it. 0 is without end.
    most: int = 1

    @property
    def rank(self) -> tuple[int, int, str]:
        return self.at, self.order, self.id


@dataclass(frozen=True, slots=True)
class Timeline:
    rate: Rate
    duration: int
    loop: tuple[int, int] | None
    tracks: Mapping[str, Track]
    cues: Mapping[str, Cue]
    #: Of the text that was read. The timeline never changes; another one has another digest.
    digest: str
    #: Cues that the product can't hold, with what it lacks.
    beyond: Mapping[str, str]
    #: Time cues and those that wait for Go, in the order in which they come.
    timed: tuple[Cue, ...] = field(init=False, repr=False)
    followers: Mapping[str, tuple[Cue, ...]] = field(init=False, repr=False)

    def __post_init__(self) -> None:
        object.__setattr__(self, "timed", tuple(sorted((c for c in self.cues.values() if c.trigger in {"time", "manual"}), key=lambda c: c.rank)))
        after: dict[str, tuple[Cue, ...]] = {}
        for c in sorted(self.cues.values(), key=lambda c: c.rank):
            if c.trigger == "after-cue":
                after[c.of] = (*after.get(c.of, ()), c)
        object.__setattr__(self, "followers", after)


def _keys(value: object, needed: str, allowed: str = "") -> Mapping[str, Any]:
    if not isinstance(value, Mapping):
        raise Refusal("SCORE_REFUSED", f"expected {needed}")
    missing, extra = set(needed.split()) - set(value), set(value) - set(needed.split()) - set(allowed.split())
    need(not missing and not extra, "SCORE_REFUSED", f"missing {sorted(missing)}, not known {sorted(extra)}")
    return value


def _tick(value: object) -> int:
    if type(value) is not int or not 0 <= value <= MAX_TICK:
        raise Refusal("SCORE_REFUSED", "a time is a whole number of ticks")
    return value


def _value(value: object) -> Fraction:
    if isinstance(value, bool) or not isinstance(value, int | float) or not isfinite(value):
        raise Refusal("SCORE_REFUSED", "a value is a finite number")
    # The number that people read, which is also what JSON holds, and not the nearest one in binary.
    return Fraction(repr(value))


def _list(value: object, most: int) -> Sequence[Any]:
    if not isinstance(value, list) or len(value) > most:
        raise Refusal("SCORE_REFUSED", f"a list of at most {most}")
    return value


def _name(value: object) -> str:
    if not isinstance(value, str) or not 0 < len(value) <= 200:
        raise Refusal("SCORE_REFUSED", "an id")
    return value


def _change(raw: object, tracks: Mapping[str, Track]) -> Change:
    c = _keys(raw, "trackId curve points")
    need(c["curve"] in {"linear", "step"} and c["trackId"] in tracks, "SCORE_REFUSED", f"a change of {c['trackId']}")
    points = tuple((_tick(p["at"]), _value(p["value"])) for p in (_keys(p, "at value") for p in _list(c["points"], 64)))
    need(points and all(a[0] < b[0] for a, b in zip(points, points[1:], strict=False)), "SCORE_REFUSED", "points have to rise")
    return Change(c["trackId"], c["curve"] == "step", points)


def _changes(raw: object, tracks: Mapping[str, Track]) -> tuple[Change, ...]:
    return tuple(_change(c, tracks) for c in _list(raw, 64))


def _order(value: object) -> int:
    need(type(value) is int and 0 <= value <= 1_000_000, "SCORE_REFUSED", "an order")
    assert isinstance(value, int)  # noqa: S101  for the type checker
    return value


def _cue(raw: object, tracks: Mapping[str, Track]) -> Cue:
    c = _keys(raw, "id order trigger changes", "label stopId")
    id, order, changes, t = _name(c["id"]), _order(c["order"]), _changes(c["changes"], tracks), c["trigger"]
    match t:
        case {"type": "time" | "manual" as kind}:
            return Cue(id, order, kind, _tick(_keys(t, "type at")["at"]), changes)
        case {"type": "zone-entry"}:
            _keys(t, "type zoneId", "after rearm")
            rearm = t.get("rearm", "once")
            need(rearm in {"once", "every-entry"}, "SCORE_REFUSED", "rearm")
            return Cue(id, order, "zone-entry", _tick(t.get("after", 0)), changes, _name(t["zoneId"]), int(rearm == "once"))
    raise Refusal("SCORE_REFUSED", f"the trigger of {id}")


def read(raw: object) -> Timeline:
    """`score` is the product's own. `follows` are cues that come after another one, and `most` limits entries."""
    doc = _keys(raw, "schema score", "follows most")
    need(doc["schema"] == SCHEMA, "SCHEMA_UNKNOWN", SCHEMA)
    s = _keys(doc["score"], "version frameRate durationTicks loop tracks cues")
    need(s["version"] == 1, "SCORE_UNSUPPORTED", "only version 1 of the score; the product turns version 2 into it")
    tracks: dict[str, Track] = {}
    for t in (_keys(t, "id target param base", "label") for t in _list(s["tracks"], 500)):
        target = _keys(t["target"], "kind id")
        need(t["param"] in PARAMS and target["kind"] in KINDS and t["id"] not in tracks, "SCORE_REFUSED", f"the track {t['id']}")
        tracks[_name(t["id"])] = Track(t["id"], target["kind"], _name(target["id"]), t["param"], _value(t["base"]))
    listed = [_cue(c, tracks) for c in _list(s["cues"], 2000)]
    beyond: dict[str, str] = {}
    for f in (_keys(f, "id order after changes") for f in _list(doc.get("follows", []), 2000)):
        after = _keys(f["after"], "cueId delay")
        listed.append(Cue(_name(f["id"]), _order(f["order"]), "after-cue", _tick(after["delay"]), _changes(f["changes"], tracks), after["cueId"], 0))
        beyond[f["id"]] = "comes after another cue"
    cues = {c.id: c for c in listed}
    need(len(cues) == len(listed) and not cues.keys() & tracks.keys(), "ID_TWICE", "an id is there twice")
    for id, most in doc.get("most", {}).items():
        need(id in cues and cues[id].trigger == "zone-entry" and cues[id].most == 0, "SCORE_REFUSED", f"{id} doesn't fire at every entry")
        need(type(most) is int and most >= 2, "SCORE_REFUSED", "a limit from 2")
        c = cues[id]
        cues[id] = Cue(c.id, c.order, c.trigger, c.at, c.changes, c.of, most)
        beyond[id] = f"fires {most} times at most"
    _no_circle(cues)
    f = _keys(s["frameRate"], "num den")
    loop = None if s["loop"] is None else (_tick(_keys(s["loop"], "start end")["start"]), _tick(s["loop"]["end"]))
    duration = _tick(s["durationTicks"])
    need(loop is None or loop[0] < loop[1] <= duration, "SCORE_REFUSED", "a loop within the score")
    return Timeline(Rate(f["num"], f["den"]), duration, loop, tracks, cues, digest_of(dict(doc)), beyond)


def _no_circle(cues: Mapping[str, Cue]) -> None:
    done: set[str] = set()
    for id in cues:
        way: list[str] = []
        here = id
        while here not in done and cues[here].trigger == "after-cue":
            need(here not in way, "FOLLOWS_ITSELF", f"{here} comes after itself")
            way.append(here)
            here = cues[here].of
            need(here in cues, "SCORE_REFUSED", f"{way[-1]} comes after a cue that isn't there")
        done.update(way)
