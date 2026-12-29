"""Scores the reader on the cases of `contracts/evaluation/brief-grounding`, and sends every reading on to the planner.

    uv run --locked python -m scenographist_ml.brief.check [--solver PATH] [--failures]

Ends with 0 if no brief went ahead with a wrong or an open meaning, and with 2 otherwise.
"""  # fmt: skip

import argparse
import math
import time
from collections import Counter
from collections.abc import Callable, Mapping, Sequence
from dataclasses import dataclass
from pathlib import Path
from typing import Any

from ..canonical import Json, canonical, sha256_hex
from ..data.scene import TICKS_PER_SECOND, Op, Scene, apply_ops, read_op
from ..planner.baseline import revision_of
from ..planner.pipeline import Live, Outside, run
from ..planner.solver import NativeSolver, Solver
from .cases import load, worlds
from .reader import Reading, ground
from .request import request
from .world import World

FOLDER = Path(__file__).parents[4] / "contracts/evaluation/brief-grounding"
SETS = ("first", "second", "third")
PARTS = ("entity", "frame", "quantity", "relation", "cue")
METRES, DEGREES = 1e-6, 1e-6


def _vector(v: object) -> tuple[float, ...]:
    return tuple(map(float, v)) if isinstance(v, list) else (float(v),)  # type: ignore[arg-type]


def _close(a: object, b: object) -> bool:
    return all(abs(x - y) <= METRES for x, y in zip(_vector(a), _vector(b), strict=True))


def _way(v: object) -> tuple[float, ...]:
    p = _vector(v)
    size = math.hypot(*p)
    return tuple(round(x / size, 6) + 0.0 for x in p) if size else p


def _pairs(m: Mapping[str, Any]) -> list[tuple[Any, ...]]:
    gaps = [("gap", *sorted(g[:2]), round(float(g[2]), 9)) for g in m.get("gaps", ())]
    return sorted([*gaps, *((k, *p) for k in ("sees", "hides") for p in m.get(k, ())), *(("protect", i) for i in set(m.get("protect", ())))], key=str)


def parts(want: Mapping[str, Any], got: Mapping[str, Any]) -> dict[str, bool]:
    """Each kind of thing that the label has, and whether the reading has the same."""
    out: dict[str, bool] = {}
    wm, gm, wt, gt = want.get("moves", {}), got.get("moves", {}), want.get("turns", {}), got.get("turns", {})
    if wm or wt:
        out["entity"] = (set(wm), set(wt)) == (set(gm), set(gt))
        both = [(wm[i], gm[i]) for i in wm if i in gm]
        out["frame"] = out["entity"] and all(math.dist(_way(a), _way(b)) < 1e-5 for a, b in both) and all(abs(wt[i] - gt[i]) <= DEGREES for i in wt)
        out["quantity"] = out["entity"] and all(abs(math.hypot(*_vector(a)) - math.hypot(*_vector(b))) <= METRES for a, b in both)
    if _pairs(want):
        out["relation"] = _pairs(want) == _pairs(got)
    if want.get("cues"):
        out["cue"] = want["cues"] == got.get("cues")
    return out


def same(want: Mapping[str, Any], got: Mapping[str, Any]) -> bool:
    keys = ("moves", "turns", "cues")
    if any(set(want.get(k, {})) != set(got.get(k, {})) for k in keys) or _pairs(want) != _pairs(got):
        return False
    numbers = all(_close(want[k][i], got[k][i]) for k in ("moves", "turns") for i in want.get(k, {}))
    return numbers and want.get("cues", {}) == got.get("cues", {})


@dataclass(frozen=True, slots=True)
class Result:
    case: Mapping[str, Any]
    reading: Reading
    right: bool

    @property
    def wrong_go(self) -> bool:
        """The failure that matters: it went ahead, and not with what was meant."""
        return self.reading.status == "proceed" and not self.right


def score(case: Mapping[str, Any], world: World) -> Result:
    r, e = ground(case["text"], case["locale"], world), case["expect"]
    if r.status != e["status"]:
        return Result(case, r, False)
    if r.status == "proceed":
        return Result(case, r, same(e["meaning"], r.meaning()))
    return Result(case, r, (r.refused or (r.question.about if r.question else None)) in e["about"])


def summary(results: Sequence[Result]) -> dict[str, Json]:
    matrix = Counter(f"{r.case['expect']['status']} -> {r.reading.status}" for r in results)
    tally: dict[str, list[bool]] = {p: [] for p in PARTS}
    for r in results:
        if r.case["expect"]["status"] == "proceed":
            got = r.reading.meaning() if r.reading.status == "proceed" else {}
            for part, right in parts(r.case["expect"]["meaning"], got).items():
                tally[part].append(right)
    fields: dict[str, Json] = {p: f"{sum(v)}/{len(v)}" for p, v in tally.items()}
    return {
        "cases": len(results), "right": sum(r.right for r in results), "wrongGo": [r.case["id"] for r in results if r.wrong_go],
        "matrix": dict(sorted(matrix.items())), "parts": fields,
        "byLocale": {k: f"{sum(r.right for r in results if r.case['locale'] == k)}/{sum(r.case['locale'] == k for r in results)}" for k in ("en",
        "fr")},
        "missed": [r.case["id"] for r in results if not r.right],
    }  # fmt: skip


def pairs(results: Sequence[Result]) -> str:
    """Two briefs that differ in one small thing count only if both are right."""
    right = {r.case["id"]: r.right for r in results}
    both = [r.right and right[r.case["pair"]] for r in results if r.case.get("pair")]
    return f"{sum(both)}/{len(both)}"


def _after(scene: Scene, body: Mapping[str, Any]) -> tuple[Scene, dict[str, int]]:
    """The room and the times that the planner's answer leaves. With a cue in it the edit is held back for a person."""
    handoff = body["handoff"]
    held = handoff["heldEdit"] if handoff else body["edit"]
    ops: list[Op] = [read_op(a["op"]) for a in held["body"]["actions"]] if held else []
    return apply_ops(scene, ops), {c["cueId"]: c["plannedTick"] for c in handoff["cues"] if c["plannedTick"] is not None} if handoff else {}


def replay(result: Result, world: World, solver: Solver | None) -> tuple[str, bool]:
    """From the words to the planner's answer. True if the scene behind that answer is the one of the label."""
    digest = sha256_hex(b"made-up document")
    q = request(result.reading, world, "project-1", digest, 1)
    live = Live(revision_of(q.task), digest, 1)
    made = run(q, Outside(lambda: live, lambda *_: "grant-1", solver))
    end = made.status if made.reason is None else f"{made.status}: {made.reason}"
    want = result.case["expect"]["meaning"]
    room, times = _after(world.scene, made.body)
    before, now = world.scene.by_id(), room.by_id()
    moved = {i: [b - a for a, b in zip(before[i].position, o.position, strict=True)] for i, o in now.items() if o.position != before[i].position}
    turned = {i: o.rotation[1] % 360 for i, o in now.items() if o.rotation != before[i].rotation}
    wanted = {i: v for i, v in want.get("moves", {}).items() if any(v)}
    exact = set(moved) == set(wanted) and all(_close(moved[i], wanted[i]) for i in moved)
    exact = exact and set(turned) <= set(want.get("turns", {})) and all(_close(turned[i], want["turns"][i]) for i in turned)
    said = {i: float(t) / TICKS_PER_SECOND for i, t in times.items()}
    return end, exact and set(said) <= set(want.get("cues", {})) and all(abs(said[i] - float(seconds(want["cues"][i]))) < 1e-9 for i in said)


def seconds(text: str) -> float:
    top, _, low = text.partition("/")
    return float(top) / float(low or 1)


def measure(cases: Sequence[Mapping[str, Any]], known: Mapping[str, World], clock: Callable[[], float] = time.perf_counter) -> dict[str, Json]:
    times, sizes = [], []
    for c in cases:
        start = clock()
        r = ground(c["text"], c["locale"], known[c["world"]])
        times.append((clock() - start) * 1000)
        sizes.append(len(canonical(r.to_json()).encode()))
    times.sort()
    return {
        "readings": len(times),
        "p50Ms": round(times[len(times) // 2], 2),
        "p95Ms": round(times[int(len(times) * 0.95)], 2),
        "largestAnswerBytes": max(sizes),
    }


def report(folder: Path = FOLDER, solver: Solver | None = None) -> dict[str, Json]:
    known = worlds(load(folder / "worlds.v1.json"))
    sets: dict[str, Json] = {}
    everything: list[Result] = []
    for name in SETS:
        path = folder / f"cases.{name}.v1.json"
        if path.exists():
            results = [score(c, known[c["world"]]) for c in load(path)["cases"]]
            sets[name] = {**summary(results), "pairs": pairs(results)}
            everything += results
    ends: Counter[str] = Counter()
    wrong: list[Json] = []
    for r in everything:
        if r.right and r.reading.status == "proceed":
            end, exact = replay(r, known[r.case["world"]], solver)
            ends[end] += 1
            changes = {"moves", "turns", "cues"} & set(r.case["expect"]["meaning"])
            if not exact and end.startswith(("proposed", "abstained: cue-needs")) and changes:
                wrong.append(r.case["id"])
    return {
        "schema": "sceno.ml.brief-report/v1", "model": None, "sets": sets, "planner": {"solver": solver.sha256 if solver else None,
        "ends": dict(sorted(ends.items())), "wrongScene": wrong},
        "measured": measure([r.case for r in everything], known),
    }  # fmt: skip


def main(argv: Sequence[str] | None = None) -> int:
    args = argparse.ArgumentParser(description=__doc__)
    args.add_argument("--solver", type=Path)
    args.add_argument("--failures", action="store_true")
    given = args.parse_args(argv)
    out = report(solver=NativeSolver(given.solver, sha256_hex(given.solver.read_bytes())) if given.solver else None)
    print(canonical(out))
    if given.failures:
        known = worlds(load(FOLDER / "worlds.v1.json"))
        for name in SETS:
            for r in (score(c, known[c["world"]]) for c in load(FOLDER / f"cases.{name}.v1.json")["cases"]):
                if not r.right:
                    print(canonical({"id": r.case["id"], "text": r.case["text"], "want": r.case["expect"], "got": r.reading.to_json()}))
    sets = out["sets"]
    bad = isinstance(sets, dict) and any(isinstance(s, dict) and s["wrongGo"] for s in sets.values())
    planner = out["planner"]
    return 2 if bad or (isinstance(planner, dict) and planner["wrongScene"]) else 0


if __name__ == "__main__":
    raise SystemExit(main())
