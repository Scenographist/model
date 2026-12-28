"""Reads the public cases of cue proposals, on both clocks, and compares each report with its answer (#342).

A time in a case is an expression, `{"s": "22", "ticks": 1}` for 22 seconds and one tick, so that one case holds on both
clocks. The answers were worked out by hand and are in the case.
"""

import argparse
import json
import sys
import time
import tracemalloc
from collections.abc import Mapping, Sequence
from pathlib import Path
from typing import Any

from ..canonical import Json, digest_of, parse_json
from ..errors import Refusal, need
from .cue_proposals import PROPOSALS, REQUEST, check, fired, read_scene, revised
from .cue_time import CLOCKS, exact

FOLDER = Path(__file__).resolve().parents[4] / "contracts" / "evaluation" / "cue-proposals"


def _tick(value: Any, per: int) -> Any:
    """Every `{"s": ..., "ticks": ...}` as ticks of one clock. Refused where the clock has no such tick."""
    if isinstance(value, dict):
        if value and set(value) <= {"s", "ticks"}:
            at = exact(value.get("s", 0)) * per + value.get("ticks", 0)
            need(at.denominator == 1, "TIME_REFUSED", "a case names a time between two ticks")
            return int(at)
        return {k: _tick(v, per) for k, v in value.items()}
    return [_tick(v, per) for v in value] if isinstance(value, list) else value


def scene_at(raw: Mapping[str, Any], version: int) -> dict[str, Any]:
    """The scene of the cases with the first or the second clock of the product."""
    out: dict[str, Any] = _tick(raw, CLOCKS[version])
    clock = {"ticksPerSecond": CLOCKS[version], "origin": "show-start"}
    return {**out, "clock": clock, "score": {"version": version, **({"ticksPerSecond": CLOCKS[2]} if version == 2 else {}), **out["score"]}}


def _patched(raw: dict[str, Any], patches: Sequence[Mapping[str, Any]]) -> dict[str, Any]:
    """`{"path": ["score", "cues", 2, "order"], "value": 1}`. Without a value the field goes away."""
    out: dict[str, Any] = json.loads(json.dumps(raw))
    for p in patches:
        *way, last = p["path"]
        place: Any = out
        for k in way:
            place = place[k]
        if "value" in p:
            if isinstance(place, list) and last == len(place):
                place.append(p["value"])
            else:
                place[last] = p["value"]
        else:
            del place[last]
    return out


def build(case: Mapping[str, Any], base: Mapping[str, Any], version: int) -> tuple[dict[str, Any], dict[str, Any], dict[str, Any] | None]:
    """Scene, request and proposal of a case. Both name the scene as it is, unless the case says otherwise."""
    per = CLOCKS[version]
    scene = _patched(scene_at(base, version), _tick(case.get("scene", []), per))
    here = {"projectId": scene["project"], "sceneId": scene["scene"], "revision": scene["revision"], "sha256": digest_of(scene)}
    request = {"schema": REQUEST, "base": {**here, **case.get("requestBase", {})}, "cues": _tick(case["wishes"], per)}
    if "proposal" not in case:
        return scene, request, None
    p = _tick(case["proposal"], per)
    now = {c["id"]: c["trigger"].get("at", c["trigger"].get("after")) for c in scene["score"]["cues"]}
    ops = p.get("ops", [])
    proposal = {
        "schema": p.get("schema", PROPOSALS[1]), "status": p.get("status", "proposed"), "reason": p.get("reason"),
        "scene": {**{k: here[k] for k in ("projectId", "sceneId", "revision")}, "documentSha256": here["sha256"], **p.get("base", {})},
        "edit": {"body": {"actions": [{"kind": "operation", "op": o} for o in ops]}} if ops else None,
        "cues": [{"cueId": c["cue"], "fromTick": c.get("from", now.get(c["cue"], 0)), "toTick": c["to"]} for c in p.get("cues", [])],
    }  # fmt: skip
    return scene, request, proposal


def compare(case: Mapping[str, Any], report: Mapping[str, Any], version: int) -> list[str]:
    """What the report says otherwise than the answer. Every finding has to be there, and no other."""
    want, wrong = _tick(case["expect"], CLOCKS[version]), []
    if report["verdict"] != want["verdict"]:
        wrong.append(f"verdict {report['verdict']} and not {want['verdict']}")
    codes = sorted({f["code"] for f in report["findings"]})
    if codes != sorted(want["codes"]):
        wrong.append(f"findings {codes} and not {sorted(want['codes'])}")
    for cue, ticks in want.get("residuals", {}).items():
        got = [c["residualTicks"] for c in report["cues"] if c["cue"] == cue]
        if got != [str(ticks)]:
            wrong.append(f"residual of {cue} {got} and not {ticks}")
    for rule, answer in want.get("rules", {}).items():
        now = [r["after"] for r in report["rules"] if r["rule"] == rule]
        if not now or any(now[0][k] != v for k, v in answer.items()):
            wrong.append(f"rule {rule} {now} and not {answer}")
    if "flipped" in want and [p["now"] for p in report["order"]["changedPairs"]] != want["flipped"]:
        wrong.append(f"order {report['order']['changedPairs']}")
    if "ties" in want and [[t["cues"], t["decidedBy"]] for t in report["order"]["sameTick"]] != want["ties"]:
        wrong.append(f"ties {report['order']['sameTick']}")
    for name, value in want.get("details", {}).items():
        if not any(value == v for f in report["findings"] for k, v in f.get("detail", {}).items() if k == name):
            wrong.append(f"no finding has {name} {value}")
    if report["automaticEditMayContinue"] != (want["verdict"] == "spatial"):
        wrong.append("an edit may continue that may not, or the other way round")
    return wrong


def load() -> tuple[dict[str, Any], list[dict[str, Any]], Json]:
    base, cases, capability = (parse_json((FOLDER / n).read_bytes()) for n in ("scene.v1.json", "cases.v1.json", "capability.v1.json"))
    return base, cases["cases"], capability


def run_all() -> tuple[list[dict[str, Any]], int]:
    base, cases, capability = load()
    rows, wrong = [], 0
    for case in cases:
        for version in case.get("clocks", [1, 2]):
            built = build(case, base, version)
            report = check(*built, capability)
            problems = compare(case, report, version)
            if check(*built, capability) != report:
                problems.append("a second run gave another report")
            wrong += bool(problems)
            row = {"case": case["id"], "clock": CLOCKS[version], "verdict": report["verdict"], "sha256": report["sha256"]}
            rows.append({**row, "problems": problems})
    return rows, wrong


#: Seconds on the wall: play, a pause, a jump ahead, a jump back, and a jump to where most changes are.
COMMANDS = [(0, "play", 0), (10, "pause", 0), (12, "play", 0), (25, "seek", 21), (27, "seek", 5), (45, "seek", 29)]
UNTIL = 50


def vectors() -> dict[str, Any]:
    """What the product and the Rust crate have to say as well: order, timecodes and what fires, for every report with steps."""
    base, cases, _ = load()
    rows: list[dict[str, Any]] = []
    for version, per in CLOCKS.items():
        commands = [(at * per, what, to * per) for at, what, to in COMMANDS]
        for case in cases:
            if version not in case.get("clocks", [1, 2]) or case["expect"]["verdict"] != "manual":
                continue
            scene, request, proposal = build(case, base, version)
            report: Any = check(scene, request, proposal)
            after = read_scene(revised(scene, report)).cues
            row = {
                "case": case["id"], "version": version, "retime": [[c["cue"], c["to"]["tick"]] for c in report["handoff"]["cues"]],
                "order": [c.id for c in sorted(after.values(), key=lambda c: c.key)],
                "timecodes": [[c["to"]["tick"], c["to"]["timecode"], c["to"]["onFrame"]] for c in report["handoff"]["cues"]],
            }  # fmt: skip
            try:
                row["fired"] = [list(f) for f in fired(after, commands, UNTIL * per)]
            except Refusal:
                row["fired"] = None
            rows.append(row)
    return {
        "schema": "sceno.model.cue-vectors/v1", "commands": [list(c) for c in COMMANDS], "until": UNTIL,
        "scores": {str(v): scene_at(base, v)["score"] for v in CLOCKS}, "rows": rows,
    }  # fmt: skip


def vector_text() -> str:
    v = vectors()
    head = {k: v[k] for k in ("schema", "commands", "until", "scores")}
    lines = [f" {json.dumps(k)}: {json.dumps(x)}" for k, x in head.items()]
    return "{\n" + ",\n".join(lines) + ',\n "rows": [\n' + ",\n".join(f"  {json.dumps(r)}" for r in v["rows"]) + "\n ]\n}\n"


def dense(cues: int, version: int = 1, every: int = 10) -> tuple[dict[str, Any], dict[str, Any]]:
    """A score that is easy to state at any size: a cue every tenth of a second on eight tracks, each tied to the one before."""
    per = CLOCKS[version]
    step = per // 10
    listed = [
        {"id": f"c{i:04}", "order": 0, "trigger": {"type": "time", "at": i * step},
         "changes": [{"trackId": f"t{i % 8}", "curve": "linear", "points": [{"at": step // 2, "value": 1}]}]}
        for i in range(cues)
    ]  # fmt: skip
    tracks = [{"id": f"t{i}", "target": {"kind": "light", "id": f"l{i}"}, "param": "intensity", "base": 0} for i in range(8)]
    rules = [
        {"id": f"r{i:04}", "from": {"cue": f"c{i - 1:04}", "edge": "start"}, "to": {"cue": f"c{i:04}", "edge": "start"}, "min": 0, "max": step}
        for i in range(1, cues)
    ]
    scene: dict[str, Any] = {
        "schema": "sceno.model.cue-scene/v1", "project": "p", "scene": "dense", "revision": 1,
        "clock": {"ticksPerSecond": per, "origin": "show-start"},
        "score": {"version": version, **({"ticksPerSecond": per} if version == 2 else {}), "frameRate": {"num": 25, "den": 1},
                  "durationTicks": cues * step + per, "loop": None, "tracks": tracks, "cues": listed},
        "objects": [], "points": {}, "anchors": [], "rules": rules,
    }  # fmt: skip
    # Some cues go one tick later. Where the one before stays, that breaks a rule.
    here = {"projectId": "p", "sceneId": "dense", "revision": 1, "sha256": digest_of(scene)}
    wishes = [{"cue": f"c{i:04}", "by": {"value": 1, "unit": "tick", "ticksPerSecond": per}} for i in range(1, cues, every)]
    return scene, {"schema": REQUEST, "base": here, "cues": wishes}


def bench() -> list[dict[str, Any]]:
    out = []
    for cues, every in ((10, 10), (100, 10), (2000, 10), (2000, 1)):
        scene, request = dense(cues, every=every)
        times = []
        for _ in range(5):
            start = time.perf_counter()
            check(scene, request, None)
            times.append((time.perf_counter() - start) * 1000)
        tracemalloc.start()
        report = check(scene, request, None)
        peak = tracemalloc.get_traced_memory()[1]
        tracemalloc.stop()
        out.append({
            "cues": cues, "rules": cues - 1, "changed": len(request["cues"]), "verdict": report["verdict"],
            "medianMs": round(sorted(times)[2], 2), "slowestMs": round(max(times), 2), "peakKiB": round(peak / 1024),
        })  # fmt: skip
    return out


def main(argv: Sequence[str]) -> int:
    p = argparse.ArgumentParser(prog="check-cue-proposals.py", description="Checks proposed cue changes. Applies nothing.")
    p.add_argument("--offline", action="store_true", help="has to be given: there is no other way to run")
    p.add_argument("--bench", action="store_true")
    p.add_argument("--vectors", action="store_true", help="print what the product and the Rust crate are compared with")
    for name in ("scene", "request", "proposal"):
        p.add_argument(f"--{name}", type=Path)
    a = p.parse_args(argv)
    if not a.offline:
        p.error("only --offline exists")
    if a.vectors:
        sys.stdout.write(vector_text())
        return 0
    if bool(a.scene) != bool(a.request) or (a.proposal and not a.scene):
        p.error("a report needs --scene and --request, and --proposal goes with them")
    try:
        if a.scene:
            files = [parse_json(f.read_bytes()) if f else None for f in (a.scene, a.request, a.proposal)]
            report = check(files[0], files[1], files[2], load()[2])
            print(json.dumps(report, indent=1, ensure_ascii=False))
            return 0 if report["verdict"] in ("manual", "spatial", "nothing") else 1
        rows, wrong = run_all()
    except Refusal as refusal:
        print(refusal, file=sys.stderr)
        return 2
    verdicts = [r["verdict"] for r in rows]
    summary: dict[str, Any] = {
        "schema": "sceno.model.cue-cases/v1", "network": "none", "cases": len({r["case"] for r in rows}), "runs": len(rows), "wrong": wrong,
        "verdicts": {v: verdicts.count(v) for v in sorted(set(verdicts))}, "sha256": digest_of([r["sha256"] for r in rows]),
        "failures": [r for r in rows if r["problems"]],
    }  # fmt: skip
    if a.bench:
        summary["bench"] = bench()
    print(json.dumps(summary, indent=1, ensure_ascii=False))
    return 1 if wrong else 0
