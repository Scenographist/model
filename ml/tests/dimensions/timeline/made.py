"""Random small shows, from a seed."""

import random
from typing import Any

ZONES = ("hall", "nook")


def _changes(r: random.Random) -> list[dict[str, Any]]:
    out = []
    for track in ("light", "sound"):
        if r.random() < 0.7:
            at = sorted(r.sample(range(8), r.randint(1, 3)))
            points = [{"at": t, "value": r.choice([0, 1, 0.25, 0.1, 0.7])} for t in at]
            out.append({"trackId": track, "curve": r.choice(["linear", "step"]), "points": points})
    return out


def show(r: random.Random, *, product: bool) -> dict[str, Any]:
    duration = r.randint(10, 40)
    cues: list[dict[str, Any]] = []
    for i in range(r.randint(1, 7)):
        kind = r.choice(["time", "time", "time", "manual", "zone-entry", "zone-entry"])
        trigger: dict[str, Any] = {"type": kind}
        if kind == "zone-entry":
            trigger |= {"zoneId": r.choice(ZONES), "after": r.choice([0, 0, r.randrange(duration)]), "rearm": r.choice(["once", "every-entry"])}
        else:
            trigger["at"] = r.randrange(duration + 2)
        cues.append({"id": f"c{i}", "order": r.randrange(3), "trigger": trigger, "changes": _changes(r)})
    start = r.randrange(duration)
    score = {
        "version": 1, "frameRate": {"num": 25, "den": 1}, "durationTicks": duration,
        "loop": {"start": start, "end": r.randint(start + 1, duration)} if r.random() < 0.3 else None,
        "tracks": [
            {"id": "light", "target": {"kind": "light", "id": "lamp"}, "param": "intensity", "base": 0.5},
            {"id": "sound", "target": {"kind": "zone", "id": "hall"}, "param": "gain", "base": 0},
        ],
        "cues": cues,
    }  # fmt: skip
    doc: dict[str, Any] = {"schema": "scenographist.timeline/v1", "score": score}
    if not product:
        ids = [c["id"] for c in cues]
        doc["follows"] = []
        for i in range(r.randrange(4)):
            after = {"cueId": r.choice(ids), "delay": r.randrange(9)}
            doc["follows"].append({"id": f"f{i}", "order": r.randrange(3), "after": after, "changes": _changes(r)})
            ids.append(f"f{i}")
        doc["most"] = {c["id"]: 2 for c in cues if c["trigger"].get("rearm") == "every-entry" and r.random() < 0.5}
    return doc


def events(r: random.Random, doc: dict[str, Any], *, product: bool) -> list[dict[str, Any]]:
    duration, ids = doc["score"]["durationTicks"], [c["id"] for c in (*doc["score"]["cues"], *doc.get("follows", []))]
    out: list[dict[str, Any]] = [{"id": "e", "at": 0, "kind": "play"}] if r.random() < 0.9 else []
    kinds = ["play", "play", "pause", "seek", "go", "go", "presence", "presence"] + ([] if product else ["reverse", "visitor", "visitor", "cancel"])
    for i in range(r.randint(0, 9)):
        e: dict[str, Any] = {"id": f"e{i}", "at": r.randrange(60), "seq": r.randrange(2), "kind": r.choice(kinds)}
        if e["kind"] == "seek":
            e["to"] = r.randint(0, duration)
        elif e["kind"] in {"presence", "visitor"}:
            e["zones"] = [z for z in ZONES if r.random() < 0.5]
        elif e["kind"] == "cancel":
            e["cue"] = r.choice(ids)
        out.append(e)
    return out
