"""Decisions from a scene to an ordered answer, in a process of its own, for one source tree or another.

The child only uses what the older tree has too, so the same lines run on both. Its answers and features come back as
digests: a way that is faster and differs in a single bit is another way, and no optimization of this one.
"""

import json
import os
import subprocess
import sys
from collections.abc import Mapping, Sequence
from pathlib import Path
from typing import Any

from ..canonical import Json, parse_json
from ..errors import need
from ..evaluation.metrics import quantile

GATE = "contracts/ml/optimization/gate.v1.json"
SCHEMA = "scenographist-model.optimization/v1"
WORKLOADS = ("small", "large")
#: Rooms of the large workload. The others with as many things are held out.
LARGE = 8
SECONDS = 240

_CHILD = """
import hashlib, json, sys, time
import torch
from pathlib import Path
from scenographist_ml.canonical import canonical
from scenographist_ml.data.features import table
from scenographist_ml.planner.baseline import plan, revision_of
from scenographist_ml.planner.score import BASELINES
from scenographist_ml.ranker.model import build
from scenographist_ml.ranker.scorer import LearnedScorer
workload = sys.argv[1]
torch.set_num_threads(1)
if workload == "small":
    from scenographist_ml.data.files import frozen
    samples, _, manifest = frozen()
    split = {e["id"]: e["split"] for e in manifest["entries"]}
    tasks = [s.task for s in samples if split[s.id] == "validation"]
else:
    from scenographist_ml.curriculum import build as rooms
    from scenographist_ml.curriculum.twins import cases
    from scenographist_ml.curriculum.domains import DOMAINS
    found = [(d, w) for d in DOMAINS for w in range(rooms.WORLDS) if w % 3 == 2 and rooms.split(d, w) != "test"][: int(sys.argv[2])]
    tasks = [c.sample.task for d, w in found for c in cases(d, w)]
network = LearnedScorer(build("compact-set/1", 1), "random")
ways = {"network": network, **BASELINES}
seen = hashlib.sha256()
def memory(key):
    return int(next(x for x in Path("/proc/self/status").read_text().splitlines() if x.startswith(key)).split()[1]) * 1024
try:
    Path("/proc/self/clear_refs").write_text("5")
except OSError:
    pass
start, times = memory("VmRSS"), {}
for name, scorer in ways.items():
    if name not in ("network", "wishes/2"):
        continue
    plan(tasks[0], revision_of(tasks[0]), scorer, name)
    times[name] = []
    for _ in range(3 if workload == "small" else 1):
        for t in tasks:
            now = revision_of(t)
            begin = time.perf_counter()
            plan(t, now, scorer, name)
            times[name].append((time.perf_counter() - begin) * 1e3)
peak = memory("VmHWM")
answers = hashlib.sha256()
for t in tasks:
    about, rows = table(t)
    seen.update(repr((tuple(x.hex() if isinstance(x, float) else x for x in about), [tuple(float(x).hex() for x in r) for r in rows])).encode())
    for name, scorer in ways.items():
        answers.update(canonical(plan(t, revision_of(t), scorer, name).to_json()).encode())
print(json.dumps({"tasks": len(tasks), "things": sum(len(t.scene.objects) for t in tasks) / len(tasks), "startBytes": start, "peakBytes": peak,
                  "features": seen.hexdigest(), "answers": answers.hexdigest(), "ms": times}))
"""


def one(tree: Path, workload: str) -> dict[str, Any]:
    """One process on the source tree `tree`, which is the folder that holds `scenographist_ml`."""
    need(workload in WORKLOADS, "CONFIG_REFUSED", "small or large")
    need((tree / "scenographist_ml/__init__.py").is_file(), "CONFIG_REFUSED", "no source tree there")
    env = {**os.environ, "PYTHONPATH": str(tree), "PYTHONDONTWRITEBYTECODE": "1", "OMP_NUM_THREADS": "1"}
    command = [sys.executable, "-c", _CHILD, workload, str(LARGE)]
    done = subprocess.run(command, capture_output=True, text=True, timeout=SECONDS, check=False, env=env, cwd=tree)  # noqa: S603
    need(done.returncode == 0, "MEASUREMENT_FAILED", (done.stderr.strip().splitlines() or ["no output"])[-1][:200])
    out: dict[str, Any] = json.loads(done.stdout)
    return out


def _summary(runs: Sequence[Mapping[str, Any]]) -> dict[str, Json]:
    """Over all processes of one tree. A digest that differs between two of them would mean chance in the answers."""
    need(len({(r["features"], r["answers"]) for r in runs}) == 1, "NOT_REPRODUCIBLE", "two processes gave two answers")
    ways: dict[str, Json] = {}
    for name in runs[0]["ms"]:
        ms = [x for r in runs for x in r["ms"][name]]
        ways[name] = {"count": len(ms), "p50Ms": quantile(ms, 0.5), "p95Ms": quantile(ms, 0.95), "maxMs": max(ms)}
    return {
        "tasks": runs[0]["tasks"], "things": runs[0]["things"], "features": runs[0]["features"], "answers": runs[0]["answers"],
        "peakBytes": max(r["peakBytes"] for r in runs), "startBytes": min(r["startBytes"] for r in runs), "decisions": ways,
    }  # fmt: skip


def verdict(gate: Mapping[str, Any], before: Mapping[str, Any], after: Mapping[str, Any]) -> dict[str, Json]:
    """Before and after by workload. All reasons against, and none is weighed against another one."""
    against: list[Json] = []
    gains: dict[str, float] = {}
    for w in before:
        old, new = before[w], after[w]
        against += [f"{w}: other {what}" for what in ("features", "answers") if old[what] != new[what]]
        for way in old["decisions"]:
            a, b = old["decisions"][way]["p95Ms"], new["decisions"][way]["p95Ms"]
            gains[f"{w}/{way}/p95Ms"] = 1 - b / a
            if b > a * (1 + gate["worstOfOtherWorkload"]):
                against.append(f"{w}: {way} is slower")
            if b > gate["limitP95Ms"]:
                against.append(f"{w}: {way} takes over {gate['limitP95Ms']} ms")
        gains[f"{w}/peakBytes"] = 1 - new["peakBytes"] / old["peakBytes"]
        if new["peakBytes"] > old["peakBytes"] * (1 + gate["worstOfOtherWorkload"]):
            against.append(f"{w}: more memory")
    if not round(max(gains.values()), 9) >= gate["leastBenefit"]:
        against.append(f"no gain of {gate['leastBenefit']} anywhere")
    return {"passes": not against, "against": against, "gains": {k: round(v, 4) for k, v in gains.items()}}


def compare(root: Path, old: Path, new: Path, turns: int = 2) -> dict[str, Json]:
    """Old and new in turn, so that a slower hour of the machine meets both."""
    gate = parse_json((root / GATE).read_bytes())
    found: dict[str, dict[str, list[dict[str, Any]]]] = {t: {w: [] for w in WORKLOADS} for t in ("before", "after")}
    for turn in range(turns):
        for w in WORKLOADS:
            for name, tree in (("before", old), ("after", new)) if turn % 2 == 0 else (("after", new), ("before", old)):
                found[name][w].append(one(tree, w))
    summed = {t: {w: _summary(r) for w, r in by.items()} for t, by in found.items()}
    return {"schema": SCHEMA, "trained": False, "gate": gate, **summed, **verdict(gate, summed["before"], summed["after"])}
