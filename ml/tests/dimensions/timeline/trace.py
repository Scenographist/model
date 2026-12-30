"""A second way to the same answer: one tick after the other, with nothing kept but the list of what fired.

It is slow and simple on purpose, and takes no code from `show.py`.
"""

from collections.abc import Sequence
from fractions import Fraction
from typing import Any


class Trace:
    def __init__(self, doc: dict[str, Any]) -> None:
        self.score, self.follows, self.most = doc["score"], doc.get("follows", []), doc.get("most", {})
        self.tick = self.passed = self.way = self.wall = 0
        self.held, self.anchor = "", "start"
        self.log: list[tuple[int, str, str]] = []
        self.sent: list[str] = []
        self.stopped: list[tuple[int, str]] = []
        self.inside: set[str] = set()
        self.waiting: set[str] | None = None

    def _fired(self, id: str) -> int:
        return sum(c == id for _, c, _ in self.log)

    def _off(self, id: str) -> bool:
        return any(c == id for _, c in self.stopped)

    def _put(self, id: str, occurrence: str, tick: int, *, sent: bool = True) -> None:
        self.log.append((tick, id, occurrence))
        if sent:
            self.sent.append(occurrence)

    def _due(self, kinds: Sequence[str]) -> list[tuple[int, int, str, str, str]]:
        """Everything that has its time and hasn't fired: tick, order, id, kind and what it comes after."""
        out = [
            (c["trigger"]["at"], c["order"], c["id"], c["trigger"]["type"], "")
            for c in self.score["cues"]
            if c["trigger"]["type"] in kinds and not self._fired(c["id"])
        ]
        done = {(o.rsplit(">", 1)[0], c) for _, c, o in self.log if ">" in o}
        for t, id, occurrence in self.log:
            for f in self.follows:
                if f["after"]["cueId"] == id and (occurrence, f["id"]) not in done:
                    out.append((t + f["after"]["delay"], f["order"], f["id"], "after", occurrence))
        return sorted(d for d in out if not self._off(d[2]))

    def _name(self, d: tuple[int, int, str, str, str]) -> str:
        return (f"{d[4]}>" if d[4] else "") + f"{d[2]}/{self.passed}/{self.anchor}"

    def _drop(self, to: int) -> None:
        self.log = [x for x in self.log if x[0] < to]
        self.stopped = [x for x in self.stopped if x[0] < to]

    def step(self) -> None:
        self.wall += 1
        if self.way < 0:
            to = max(0, self.tick - 1)
            self._drop(to)
            self.tick = to
            self.way = -1 if to else 0
            return
        if not self.way or self.held:
            return
        if self.tick >= self.score["durationTicks"]:
            self.way = 0
            return
        while now := [d for d in self._due(("time", "manual")) if d[0] == self.tick]:
            if now[0][3] == "manual":
                self.held = now[0][2]
                return
            self._put(now[0][2], self._name(now[0]), self.tick)
        self.tick += 1
        loop = self.score["loop"]
        if loop and self.tick == loop["end"]:
            self.passed += 1
            self._drop(loop["start"])
            self.tick = loop["start"]
        elif self.tick == self.score["durationTicks"]:
            self.way = 0

    def _enter(self, zones: set[str], event: str) -> None:
        come, self.inside = zones - self.inside, zones
        for c in sorted(self.score["cues"], key=lambda c: (c["order"], c["id"])):
            t = c["trigger"]
            if t["type"] == "zone-entry" and t["zoneId"] in come and self.tick >= t.get("after", 0) and not self._off(c["id"]):
                most = 1 if t.get("rearm", "once") == "once" else self.most.get(c["id"], 10**9)
                if self._fired(c["id"]) < most:
                    self._put(c["id"], f"{c['id']}/{event}", self.tick)

    def do(self, e: dict[str, Any]) -> None:
        kind = e["kind"]
        if kind == "play":
            self.way = 1
            if self.waiting is not None:
                self._enter(self.waiting, e["id"])
                self.waiting = None
        elif kind == "pause":
            self.way = 0
        elif kind == "reverse":
            self.way, self.held, self.anchor = -1, "", e["id"]
        elif kind == "seek":
            self._drop(e["to"])
            self.tick, self.held, self.anchor = e["to"], "", e["id"]
            while ahead := [d for d in self._due(("time",)) if d[0] < e["to"]]:
                self._put(ahead[0][2], self._name(ahead[0]), ahead[0][0], sent=False)
        elif kind == "go" and self.way >= 0:
            late = [d[2] for d in self._due(("manual",)) if d[3] == "manual" and d[0] <= self.tick]
            id, self.held = self.held or (late[0] if late else ""), ""
            if id:
                self._put(id, f"{id}/{e['id']}", self.tick)
        elif (kind == "presence" and self.way >= 0) or (kind == "visitor" and self.way > 0):
            self._enter(set(e["zones"]), e["id"])
        elif kind in {"presence", "visitor"}:
            self.waiting = set(e["zones"])
        elif kind == "cancel":
            self.stopped.append((self.tick, e["cue"]))
            self.held = "" if self.held == e["cue"] else self.held

    def value(self, track: str, log: Sequence[tuple[int, str, str]] | None = None, tick: int | None = None) -> Fraction:
        log, tick = self.log if log is None else log, self.tick if tick is None else tick
        for i in range(len(log) - 1, -1, -1):
            cue = next(c for c in (*self.score["cues"], *self.follows) if c["id"] == log[i][1])
            for change in cue["changes"]:
                if change["trackId"] != track:
                    continue
                before = self.value(track, log[:i], log[i][0])
                points = [(p["at"], Fraction(str(p["value"]))) for p in change["points"]]
                if points[0][0]:
                    points.insert(0, (0, before))
                off = tick - log[i][0]
                last = max(k for k, p in enumerate(points) if p[0] <= off)
                if change["curve"] == "step" or last == len(points) - 1:
                    return points[last][1]
                (t0, a), (t1, b) = points[last : last + 2]
                return a + (b - a) * Fraction(off - t0, t1 - t0)
        return next(Fraction(str(t["base"])) for t in self.score["tracks"] if t["id"] == track)

    def state(self) -> dict[str, object]:
        return {
            "wall": self.wall, "tick": self.tick, "pass": self.passed, "direction": self.way, "held": self.held,
            "values": {t["id"]: self.value(t["id"]) for t in self.score["tracks"]},
            "shapes": [o for _, _, o in self.log], "sent": self.sent, "inside": self.inside,
        }  # fmt: skip


def run(doc: dict[str, Any], events: Sequence[dict[str, Any]], until: int) -> Trace:
    t = Trace(doc)
    for e in sorted(events, key=lambda e: (e["at"], e.get("seq", 0), e["id"])):
        while t.wall < e["at"]:
            t.step()
        t.do(e)
    while t.wall < until:
        t.step()
    return t
