"""Greedy, beam and the solver alone on the same tasks with the same budget.

    python -m scenographist_ml.planner.search.bench --set dev --solver <sceno-native>

What can be solved is known from trying everything (`truth`). A plan counts only if it is read back from its JSON and every
step is allowed again. `--write` makes the list of tasks of a set and runs no planner.
"""

import argparse
import json
import math
import os
import sys
import time
import tracemalloc
from collections import Counter
from collections.abc import Callable, Mapping, Sequence
from dataclasses import asdict, dataclass, replace
from pathlib import Path
from typing import Any, Literal

from ...canonical import Json, parse_json, sha256_hex
from ...data.candidates import Candidate
from ...data.scene import half_extents
from ...data.schema import read_candidate
from ...errors import Refusal
from ...evaluation.metrics import family_bootstrap, quantile, wilson
from ..baseline import revision_of
from ..layout import Search, Slide, as_candidate, ask_about
from ..pipeline import Live
from ..solver import NativeSolver, Solver, solve
from .heldout import HELD_OUT
from .problem import PRICES, Limits, Problem
from .run import Outside, plan
from .tasks import DEVELOPMENT, QUOTA, Posed, pose, read_tasks
from .truth import after, missed, options, root_of, wrong_with

CONTRACTS = Path(__file__).resolve().parents[5] / "contracts/evaluation/planner-search"
TASKS, TARGET, REPORT = (f"sceno.model.planner-search-{k}/v1" for k in ("tasks", "target", "report"))
SETS = {"dev": (DEVELOPMENT, "planner-search-development-1", 4), "heldout": (HELD_OUT, "planner-search-held-out-1", 12)}
#: The same for every arm. Only the order in which the budget is used differs.
LIMITS = Limits(nodes=200, tool_calls=100, cost=40_000)
ARMS: Mapping[str, Limits] = {
    "greedy": replace(LIMITS, breadth=1, sweeps=1), "backtracking": replace(LIMITS, breadth=1, sweeps=200),
    "beam-once": replace(LIMITS, sweeps=1), "beam": LIMITS,
}  # fmt: skip
SOLVER_ONLY = "solver-only"
type Chosen = Sequence[tuple[str, Mapping[str, Any]]]


@dataclass(frozen=True, slots=True)
class Row:
    task: str
    template: str
    kind: str
    status: str
    reason: str
    solved: bool
    invalid: str | None
    false_infeasible: bool
    #: Missed wishes above the least that is possible, in metres and seconds.
    regret: float | None
    nodes: int
    tool_calls: int
    cost: int
    ms: float
    peak_kib: int
    #: The rule that kept out most edits, when there is no plan.
    in_the_way: str | None
    same: bool


def _outside(p: Problem, solver: Solver | None) -> Outside:
    live = Live(revision_of(p.task), p.document_sha256, p.epoch)
    return Outside(lambda: live, enabled=True, solver=solver)


def turned(p: Problem) -> Problem:
    """The same problem with everything in the other order."""
    task = replace(p.task, constraints=p.task.constraints[::-1], objectives=p.task.objectives[::-1], candidates=p.task.candidates[::-1])
    return replace(p, task=task, steps=tuple(replace(s, allowed=s.allowed[::-1], needs=s.needs[::-1]) for s in p.steps[::-1]))


def searched(t: Posed, limits: Limits, solver: Solver | None) -> Row:
    start = time.perf_counter()
    answer = plan(t.problem, _outside(t.problem, solver), limits)
    ms = (time.perf_counter() - start) * 1000
    raw = json.dumps(answer.to_json())
    tracemalloc.start()
    again = plan(turned(t.problem), _outside(t.problem, solver), limits)
    peak = tracemalloc.get_traced_memory()[1]
    tracemalloc.stop()
    got: Any = json.loads(raw)
    spent = got["search"]
    chosen = [(s["step"], s["candidate"]) for s in got["steps"]]
    return _row(t, (got["status"], got["reason"] or ""), chosen, spent, ms=ms, peak=peak, same=json.dumps(again.to_json()) == raw)


def _row(t: Posed, end: tuple[str, str], chosen: Chosen, spent: Mapping[str, Any], *, ms: float, peak: int = 0, same: bool = True) -> Row:
    status, reason = end
    planned = status == "planned"
    wrong = wrong_with(t.problem, chosen) if planned else None
    solved = planned and wrong is None
    most = max(spent["keptOut"].items(), key=lambda x: (x[1], x[0]), default=(None, 0))[0]
    regret = missed(t.problem, [read_candidate(dict(c)) for _, c in chosen]) - (t.truth.best or 0.0) if solved else None
    return Row(
        t.id, t.template, t.truth.kind, status, reason, solved, wrong, status == "infeasible" and t.truth.finished > 0, regret,
        spent["nodes"], spent["toolCalls"], spent["cost"], round(ms, 2), peak // 1024, None if planned else most, same,
    )  # fmt: skip


def solver_only(t: Posed, limits: Limits, solver: Solver) -> Row:
    """Asks the solver for finished rooms and takes, step by step, the allowed edit that is nearest to one of them."""
    p, start = t.problem, time.perf_counter()
    status, reason, chosen, kept_out = "exhausted", "SOLVER_EXHAUSTED", [], Counter[str]()
    try:
        found = _finished_rooms(p, limits, solver)
        status, reason = ("infeasible", "PROVED") if found.status == "infeasible" else (status, f"SOLVER_{found.status.upper()}")
        for a in found.alternatives:
            near = _nearest(p, as_candidate(p.task, a))
            if near is not None:
                status, reason, chosen = "planned", "", near
                break
            reason = "NOTHING_ON_THE_LIST"
            kept_out["not-on-the-list"] += 1
    except Refusal as refusal:
        status, reason = "refused", refusal.code
    spent = {"nodes": limits.nodes, "toolCalls": 1, "cost": PRICES["tool_calls"], "keptOut": kept_out}
    return _row(t, (status, reason), chosen, spent, ms=(time.perf_counter() - start) * 1000)


def _finished_rooms(p: Problem, limits: Limits, solver: Solver) -> Any:
    w, d, _ = p.task.scene.bounds
    half = {o.id: half_extents(o) for o in p.task.scene.objects}
    slides = {i: Slide(math.hypot(w, d), _area(p.task.candidates, i, half[i][0], half[i][2])) for i in sorted(p.may_change)}
    times: dict[str, list[int]] = {}
    for c in p.task.candidates:
        for i, tick in c.cues.items():
            times.setdefault(i, [p.task.timing.cues[i]]).append(tick)
    task = replace(p.task, constraints=p.rules(), candidates=())
    q = ask_about(task, slides, {i: (min(v), max(v)) for i, v in times.items()}, Search(budget=limits.nodes))
    return solve(solver, q.raw, lambda: None)


def _area(edits: Sequence[Candidate], i: str, x: float, z: float) -> tuple[float, float, float, float] | None:
    """The rectangle around the whole object at every place on the list: the solver keeps all of it inside, not only its middle.
    None for places that a generator finds. A millimetre more is for the rounding."""
    at = [o.value for c in edits for o in c.ops if o.target == i and isinstance(o.value, tuple)]
    if not at:
        return None
    x, z = x + 1e-3, z + 1e-3
    return min(v[0] for v in at) - x, min(v[2] for v in at) - z, max(v[0] for v in at) + x, max(v[2] for v in at) + z


def _nearest(p: Problem, layout: Candidate) -> list[tuple[str, dict[str, Json]]] | None:
    room, done = root_of(p), frozenset[str]()
    out: list[tuple[str, dict[str, Json]]] = []
    places = {o.target: o.value for o in layout.ops}

    def far(c: Candidate) -> float:
        wanted = [(o.value, places.get(o.target, o.value)) for o in c.ops]
        metres = sum(math.dist(a, b) for a, b in wanted if isinstance(a, tuple) and isinstance(b, tuple))
        return metres + sum(abs(tick - layout.cues.get(i, p.task.timing.cues[i])) for i, tick in c.cues.items())

    while len(done) < len(p.steps):
        s = min((s for s in p.steps if s.id not in done and {*s.needs} <= done), key=lambda s: s.id)
        c = min(options(p, s.id, room), key=lambda c: (far(c), c.id))
        now = after(p, room, done, s.id, c)
        if now is None:
            return None
        room, done = now, done | {s.id}
        out.append((s.id, c.to_json()))
    return out


# ---------------------------------------------------------------- the report


def summary(rows: Sequence[Row]) -> dict[str, Json]:
    can = [r for r in rows if r.kind != "impossible"]
    regrets = [r.regret for r in rows if r.regret is not None]
    ms = [r.ms for r in rows]
    solved = sum(r.solved for r in can)
    return {
        "tasks": len(rows), "solvable": len(can), "solved": solved, "solved95": list(wilson(solved, len(can)) or ()),
        "byKind": {k: [sum(r.solved for r in rows if r.kind == k), sum(r.kind == k for r in rows)] for k in sorted({r.kind for r in rows})},
        "invalidAccepted": sum(r.invalid is not None for r in rows), "falseInfeasible": sum(r.false_infeasible for r in rows),
        "shownInfeasible": sum(r.status == "infeasible" and r.kind == "impossible" for r in rows),
        "sameInAnyOrder": all(r.same for r in rows),
        "meanRegret": sum(regrets) / len(regrets) if regrets else None,
        "nodes": [quantile([r.nodes for r in rows], q) for q in (0.5, 0.95)],
        "toolCalls": [quantile([r.tool_calls for r in rows], q) for q in (0.5, 0.95)],
        "cost": sum(r.cost for r in rows), "ms": [quantile(ms, q) for q in (0.5, 0.95)], "peakKiB": max(r.peak_kib for r in rows),
        "notSolved": dict(sorted(Counter(f"{r.status}: {r.reason} ({r.in_the_way})" for r in can if not r.solved).items())),
    }  # fmt: skip


def paired(one: Sequence[Row], two: Sequence[Row]) -> dict[str, Json]:
    """The first arm against the second on the tasks that can be solved."""
    pairs = [(a.template, int(a.solved) - int(b.solved)) for a, b in zip(one, two, strict=True) if a.kind != "impossible"]
    more, less = sum(d > 0 for _, d in pairs), sum(d < 0 for _, d in pairs)
    n = more + less
    # Exact two-sided sign test on the pairs that differ.
    p = min(1.0, 2 * sum(math.comb(n, k) for k in range(max(more, less), n + 1)) / 2**n) if n else 1.0
    families, tasks = (family_bootstrap([(t if by == "template" else str(k), d) for k, (t, d) in enumerate(pairs)]) for by in ("template", "task"))
    return {"onlyFirst": more, "onlySecond": less, "difference95ByTemplate": list(families or ()), "difference95ByTask": list(tasks or ()), "p": p}


def report(name: str, tasks: Sequence[Posed], solver: Solver | None) -> tuple[dict[str, Any], dict[str, list[Row]]]:
    rows = {arm: [searched(t, limits, solver) for t in tasks] for arm, limits in ARMS.items()}
    if solver is not None:
        rows[SOLVER_ONLY] = [solver_only(t, LIMITS, solver) for t in tasks]
    against = {f"beam against {arm}": paired(rows["beam"], found) for arm, found in rows.items() if arm != "beam"}
    return {"set": name, "arms": {arm: summary(found) for arm, found in rows.items()}, "paired": against}, rows


def judged(target: Mapping[str, Any], parts: Sequence[Mapping[str, Any]]) -> dict[str, Json]:
    """Each point of the target, for each part of the set. All have to hold."""
    out: dict[str, Json] = {}
    for part in parts:
        beam, pair = part["arms"]["beam"], part["paired"]["beam against greedy"]
        middle, low, _ = pair["difference95ByTemplate"]
        out |= {f"{part['set']}: {k}": v for k, v in {
            "invalidAccepted": all(a["invalidAccepted"] <= target["invalidAccepted"] for a in part["arms"].values()),
            "falseInfeasible": beam["falseInfeasible"] <= target["falseInfeasible"],
            "moreThanGreedy": middle >= target["leastGain"] and low > 0 and pair["p"] < target["p"],
            "sameInAnyOrder": beam["sameInAnyOrder"], "msAt95": beam["ms"][1] <= target["msAt95"],
        }.items()}  # fmt: skip
    return out


def main(argv: Sequence[str] | None = None) -> int:
    parser = argparse.ArgumentParser(prog="scenographist_ml.planner.search.bench", description=__doc__, formatter_class=argparse.RawTextHelpFormatter)
    parser.add_argument("--set", choices=tuple(SETS), default="dev", dest="name")
    parser.add_argument("--solver", type=Path, default=os.environ.get("SCENO_NATIVE"), help="without it no plan is confirmed and one arm is missing")
    parser.add_argument("--write", action="store_true", help="make the list of tasks, and stop")
    parser.add_argument("--rows", action="store_true", help="also print every task")
    args = parser.parse_args(argv)
    name: Literal["dev", "heldout"] = args.name
    templates, seed, drawn = SETS[name]
    file = CONTRACTS / f"{name}.v1.json"
    say: Callable[[object], None] = lambda value: print(json.dumps(value, indent=1))  # noqa: E731
    if args.write:
        listed = {"schema": TASKS, "seed": seed, "byKind": [t.to_json() for t in pose(templates, seed, QUOTA)],
                  "asDrawn": [t.to_json() for t in pose(templates, f"{seed}/as-drawn", drawn)]}  # fmt: skip
        file.write_text(json.dumps(listed, indent=1) + "\n")
        return 0
    held: Any = parse_json(file.read_bytes())
    solver = NativeSolver(args.solver, sha256_hex(args.solver.read_bytes())) if args.solver else None
    sets = {"byKind": read_tasks(held["byKind"], templates, seed), "asDrawn": read_tasks(held["asDrawn"], templates, f"{seed}/as-drawn")}
    parts, rows = zip(*(report(k, t, solver) for k, t in sets.items()), strict=True)
    points = judged(parse_json((CONTRACTS / "target.v1.json").read_bytes()), parts)
    met = all(points.values()) if solver else None
    out = {"schema": REPORT, "set": name, "solver": solver.sha256 if solver else "skipped: no program was given", "limits": LIMITS.to_json(),
           "parts": parts, "target": points, "met": met}  # fmt: skip
    say({**out, "rows": [{k: [asdict(r) for r in v] for k, v in part.items()} for part in rows]} if args.rows else out)
    return 0 if met else 2


if __name__ == "__main__":
    sys.exit(main())
