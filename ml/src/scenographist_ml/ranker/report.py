"""What a ranker costs and what it achieves, in one record. Run each one in a new process: the peak memory is the process's."""

import time
from collections.abc import Callable, Mapping, Sequence
from pathlib import Path
from typing import Any

import torch

from ..canonical import Json, digest_of, parse_json
from ..data.files import READS, Purpose, frozen, read_split
from ..data.schema import Labels, Sample, Task
from ..errors import need
from ..evaluation.challenge import score
from ..evaluation.compare import compare, latency, report, run
from ..planner.score import BASELINES, WISHES
from ..runtime.artifacts import pretty, to_bytes, write_new
from ..runtime.tensors import environment
from .batch import inputs
from .calibrate import best_temperature, choose_margin
from .checkpoint import read_manifest
from .model import Ranker, build, parameters
from .scorer import LearnedScorer, diagnose, open_scorer

CALIBRATION_SCHEMA = "scenographist-model.ranker-calibration/v1"
#: The share of right first places that a ranker has to reach before it may answer, at the lower end of the interval.
TARGET = 0.8
SEEDS = 20
type Pairs = Sequence[tuple[Sample, Labels]]


def peak_bytes() -> int | None:
    """The most memory that this process has held. Linux only."""
    try:
        lines = Path("/proc/self/status").read_text("ascii").splitlines()
    except OSError:
        return None
    return next((int(line.split()[1]) * 1024 for line in lines if line.startswith("VmHWM:")), None)


def throughput(model: Ranker, tasks: Sequence[Task], sizes: Sequence[int] = (1, 32, 128), clock: Callable[[], float] = time.perf_counter) -> Json:
    """Tasks for each second. `whole` includes the features and the gate; `network` is the forward pass alone."""
    out: dict[str, Json] = {}
    for size in sizes:
        groups = [tasks[i : i + size] for i in range(0, len(tasks), size)]
        start = clock()
        batches = [inputs(g) for g in groups]
        built = clock()
        with torch.inference_mode():
            for b in batches:
                model(b)
        done = clock()
        out[str(size)] = {"whole": round(len(tasks) / (done - start)), "network": round(len(tasks) / (done - built))}
    return out


def cost(model: Ranker, tasks: Sequence[Task]) -> dict[str, Json]:
    return {
        "parameters": parameters(model), "checkpointBytes": len(to_bytes(model.state_dict())), "tasksPerSecond": throughput(model, tasks),
        "peakBytes": peak_bytes(), "environment": environment(),
    }  # fmt: skip


def measure_untrained(architecture: str) -> dict[str, Json]:
    """Costs are real, because they don't depend on the numbers. The order is that of random weights, and is only there
    to be beaten by a trained one."""
    model, name = build(architecture, 0), f"{architecture}:random-weights"
    samples, labels, manifest = frozen()
    entries: Any = manifest["entries"]
    split = {e["id"]: e["split"] for e in entries}
    pairs = [(s, labels[s.id]) for s in samples if split[s.id] == "validation"]
    scorer = LearnedScorer(model, name)
    rows = run(pairs, scorer, name)
    # Many starts, because one lucky start can order these tasks well without having learned anything.
    luck = [report(run(pairs, LearnedScorer(build(architecture, seed), name), name))["ndcg"] for seed in range(SEEDS)]
    found = [float(v) for v in luck if isinstance(v, float)]
    return {
        "trained": False, "name": name, "manifestSha256": manifest["sha256"], "split": "validation",
        "ndcgOfRandomWeights": {"seeds": len(found), "mean": sum(found) / len(found), "lowest": min(found), "highest": max(found)},
        "latency": latency(rows), **cost(model, [s.task for s in samples]),
    }  # fmt: skip


def calibrate(scorer: LearnedScorer, checkpoint: Mapping[str, Any], pairs: Pairs, data_sha256: str) -> dict[str, Json]:
    """The margin at which this checkpoint may answer, from the validation split. Bound to the checkpoint and the data."""
    rows, scores, chosen = [], [], []
    for r in run(pairs, scorer, scorer.name):
        order = [x.candidate.id for x in r.response.ranked]
        if r.labels.expected != "rank" or r.response.margin is None:
            continue
        grades = [r.labels.candidates[i].grade for i in order]
        rows.append((r.response.margin, grades[0] == max(grades)))
        scores.append([x.score for x in r.response.ranked])
        chosen.append(grades.index(max(grades)))
    found, temperature = choose_margin(rows, TARGET), None
    if rows:
        width = max(map(len, scores))
        table = torch.tensor([s + [0.0] * (width - len(s)) for s in scores], dtype=torch.float64)
        mask = torch.tensor([[j < len(s) for j in range(width)] for s in scores])
        temperature = best_temperature(table, torch.tensor(chosen), mask)
    body: dict[str, Json] = {
        "schema": CALIBRATION_SCHEMA, "checkpointSha256": checkpoint["sha256"], "kind": checkpoint["kind"], "dataManifestSha256": data_sha256,
        "split": "validation", "target": TARGET, "tasks": len(rows), "margin": found.margin, "answered": found.answered, "right": found.right,
        "lower95": found.lower95, "temperature": temperature,
    }  # fmt: skip
    return {**body, "sha256": digest_of(body)}


def read_calibration(path: Path, checkpoint_sha256: str) -> dict[str, Any]:
    c: dict[str, Any] = parse_json(path.read_bytes(), 64 * 1024)
    need(isinstance(c, dict) and c.get("schema") == CALIBRATION_SCHEMA, "CALIBRATION_REFUSED", "another kind of file")
    need(digest_of({k: v for k, v in c.items() if k != "sha256"}) == c.get("sha256"), "CALIBRATION_REFUSED", "it was changed")
    need(c["checkpointSha256"] == checkpoint_sha256 and c["kind"] == "trained", "CALIBRATION_REFUSED", "made for another checkpoint")
    return c


def _read(root: Path, purpose: Purpose, checkpoint: Mapping[str, Any]) -> Pairs:
    need(purpose in READS, "PURPOSE_REFUSED", purpose)
    return read_split(root, purpose, checkpoint["dataManifestSha256"])


def calibrate_checkpoint(directory: Path, sha256: str, root: Path) -> dict[str, Json]:
    scorer, manifest = open_scorer(directory, sha256), read_manifest(directory)
    found = calibrate(scorer, manifest, _read(root, "selection", manifest), manifest["dataManifestSha256"])
    write_new(directory / "calibration.json", pretty(found))
    return found


def measure_checkpoint(directory: Path, sha256: str, root: Path, blind_reviews: int = 0) -> dict[str, Json]:
    """A trained ranker against every baseline on the test split, once, with the margin that validation chose."""
    scorer, manifest = open_scorer(directory, sha256), read_manifest(directory)
    margin = read_calibration(directory / "calibration.json", sha256)["margin"]
    pairs = _read(root, "evaluation", manifest)
    # Without a margin it may never answer. An infinite one says that, and its report shows what it costs.
    rows = run(pairs, scorer, scorer.name, learned=True, min_margin=float("inf") if margin is None else margin)
    runs = {**{n: run(pairs, b, n) for n, b in BASELINES.items()}, scorer.name: rows}
    found: Any = compare(pairs, runs, WISHES)
    time_taken: Any = latency(rows)
    return {
        "trained": True, "checkpointSha256": sha256, "split": "test", "margin": margin, "report": found, "latency": time_taken,
        "challenge": score(scorer, scorer.name),
        "diagnostics": diagnose(found, WISHES, scorer.name, time_taken["p95Ms"], blind_reviews), **cost(scorer.model, [s.task for s, _ in pairs]),
    }  # fmt: skip
