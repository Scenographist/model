"""What a proposed change of cues does to the exact times of a show, and what a person has to do by hand (#342).

    scene + request + proposal -> report

A report never applies anything. The product has no scene operation for one cue. Its rehearsal panel replaces the whole
score at once, and that stays with a person: such an operation says nothing about which cue it moves. So a request that
holds a cue ends as `manual`, and the edit of the room is withheld with it, because half of a joint change is another
change.

    nothing   nobody asked for anything
    spatial   only the room changes, and every time that depends on it still holds
    manual    the times hold, and a person sets the cues
    conflict  a rule about time breaks, or a cue gets in the way of another
    ask       something that decides the answer is not known
    refused   the request or the proposal is about something else, incomplete or wrong
"""

from bisect import bisect
from collections import defaultdict
from collections.abc import Callable, Iterable, Mapping, Sequence
from dataclasses import dataclass, replace
from fractions import Fraction
from typing import Any

from ..canonical import Json, digest_of
from ..errors import Refusal, need
from .cue_time import CLOCKS, MAX_TICK, SECONDS, Moment, Rate, Span, between, exact, root, text, timecode

#: Both formats of the planner's proposal. What the second one says about its wishes is a claim, and is worked out here again.
PROPOSALS = ("sceno.model.layout-proposal/v1", "sceno.model.layout-proposal/v2")
#: The planner's reason when it gives the whole plan to a person (#349).
CUE_HANDOFF = "cue-needs-a-person"
SCENE, REQUEST, REPORT = "sceno.model.cue-scene/v1", "sceno.model.cue-request/v1", "sceno.model.cue-report/v1"
#: The product's own limits for a score.
MAX_CUES, MAX_TRACKS, MAX_RULES, MAX_OBJECTS = 2000, 500, 4000, 2000
#: Pairs and rules that are written out. More are counted, and the report says that it is cut.
MAX_LISTED = 200
#: More overlaps than this on one track are no show that a person could check.
MAX_CLASHES = 20_000
#: Operations on the room and whether they can change where something stands.
OPERATIONS: Mapping[str, bool] = {"move": True, "resize": True, "rotate": True, "set material": False, "set notes": False, "reparent": True}
VERDICTS = ("refused", "ask", "conflict", "manual", "spatial", "nothing")
Point = tuple[Fraction, Fraction, Fraction]


@dataclass(frozen=True, slots=True)
class Object:
    at: Point
    size: Point
    turned: bool

    def half(self) -> tuple[Fraction, Fraction]:
        """Half of the floor it covers. A turned object gets half its longest line, which is never too little."""
        x, z = self.size[0] / 2, self.size[2] / 2
        if not self.turned:
            return x, z
        most = root(x * x + z * z)[1]
        return most, most


@dataclass(frozen=True, slots=True)
class Cue:
    id: str
    kind: str
    #: Ticks. For a cue that waits for a visitor the earliest time.
    at: int
    order: int
    zone: str | None
    #: Track to the ticks until its last point.
    tracks: Mapping[str, int]

    @property
    def length(self) -> int:
        return max(self.tracks.values(), default=0)

    @property
    def key(self) -> tuple[int, int, str]:
        return self.at, self.order, self.id


@dataclass(frozen=True, slots=True)
class Anchor:
    zone: str | None
    #: Ticks, or None when nobody has measured it.
    at: int | None
    jitter: int
    route: tuple[tuple[Fraction, Fraction], ...]
    width: Fraction
    depends: frozenset[str]


@dataclass(frozen=True, slots=True)
class Rule:
    id: str
    first: Mapping[str, Any]
    then: Mapping[str, Any]
    least: int | None
    most: int | None


@dataclass(frozen=True, slots=True)
class Scene:
    project: str
    id: str
    revision: int
    sha256: str
    #: None when the clock is not known.
    per_second: int | None
    clock_problem: str | None
    frames: Rate
    duration: int
    loop: tuple[int, int] | None
    cues: Mapping[str, Cue]
    objects: Mapping[str, Object]
    anchors: Mapping[str, Anchor]
    rules: tuple[Rule, ...]
    points: Mapping[str, Point]


def _shape(value: object, keys: set[str], what: str, optional: frozenset[str] = frozenset()) -> dict[str, Any]:
    need(isinstance(value, dict) and keys <= set(value) <= keys | optional, "SCENE_REFUSED", f"{what} has other fields than it should")
    return value  # type: ignore[return-value]


def _tick(value: object, what: str) -> int:
    need(type(value) is int and 0 <= value <= MAX_TICK, "SCENE_REFUSED", f"{what} is a whole number of ticks from 0")
    return value  # type: ignore[return-value]


def _name(value: object, what: str) -> str:
    need(isinstance(value, str) and 1 <= len(value) <= 200, "SCENE_REFUSED", f"{what} is a name of 1 to 200 letters")
    return value  # type: ignore[return-value]


def _metres(value: object, n: int = 3) -> tuple[Fraction, ...]:
    """The product holds metres as JavaScript numbers. The decimal text of one is what a person wrote."""
    ok = (
        isinstance(value, list | tuple)
        and len(value) == n
        and all(isinstance(v, int | float) and not isinstance(v, bool) and abs(v) <= 10_000 for v in value)
    )
    need(ok, "SCENE_REFUSED", f"a place is {n} numbers in metres")
    return tuple(Fraction(repr(v)) for v in value)  # type: ignore[attr-defined]


def _unique(rows: Sequence[tuple[str, Any]], what: str, most: int) -> dict[str, Any]:
    out = dict(rows)
    need(len(out) == len(rows) <= most, "SCENE_REFUSED", f"{what}: a name appears twice, or there are more than {most}")
    return out


def _cue(raw: Mapping[str, Any]) -> Cue:
    c = _shape(raw, {"id", "order", "trigger", "changes"}, "a cue", frozenset({"label", "stopId"}))
    t = c["trigger"]
    kind = t.get("type") if isinstance(t, dict) else None
    need(kind in ("time", "manual", "zone-entry"), "SCENE_REFUSED", "a cue has a trigger that is not known")
    need(type(c["order"]) is int, "SCENE_REFUSED", "the order of a cue is a whole number")
    tracks: dict[str, int] = {}
    for change in c["changes"]:
        points = [_tick(p["at"], "a point") for p in change["points"]]
        need(points and points == sorted(set(points)), "SCENE_REFUSED", "the points of a change rise")
        tracks[_name(change["trackId"], "a track")] = max(points[-1], tracks.get(change["trackId"], 0))
    waits = kind == "zone-entry"
    return Cue(
        _name(c["id"], "a cue"),
        str(kind),
        _tick(t.get("after", 0) if waits else t["at"], "a cue"),
        c["order"],
        t["zoneId"] if waits else None,
        tracks,
    )


def _anchor(raw: Mapping[str, Any]) -> Anchor:
    a = _shape(raw, {"id", "kind", "zone", "at", "basis", "jitter", "route", "width", "dependsOn"}, "an anchor")
    need(
        a["basis"] in ("measured", "assumed", "missing") and (a["at"] is None) == (a["basis"] == "missing"),
        "SCENE_REFUSED",
        "an anchor says where its time is from",
    )
    route = tuple(_metres(p, 2) for p in a["route"])
    at = None if a["at"] is None else _tick(a["at"], "an anchor")
    return Anchor(a["zone"], at, _tick(a["jitter"], "a jitter"), route, _metres([a["width"]], 1)[0], frozenset(a["dependsOn"]))  # type: ignore[arg-type]


def read_scene(raw: Any, *, scene_digest: Callable[[Any], str] = digest_of) -> Scene:
    """Refuses what it can't read. A clock that is missing or unknown is kept as a question, because a person can answer it."""
    fields = {"schema", "project", "scene", "revision", "clock", "score", "objects", "points", "anchors", "rules"}
    s = _shape(raw, fields, "a scene", frozenset({"note"}))
    need(s["schema"] == SCENE and type(s["revision"]) is int and s["revision"] >= 0, "SCENE_REFUSED", "not a scene of this format")
    score, clock = s["score"], s["clock"]
    need(
        isinstance(score, dict) and isinstance(score.get("cues"), list) and isinstance(score.get("tracks"), list),
        "SCENE_REFUSED",
        "a scene has a score",
    )
    version, per_second, problem = score.get("version"), None, None
    if not isinstance(clock, dict) or type(clock.get("ticksPerSecond")) is not int or clock.get("origin") != "show-start":
        problem = "the clock of the score and where it starts are not given"
    elif version not in CLOCKS or CLOCKS[version] != clock["ticksPerSecond"] or (version == 2 and score.get("ticksPerSecond") != CLOCKS[2]):
        problem = f"a score of version {version} does not run at {clock['ticksPerSecond']} ticks per second"
    else:
        per_second = clock["ticksPerSecond"]
    tracks = _unique([(_name(t["id"], "a track"), t) for t in score["tracks"]], "tracks", MAX_TRACKS)
    cues = _unique([(c.id, c) for c in map(_cue, score["cues"])], "cues", MAX_CUES)
    need(all(set(c.tracks) <= set(tracks) for c in cues.values()), "SCENE_REFUSED", "a cue drives a track that is not there")
    objects = _unique([
        (_name(o["id"], "an object"), Object(_metres(o["position"]), _metres(o["size"]), any(o.get("rotation", [0, 0, 0]))))  # type: ignore[arg-type]
        for o in s["objects"]
    ], "objects", MAX_OBJECTS)  # fmt: skip
    anchors = _unique([(_name(a["id"], "an anchor"), _anchor(a)) for a in s["anchors"]], "anchors", MAX_OBJECTS)
    rules = _unique([(r["id"], _rule(r)) for r in s["rules"]], "rules", MAX_RULES)
    frames, loop = score["frameRate"], score.get("loop")
    return Scene(
        _name(s["project"], "a project"), _name(s["scene"], "a scene"), s["revision"], scene_digest(raw), per_second, problem,
        Rate(frames["num"], frames["den"]), _tick(score["durationTicks"], "a length"), (loop["start"], loop["end"]) if loop else None,
        cues, objects, anchors, tuple(rules.values()), {k: _metres(v) for k, v in s["points"].items()},  # type: ignore[misc]
    )  # fmt: skip


def _rule(raw: Mapping[str, Any]) -> Rule:
    r = _shape(raw, {"id", "from", "to", "min", "max"}, "a rule", frozenset({"why"}))
    ends = [r["min"], r["max"]]
    need(all(e is None or type(e) is int for e in ends) and ends != [None, None], "SCENE_REFUSED", "a rule has a least or a most, in ticks")
    need(None in ends or ends[0] <= ends[1], "SCENE_REFUSED", "the least of a rule is over its most")
    return Rule(_name(r["id"], "a rule"), r["from"], r["to"], r["min"], r["max"])


class _Unknown(Exception):
    """A time that nobody can work out from what is there."""

    def __init__(self, code: str, about: str) -> None:
        super().__init__(code, about)
        self.code, self.about = code, about


def _moment(s: Scene, p: Mapping[str, Any], lost: Mapping[str, str]) -> Moment:
    """Seconds of show time of one end of a rule. `lost` names anchors whose measurement no longer holds, and why."""
    each = Fraction(1, s.per_second or 1)
    if "anchor" in p:
        need(p["anchor"] in s.anchors, "SCENE_REFUSED", "a rule names an anchor that is not there")
        a = s.anchors[p["anchor"]]
        if p["anchor"] in lost:
            raise _Unknown(lost[p["anchor"]], p["anchor"])
        if a.at is None:
            raise _Unknown("ANCHOR_MISSING", p["anchor"])
        return Moment(a.at * each, {f"anchor {p['anchor']}": (-a.jitter * each, a.jitter * each)} if a.jitter else {})
    need(p.get("cue") in s.cues, "SCENE_REFUSED", "a rule names a cue that is not there")
    c = s.cues[p["cue"]]
    start = Moment(c.at * each)
    if c.zone is not None:
        here = next((i for i, a in s.anchors.items() if a.zone == c.zone), None)
        if here is None:
            raise _Unknown("ANCHOR_MISSING", f"zone {c.zone}")
        visitor = _moment(s, {"anchor": here}, lost)
        first, last = visitor.span
        # The product fires it on the way in, and only then. Who comes in too early stands inside and sees nothing.
        if last < start.at:
            raise _Unknown("ZONE_CUE_WOULD_NOT_FIRE", c.id)
        if first < start.at:
            raise _Unknown("ZONE_CUE_MAY_NOT_FIRE", c.id)
        start = visitor
    if p.get("edge", "start") == "end":
        start = start.later(c.length * each)
    if "sample" in p:
        need(type(p["sample"]) is int and p["sample"] >= 0, "SCENE_REFUSED", "a sample is counted from 0")
        start = start.later(p["sample"] * Rate(p["rate"], 1).each)
    if "heardAt" in p:
        need(p["from"] in s.objects and p["heardAt"] in s.points, "SCENE_REFUSED", "a rule names a loudspeaker or a place that is not there")
        speed = exact(p["metresPerSecond"])
        need(speed > 0, "SCENE_REFUSED", "sound needs a speed")
        a3, b3 = s.objects[p["from"]].at, s.points[p["heardAt"]]
        low, high = root(sum(((x - y) ** 2 for x, y in zip(a3, b3, strict=True)), Fraction(0)))
        start = start.later(low / speed, {f"way of {p['from']} to {p['heardAt']}": (Fraction(0), (high - low) / speed)} if high > low else None)
    return start


def _judge(s: Scene, r: Rule, lost: Mapping[str, str]) -> dict[str, Json]:
    """One rule in one state of the show, with how far it is outside, in exact ticks."""
    per = s.per_second or 1
    try:
        low, high = between(_moment(s, r.first, lost), _moment(s, r.then, lost))
    except _Unknown as gap:
        return {"state": "unknown", "because": gap.code, "about": gap.about, "ticks": None, "outsideTicks": None}
    low, high = low * per, high * per
    least, most = (None if e is None else Fraction(e) for e in (r.least, r.most))
    if (least is None or low >= least) and (most is None or high <= most):
        state, out = "holds", Fraction(0)
    elif least is not None and high < least:
        state, out = "broken", high - least
    elif most is not None and low > most:
        state, out = "broken", low - most
    else:
        # Neither yes nor no: it depends on something that is only known within limits.
        state, out = "uncertain", max(least - low if least is not None else Fraction(0), high - most if most is not None else Fraction(0))
    return {"state": state, "because": None, "about": None, "ticks": _span(low, high), "outsideTicks": text(out)}


def _span(low: Fraction, high: Fraction) -> Json:
    return [text(low)] if low == high else [text(low), text(high)]


def _touches(o: Object, route: Sequence[tuple[Fraction, Fraction]], width: Fraction) -> bool:
    """Whether the floor under an object meets the walked strip. The strip gets square corners, so it is never too thin."""
    hx, hz = (h + width / 2 for h in o.half())
    cx, cz = o.at[0], o.at[2]
    for (ax, az), (bx, bz) in zip(route, route[1:], strict=False):
        enter, leave = Fraction(0), Fraction(1)
        for a, d, c, h in ((ax, bx - ax, cx, hx), (az, bz - az, cz, hz)):
            if d == 0:
                if abs(a - c) >= h:
                    break
                continue
            t0, t1 = sorted(((c - h - a) / d, (c + h - a) / d))
            enter, leave = max(enter, t0), min(leave, t1)
        else:
            if enter < leave:
                return True
    return False


def _apply(s: Scene, ops: Sequence[Mapping[str, Any]]) -> tuple[Scene, set[str]]:
    objects, moved = dict(s.objects), set()
    for op in ops:
        whole = op.get("type") == "set scene setting" and op.get("key") == "playback-score"
        need(not whole, "SCORE_REPLACED_WHOLE", "the proposal replaces the whole score, and does not say which cues it changes")
        need(op.get("type") in OPERATIONS, "OPERATION_REFUSED", "an operation that this check does not know")
        i = op.get("id")
        need(i in objects, "STALE_OBJECT", f"the proposal changes {str(i)[:80]}, which is not in this revision")
        o = objects[str(i)]
        if op["type"] == "move":
            p = op["position"]
            o = replace(o, at=_metres([p["x"], p["y"], p["z"]]))  # type: ignore[arg-type]
        elif op["type"] == "resize":
            p = op["size"]
            o = replace(o, size=_metres([p["width"], p["height"], p["depth"]]))  # type: ignore[arg-type]
        elif op["type"] == "rotate":
            o = replace(o, turned=any(op["rotation"].values()))
        if OPERATIONS[op["type"]]:
            moved.add(str(i))
        objects[str(i)] = o
    return replace(s, objects=objects), moved


def _lost(before: Scene, after: Scene, moved: set[str]) -> dict[str, str]:
    """Anchors whose measured time was taken in another room."""
    out: dict[str, str] = {}
    for i, a in before.anchors.items():
        if a.depends & moved:
            out[i] = "ANCHOR_DEPENDS_ON_MOVED"
        elif any(_touches(after.objects[m], a.route, a.width) for m in sorted(moved)):
            out[i] = "ROUTE_BLOCKED"
    return out


@dataclass(frozen=True, slots=True)
class Finding:
    level: str
    code: str
    message: str
    ids: tuple[str, ...]
    detail: Mapping[str, Json]

    def to_json(self) -> dict[str, Json]:
        return {
            "level": self.level,
            "code": self.code,
            "message": self.message,
            "ids": list(self.ids),
            **({"detail": dict(self.detail)} if self.detail else {}),
        }


class _Report:
    """What has been found so far."""

    def __init__(self) -> None:
        self.findings: list[Finding] = []
        #: Operations on the room, as soon as they are read, so that a refusal further on still names what it holds back.
        self.ops: list[Mapping[str, Any]] = []
        self.body: dict[str, Json] = {"scene": None, "cues": [], "rules": [], "order": None, "handoff": None}

    def say(self, level: str, code: str, message: str, *ids: str, **detail: Json) -> None:
        self.findings.append(Finding(level, code, message, ids, detail))

    @property
    def levels(self) -> set[str]:
        return {f.level for f in self.findings}


def _wish(s: Scene, raw: Any, say: Callable[..., None]) -> tuple[str, Fraction] | None:
    """The wanted start of a cue in exact ticks, which may lie between two."""
    w = _shape(raw, {"cue"}, "a wish", frozenset({"at", "by"}))
    need(("at" in w) != ("by" in w), "REQUEST_REFUSED", "a wish names a time or a shift, and not both")
    i, value = str(w["cue"])[:200], w["at"] if "at" in w else w["by"]
    if i not in s.cues:
        say("refused", "CUE_NOT_IN_REVISION", "The request names a cue that is not in this revision.", i)
        return None
    value = value if isinstance(value, dict) else {}
    unit, amount = value.get("unit"), exact(value["value"]) if "value" in value else None
    per = Fraction(s.per_second or 1)
    if amount is not None and unit in SECONDS:
        ticks = amount * SECONDS[str(unit)] * per
    elif amount is not None and unit == "frame" and isinstance(value.get("rate"), list) and len(value["rate"]) == 2:
        ticks = amount * Rate(*value["rate"]).each * per
    elif amount is not None and unit == "sample" and type(value.get("rate")) is int:
        ticks = amount * Rate(value["rate"], 1).each * per
    elif amount is not None and unit == "tick" and value.get("ticksPerSecond") in CLOCKS.values():
        ticks = amount / value["ticksPerSecond"] * per
    else:
        say("ask", "UNIT_UNKNOWN", f"In which unit is the time for {i}? Seconds, minutes, or frames, samples or ticks with their rate.", i)
        return None
    return i, ticks + (s.cues[i].at if "by" in w else 0)


#: Errors that people and programs make with clocks, by the ratio between the time that came out and the one meant.
RATIOS: Mapping[Fraction, str] = {
    Fraction(60): "60 times too late: seconds were read as minutes",
    Fraction(1, 60): "60 times too early: minutes were read as seconds",
    Fraction(3600): "3600 times too late", Fraction(1, 3600): "3600 times too early",
    Fraction(1000): "1000 times too late: milliseconds were read as seconds",
    Fraction(1, 1000): "1000 times too early: seconds were read as milliseconds",
    Fraction(14_700): "the other clock: 14,700 ticks of the first make one of the second",
    Fraction(1, 14_700): "the other clock: 14,700 ticks of the first make one of the second",
    Fraction(1001, 1000): "1001/1000: NTSC frames were counted as whole frames per second",
    Fraction(1000, 1001): "1000/1001: whole frames per second were counted as NTSC frames",
    Fraction(160, 147): "48 kHz and 44.1 kHz were mixed up", Fraction(147, 160): "48 kHz and 44.1 kHz were mixed up",
}  # fmt: skip


def _ratio(got: Fraction, wanted: Fraction, start: int) -> str | None:
    """Looks at the time itself and at the shift."""
    for a, b in ((got, wanted), (got - start, wanted - start)):
        if b and a / b in RATIOS:
            return RATIOS[a / b]
    return None


type Start = Span | None


def _starts(s: Scene, cues: Mapping[str, Cue], lost: Mapping[str, str]) -> dict[str, Start]:
    """When each cue starts, in ticks. A cue that waits for a visitor has limits, or None when nobody knows."""
    out: dict[str, Start] = {}
    here = replace(s, cues=cues)
    for i, c in cues.items():
        if c.zone is None:
            out[i] = (Fraction(c.at), Fraction(c.at))
            continue
        try:
            low, high = _moment(here, {"cue": i}, lost).span
            out[i] = low * (s.per_second or 1), high * (s.per_second or 1)
        except _Unknown as gap:
            out[i] = None
            if gap.code == "ZONE_CUE_MAY_NOT_FIRE":
                # When it does fire, then after its own earliest time and before the last visitor.
                visitor = next(a for a in s.anchors.values() if a.zone == c.zone)
                out[i] = Fraction(c.at), Fraction((visitor.at or 0) + visitor.jitter)
    return out


#: A cue that waits for a visitor and starts to listen after the visitor is in.
SILENT: Mapping[str, tuple[str, str]] = {"ZONE_CUE_WOULD_NOT_FIRE": ("conflict", "come in"), "ZONE_CUE_MAY_NOT_FIRE": ("ask", "can come in")}


def _silent(s: Scene, lost: Mapping[str, str]) -> dict[str, str]:
    out = {}
    for i, c in s.cues.items():
        if c.zone is not None:
            try:
                _moment(s, {"cue": i}, lost)
            except _Unknown as gap:
                if gap.code in SILENT:
                    out[i] = gap.code
    return out


def _first(a: Cue, b: Cue, starts: Mapping[str, Start]) -> bool | None:
    """Whether `a` fires before `b`. None when it depends on something that is not known."""
    x, y = starts[a.id], starts[b.id]
    if x is None or y is None:
        return None
    if x[0] == x[1] == y[0] == y[1]:
        return a.key[1:] < b.key[1:]
    return True if x[1] < y[0] else False if y[1] < x[0] else None


def _order(cues: Mapping[str, Cue], changed: Sequence[str], was: tuple[Mapping[str, Cue], Mapping[str, Start]], now: Mapping[str, Start]) -> Json:
    """Pairs that now fire the other way round, pairs whose order nobody can tell, and cues that share a tick with a changed one."""
    flipped: list[Json] = []
    ties: list[Json] = []
    unsure: list[Json] = []
    count = open_ = 0

    def flip(a: str, b: str) -> None:
        nonlocal count
        count += 1
        if len(flipped) < MAX_LISTED:
            flipped.append({"was": [a, b], "now": [b, a], "ticksBefore": [was[0][a].at, was[0][b].at], "ticksAfter": [cues[b].at, cues[a].at]})

    # Cues of a known time: each one that had come later and is now in front of one that had come before it.
    timed = [i for i, c in cues.items() if c.zone is None]
    place = {i: n for n, i in enumerate(sorted(timed, key=lambda i: cues[i].key))}
    seen: list[int] = []
    names = sorted(timed, key=lambda i: cues[i].key)
    for b in sorted(timed, key=lambda i: was[0][i].key):
        behind = bisect(seen, place[b])
        room = max(0, MAX_LISTED - len(flipped))
        for n in seen[behind : behind + room]:
            flip(names[n], b)
        count += max(0, len(seen) - behind - room)
        seen.insert(behind, place[b])
    new = set(changed)
    waiting = [i for i, c in cues.items() if c.zone is not None]
    for i in waiting:
        for j in cues if i in new else changed:
            if j == i or (j in new and i in new and cues[j].zone is not None and j < i):
                continue
            before, after = _first(was[0][i], was[0][j], was[1]), _first(cues[i], cues[j], now)
            if after is None:
                open_ += 1
                if len(unsure) < MAX_LISTED:
                    unsure.append(sorted((i, j)))
            elif before is not None and before != after:
                flip(*((i, j) if before else (j, i)))
    by_tick: dict[int, list[Cue]] = defaultdict(list)
    for i in timed:
        by_tick[cues[i].at].append(cues[i])
    for at in sorted({cues[i].at for i in changed if cues[i].zone is None}):
        group = sorted(by_tick[at], key=lambda c: c.key)
        if len(group) > 1 and len(ties) < MAX_LISTED:
            orders = {c.order for c in group}
            ties.append({"tick": at, "cues": [c.id for c in group][:MAX_LISTED], "decidedBy": "order" if len(orders) == len(group) else "id"})
    return {
        "changedPairs": flipped, "changedPairCount": count, "openPairs": unsure, "openPairCount": open_,
        "complete": count == len(flipped) and open_ == len(unsure), "sameTick": ties,
    }  # fmt: skip


def _clashes(
    cues: Mapping[str, Cue],
    only: set[str],
    starts: Mapping[str, Start],
    *,
    affected_tracks_only: bool = False,
) -> dict[tuple[str, str, str], str]:
    """Pairs with one of `only` that change one track at once: together, or the later while the earlier still fades."""
    by_track: dict[str, list[Cue]] = defaultdict(list)
    for c in cues.values():
        for t in c.tracks:
            by_track[t].append(c)
    out: dict[tuple[str, str, str], str] = {}
    tracks = {t for i in only if i in cues for t in cues[i].tracks} if affected_tracks_only else by_track.keys()
    for t, group in by_track.items():
        if t not in tracks:
            continue
        known = sorted((c for c in group if starts[c.id] is not None), key=lambda c: (starts[c.id], c.key[1:]))
        for n, a in enumerate(known):
            x = starts[a.id] or (Fraction(0), Fraction(0))
            # From here on nothing can start before `a` has ended, however late it is.
            end = x[1] + a.tracks[t]
            for b in known[n + 1 :]:
                y = starts[b.id] or (Fraction(0), Fraction(0))
                if y[0] > end:
                    break
                if not only & {a.id, b.id}:
                    continue
                need(len(out) < MAX_CLASHES, "TOO_MANY_OVERLAPS", f"over {MAX_CLASHES} pairs of cues share a track and a time")
                if _first(a, b, starts) is None:
                    out[t, a.id, b.id] = "TRACK_UNCERTAIN"
                elif x == y:
                    out[t, a.id, b.id] = "SAME_TICK_SAME_TRACK"
                elif end > y[0]:
                    out[t, a.id, b.id] = "FADE_CUT_SHORT" if x[0] + a.tracks[t] > y[1] else "TRACK_UNCERTAIN"
        for a in group:
            if starts[a.id] is None:
                for b in group:
                    if b.id != a.id and only & {a.id, b.id} and (starts[b.id] is not None or a.id < b.id):
                        need(len(out) < MAX_CLASHES, "TOO_MANY_OVERLAPS", f"over {MAX_CLASHES} pairs of cues share a track and a time")
                        out[t, a.id, b.id] = "TRACK_UNCERTAIN"
    return out


CLASHES: Mapping[str, tuple[str, str]] = {
    "SAME_TICK_SAME_TRACK": ("conflict", "start together on one track, so only the later in the list counts"),
    "FADE_CUT_SHORT": ("conflict", "overlap on one track: the first is cut short"),
    "TRACK_UNCERTAIN": ("ask", "change one track, and when one of them starts is not known well enough to say that they stay apart"),
}


def _place(s: Scene, tick: int) -> dict[str, Json]:
    code, on_frame = timecode(Fraction(tick, s.per_second or 1), s.frames)
    return {"tick": tick, "seconds": text(Fraction(tick, s.per_second or 1)), "timecode": code, "onFrame": on_frame}


def _handoff(s: Scene, cues: Mapping[str, int], ops: Sequence[Mapping[str, Any]], rules: Sequence[str], capability: Json) -> dict[str, Json]:
    steps: list[str] = [f"Open scene {s.id} at revision {s.revision}. Stop if it has moved on, and ask for a new check."]
    for i, to in cues.items():
        c, a, b = s.cues[i], _place(s, s.cues[i].at), _place(s, to)
        what = "earliest time" if c.kind == "zone-entry" else "time"
        steps.append(
            f"In the rehearsal panel, set the {what} of cue {i} from {a['timecode']} (tick {a['tick']}) to {b['timecode']} (tick {b['tick']})."
        )
        if not b["onFrame"]:
            steps.append(f"Tick {to} is not the start of a frame, so typing the timecode of {i} gives another time. Set the tick itself.")
    if ops:
        steps.append("Then make the change of the room below. It belongs to the same request: do both or neither.")
    if rules:
        steps.append(f"Check these rules on the saved revision: {', '.join(rules[:20])}{' and others' if len(rules) > 20 else ''}.")
    steps.append("Save, and ask for a new check of the new revision. This report is about the old one.")
    return {
        "reason": "CUE_SHIFT_HAS_NO_OPERATION", "steps": list(steps),
        "cues": [{"cue": i, "kind": s.cues[i].kind, "from": _place(s, s.cues[i].at), "to": _place(s, t)} for i, t in cues.items()],
        "withheldOperations": [dict(o) for o in ops], "productCapability": capability,
    }  # fmt: skip


type RuleResult = tuple[dict[str, Json], dict[str, Json]]
type RuleEvaluator = Callable[[Scene, Scene, Mapping[str, str]], Iterable[RuleResult]]


def check(raw_scene: Any, request: Any, proposal: Any | None, capability: Json = None) -> dict[str, Json]:
    """The full report. Without a proposal it judges what the request itself asks for."""
    return _check(raw_scene, request, proposal, capability)


def _check(
    raw_scene: Any,
    request: Any,
    proposal: Any | None,
    capability: Json,
    *,
    judge_rules: RuleEvaluator | None = None,
    scene_digest: Callable[[Any], str] = digest_of,
) -> dict[str, Json]:
    """Share the exact report builder with an opt-in offline evaluator."""
    report = _Report()
    say, body = report.say, report.body
    try:
        s = read_scene(raw_scene, scene_digest=scene_digest)
        body["scene"] = {"projectId": s.project, "sceneId": s.id, "revision": s.revision, "sha256": s.sha256, "ticksPerSecond": s.per_second}
        _judge_all(s, request, proposal, capability, report, judge_rules=judge_rules)
    except Refusal as refusal:
        say("refused", refusal.code, refusal.message)
    except (KeyError, TypeError, AttributeError, ValueError, IndexError):
        say("refused", "INPUT_REFUSED", "The scene, the request or the proposal can't be read.")
    verdict = next((v for v in VERDICTS if v in report.levels), "nothing")
    if verdict != "manual":
        # Steps for a change that is wrong or not decided would be followed by somebody.
        body["handoff"] = None
    whole: dict[str, Json] = {
        "schema": REPORT, "verdict": verdict,
        # The only way on to the product's edit path. A permission is not among the things that this check can give.
        "automaticEditMayContinue": verdict == "spatial",
        "withheld": [dict(o) for o in report.ops] if verdict not in ("spatial", "nothing") else [],
        "findings": [f.to_json() for f in report.findings], **body,
        "limits": ["computed from the times in the score", "no device, latency or sound in a room was measured", "no professional has judged it"],
    }  # fmt: skip
    return {**whole, "sha256": digest_of(whole)}


def _judge_all(
    s: Scene,
    q: Any,
    proposal: Any | None,
    capability: Json,
    report: _Report,
    *,
    judge_rules: RuleEvaluator | None,
) -> None:
    say, body = report.say, report.body
    need(
        isinstance(q, dict) and set(q) == {"schema", "base", "cues"} and q["schema"] == REQUEST and isinstance(q["cues"], list),
        "REQUEST_REFUSED",
        "not a request",
    )
    need(len(q["cues"]) <= MAX_CUES, "REQUEST_REFUSED", "too many wishes")
    ops: list[Mapping[str, Any]] = []
    if proposal is not None:
        need(proposal["schema"] in PROPOSALS, "PROPOSAL_REFUSED", "a proposal of a format that is not known here")
        need(proposal["status"] in ("proposed", "abstained", "refused"), "PROPOSAL_REFUSED", "a proposal has a status")
        proposal = _held(proposal)
        edit = proposal["edit"]
        actions = [] if edit is None else edit["body"]["actions"]
        need(all(a["kind"] == "operation" for a in actions), "OPERATION_REFUSED", "an action that is no operation")
        ops = report.ops = [dict(a["op"]) for a in actions]
    here = (s.project, s.id, s.revision, s.sha256)
    b = q["base"]
    bases = [("request", (b["projectId"], b["sceneId"], b["revision"], b["sha256"]))]
    if proposal is not None:
        p = proposal["scene"]
        bases.append(("proposal", (p["projectId"], p["sceneId"], p["revision"], p["documentSha256"])))
    for name, base in bases:
        if base[:2] != here[:2]:
            say("refused", "FOREIGN_SCENE", f"The {name} is about another scene.")
        elif base != here:
            say("refused", "STALE_REVISION", f"The {name} is about revision {base[2]} and the scene is at {here[2]}, or its content is not the same.")
    if proposal is not None and proposal["status"] != "proposed":
        need(proposal["edit"] is None and not proposal["cues"], "PROPOSAL_REFUSED", "no proposal, and yet it changes something")
        say("ask", "PLANNER_GAVE_NONE", f"The planner made no proposal: {str(proposal['reason'])[:200]}. What should give way?")
        proposal = None
    if s.per_second is None:
        say("ask", "CLOCK_UNKNOWN", f"Which clock does the score use? {str(s.clock_problem).capitalize()}.")
        return
    wishes: dict[str, Fraction] = {}
    for raw in q["cues"]:
        found = _wish(s, raw, say)
        if found is not None:
            need(found[0] not in wishes, "REQUEST_REFUSED", "two wishes for one cue")
            wishes[found[0]] = found[1]
            if found[1].denominator != 1:
                low = found[1].numerator // found[1].denominator
                say("ask", "NOT_ON_THE_CLOCK", f"The time for {found[0]} lies between two ticks. Which one is meant?", found[0],
                    exactTick=text(found[1]), nearest=[low, low + 1], off=[text(low - found[1]), text(low + 1 - found[1])])  # fmt: skip
    given = _given(s, wishes, proposal, say)
    changed = {i: t for i, t in given.items() if t != s.cues[i].at}
    for i, t in changed.items():
        if not 0 <= t < s.duration:
            say("refused", "OUTSIDE_THE_SCORE", f"{i} would start outside the score.", i, tick=t, durationTicks=s.duration)
    if any(not 0 <= t < s.duration for t in changed.values()):
        return
    after, moved = _apply(s, ops)
    lost = _lost(s, after, moved)
    after = replace(after, cues={i: replace(c, at=changed.get(i, c.at)) for i, c in s.cues.items()})
    affected = _rules(s, after, lost, {*changed, *moved}, report, judge_rules=judge_rules)
    before, silent = _silent(s, {}), _silent(after, lost)
    for i, code in silent.items():
        if before.get(i) != code or i in changed:
            level, words = SILENT[code]
            say(level, code, f"Visitors {words} before {i} is allowed to fire. It fires when somebody comes in, and not later.", i)
    then, now = _starts(s, s.cues, {}), _starts(after, after.cues, lost)
    body["order"] = _order(after.cues, list(changed), (s.cues, then), now)
    old = _clashes(s.cues, set(changed), then, affected_tracks_only=judge_rules is not None)
    speaking = {i: c for i, c in after.cues.items() if silent.get(i) != "ZONE_CUE_WOULD_NOT_FIRE"}
    new = {k: v for k, v in _clashes(speaking, set(changed), now, affected_tracks_only=judge_rules is not None).items() if old.get(k) != v}
    for (track, first, second), code in list(new.items())[:MAX_LISTED]:
        level, words = CLASHES[code]
        say(level, code, f"{first} and {second} {words}.", first, second, track=track, ticks=[after.cues[first].at, after.cues[second].at])
    if s.loop:
        for i, t in changed.items():
            if (s.loop[0] <= t < s.loop[1]) != (s.loop[0] <= s.cues[i].at < s.loop[1]):
                say("conflict", "LOOP_CHANGED", f"{i} would fire another number of times: it crosses an end of the loop.", i, loop=list(s.loop))
    body["cues"] = [
        {"cue": i, "from": _place(s, s.cues[i].at), "to": _place(s, t),
         "wantedTick": text(wishes[i]) if i in wishes else None, "residualTicks": text(t - wishes[i]) if i in wishes else None}
        for i, t in given.items()
    ]  # fmt: skip
    if changed:
        say(
            "manual",
            "CUE_SHIFT_HAS_NO_OPERATION",
            "The product has no scene operation for one cue. A person sets it in the rehearsal panel.",
            *changed,
        )
        if ops:
            say(
                "manual",
                "EDIT_WITHHELD",
                "The change of the room belongs to the same request and waits for the cue.",
                *sorted({str(o["id"]) for o in ops}),
            )
        body["handoff"] = _handoff(s, changed, ops, affected, capability)
    elif ops and not any(f in ("refused", "ask", "conflict") for f in report.levels):
        say("spatial", "NO_CUE_CONCERNED", "Nobody asked for a cue, and every rule about time still holds.")


def _held(proposal: Any) -> Any:
    """The plan inside, when the planner gives a whole one to a person because it moves a cue. It is judged like any other."""
    if (proposal["status"], proposal["reason"]) != ("abstained", CUE_HANDOFF):
        return proposal
    need(proposal["edit"] is None, "PROPOSAL_REFUSED", "a plan for a person, and yet an edit beside it")
    h = proposal["handoff"]
    planned = {c["cueId"]: (c["fromTick"], c["plannedTick"]) for c in h["cues"] if c["plannedTick"] is not None}
    need(planned == {c["cueId"]: (c["fromTick"], c["toTick"]) for c in proposal["cues"]}, "PROPOSAL_REFUSED", "the plan gives two times for a cue")
    need(any(a != b for a, b in planned.values()), "PROPOSAL_REFUSED", "a plan for a person because of a cue, and no cue moves")
    return {**proposal, "status": "proposed", "edit": h["heldEdit"]}


def _given(s: Scene, wishes: Mapping[str, Fraction], proposal: Any | None, say: Callable[..., None]) -> dict[str, int]:
    """The cue times to judge: those of the proposal, or the wished ones when there is none."""
    if proposal is None:
        return {i: int(t) for i, t in wishes.items() if t.denominator == 1}
    given: dict[str, int] = {}
    for c in proposal["cues"]:
        i = str(c["cueId"])
        need(i not in given, "PROPOSAL_REFUSED", "the proposal names a cue twice")
        if i not in s.cues:
            say("refused", "CUE_NOT_IN_REVISION", "The proposal changes a cue that is not in this revision.", i)
            continue
        need(type(c["fromTick"]) is int and type(c["toTick"]) is int, "PROPOSAL_REFUSED", "a cue time is a whole number of ticks")
        if c["fromTick"] != s.cues[i].at:
            say("refused", "STALE_CUE_TIME", f"The proposal thinks that {i} starts somewhere else.", i, proposal=c["fromTick"], score=s.cues[i].at)
        given[i] = c["toTick"]
    for i, wanted in wishes.items():
        if i not in given:
            if wanted != s.cues[i].at:
                say(
                    "refused",
                    "CUE_WISH_DROPPED",
                    f"The request asks for a time of {i}, and the proposal leaves it out without a word.",
                    i,
                    wantedTick=text(wanted),
                )
        elif wanted.denominator == 1 and given[i] != wanted:
            say("refused", "CUE_TIME_WRONG", f"The proposal puts {i} at another time than the request.", i,
                wantedTick=text(wanted), proposedTick=given[i], residualTicks=text(given[i] - wanted), 
                looksLike=_ratio(Fraction(given[i]), wanted, s.cues[i].at))  # fmt: skip
    for i, tick in given.items():
        if i not in wishes and tick != s.cues[i].at:
            say("refused", "CUE_NOT_ASKED", f"The proposal changes {i}, and nobody asked for it.", i)
    return given


def _rules(
    s: Scene,
    after: Scene,
    lost: Mapping[str, str],
    changed: set[str],
    report: _Report,
    *,
    judge_rules: RuleEvaluator | None,
) -> list[str]:
    """Judges every rule before and after. Returns those that the change touches. A rule that was broken or open before,
    and that the change has nothing to do with, is counted apart: it is no reason against this change."""
    say, body = report.say, report.body
    rows: list[Json] = []
    touched, standing, cut = [], [], 0
    judged = ((_judge(s, r, {}), _judge(after, r, lost)) for r in s.rules) if judge_rules is None else judge_rules(s, after, lost)
    for r, (was, now) in zip(s.rules, judged, strict=True):
        if was == now and (now["state"] == "holds" or not changed & {e.get(k) for e in (r.first, r.then) for k in ("cue", "from")}):
            if now["state"] != "holds":
                standing.append(r.id)
            continue
        touched.append(r.id)
        if len(rows) < MAX_LISTED:
            rows.append({"rule": r.id, "from": dict(r.first), "to": dict(r.then), "min": r.least, "max": r.most, "before": was, "after": now})
        else:
            cut += 1
        ids = tuple(str(e[k]) for e in (r.first, r.then) for k in ("cue", "anchor", "from") if k in e)
        if now["state"] == "broken":
            say("conflict", "RULE_BROKEN" if was["state"] != "broken" else "RULE_ALREADY_BROKEN", f"{r.id} is off by {now['outsideTicks']} ticks.",
                *ids,
                rule=r.id, ticks=now["ticks"], limits=[r.least, r.most], outsideTicks=now["outsideTicks"])  # fmt: skip
        elif now["state"] == "uncertain":
            say("ask", "RULE_UNCERTAIN", f"{r.id} holds or not within what is known. It could be off by {now['outsideTicks']} ticks.", *ids,
                rule=r.id, ticks=now["ticks"], limits=[r.least, r.most])  # fmt: skip
        elif now["state"] == "unknown" and now["because"] not in SILENT:
            say("ask", str(now["because"]), f"{r.id} can't be judged: the time of {now['about']} is not known in this room.", *ids, rule=r.id)
    body["rules"] = rows
    body["ruleCount"] = {"all": len(s.rules), "touched": len(touched), "notListed": cut, "openBefore": standing[:MAX_LISTED]}
    return touched


def revised(raw_scene: Any, report: Mapping[str, Any]) -> dict[str, Any]:
    """The next revision after a person followed the steps. Only for tests: the product owns the real one."""
    need(report["verdict"] == "manual", "NOT_MANUAL", "only a report with steps can be followed")
    to = {c["cue"]: c["to"]["tick"] for c in report["handoff"]["cues"]}
    places = {o["id"]: [o["position"][k] for k in "xyz"] for o in report["handoff"]["withheldOperations"] if o["type"] == "move"}
    score = raw_scene["score"]
    cues = [
        c if c["id"] not in to else {**c, "trigger": {**c["trigger"], ("after" if c["trigger"]["type"] == "zone-entry" else "at"): to[c["id"]]}}
        for c in score["cues"]
    ]
    objects = [{**o, "position": places.get(o["id"], o["position"])} for o in raw_scene["objects"]]
    return {**raw_scene, "revision": raw_scene["revision"] + 1, "score": {**score, "cues": cues}, "objects": objects}


def fired(cues: Mapping[str, Cue], commands: Sequence[tuple[int, str, int]], until: int) -> list[tuple[int, str]]:
    """Which timed cues fire, as (wall tick, cue). Commands are (wall tick, play | pause | seek, target). It knows nothing
    of a cue that holds the show until somebody says go, so the show may not pass one."""
    wall = show = 0
    playing, out, listed = False, [], sorted((c for c in cues.values() if c.kind == "time"), key=lambda c: c.key)
    for at, what, to in [*commands, (until, "end", 0)]:
        need(at >= wall, "OUT_OF_ORDER", "commands follow each other")
        if playing:
            out += [(wall + c.at - show, c.id) for c in listed if show <= c.at < show + at - wall]
            need(not any(c.kind == "manual" and show <= c.at < show + at - wall for c in cues.values()), "HELD", "the show would hold here")
            show += at - wall
        wall = at
        playing, show = {"play": True, "pause": False}.get(what, playing), to if what == "seek" else show
    return out


__all__ = ["REPORT", "REQUEST", "SCENE", "Span", "check", "fired", "read_scene", "revised"]
