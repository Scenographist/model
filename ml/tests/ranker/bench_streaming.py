"""Memory and time of reading in batches against keeping everything: python -m tests.ranker.bench_streaming [--check]

Not a test. It makes synthetic data sets of 1, 10 and 100 times 100 lists, and measures every part in a process of its own,
because a process only knows its highest memory. No optimizer exists here, so no weight learns.
"""

import argparse
import hashlib
import json
import math
import resource
import subprocess
import sys
import tempfile
import threading
import time
from collections.abc import Callable, Iterable, Iterator
from dataclasses import replace
from functools import partial
from pathlib import Path
from typing import Any

import torch
from torch import Tensor

from scenographist_ml.canonical import canonical, digest_of
from scenographist_ml.data.files import read_split
from scenographist_ml.data.generate import generate
from scenographist_ml.data.labels import label
from scenographist_ml.data.schema import Sample, sample_digest
from scenographist_ml.data.splits import build_manifest
from scenographist_ml.ranker import checkpoint, stream
from scenographist_ml.ranker import train as training
from scenographist_ml.ranker.batch import Batch, labelled
from scenographist_ml.ranker.config import Recipe, read_recipe
from scenographist_ml.ranker.loop import Progress, backward, copy_state, make_optimizer
from scenographist_ml.ranker.loss import pairwise_logistic, table_bytes
from scenographist_ml.ranker.model import Ranker, build
from scenographist_ml.runtime.tensors import environment

LISTS, SCALES = 100, (1, 10, 100)
#: Set before the first run. Ten times the rows may add this much and no more, in a process of about 250 MB.
CEILING_MB = 32
#: No run may take more of this machine than this.
HOST_MB = 6000
CONFIG = Path(__file__).resolve().parents[2] / "configs/compact-set.v1.json"


def recipe() -> Recipe:
    return replace(read_recipe(json.loads(CONFIG.read_text("utf-8"))), loss="pairwise-logistic")


def write(root: Path, lists: int) -> None:
    """The same few rooms under new names, because comparing all rooms with each other takes hours for ten thousand."""
    base = [s for s in generate(8, 1, "stream-bench") if label(s).expected == "rank"]
    (root / "sealed").mkdir(parents=True)
    entries: list[Any] = []
    rows = {"train": lists, "validation": max(10, lists // 5)}
    for split, count in rows.items():
        with (root / f"samples-{split}.jsonl").open("w", encoding="utf-8") as a, (root / f"labels-{split}.jsonl").open("w", encoding="utf-8") as b:
            for i in range(count):
                s: Sample = replace(base[i % len(base)], id=f"{split}-{i}", family=f"{split}-{i}")
                own = label(s)
                a.write(canonical(s.to_json()) + "\n")
                b.write(canonical(own.to_json()) + "\n")
                entries.append({"id": s.id, "family": s.family, "taskFamily": s.task_family, "split": split, "source": s.source, "world": i,
                                "variant": 0, "sampleSha256": sample_digest(s), "labelsSha256": digest_of(own.to_json())})  # fmt: skip
    # Only the list of entries differs from a real manifest, whose guards against copies would refuse these.
    small = [s for s in base if s.family == base[0].family]
    body = {k: v for k, v in build_manifest(small, {s.id: label(s) for s in small}, "stream-bench").items() if k != "sha256"}
    body["entries"] = entries
    (root / "manifest.json").write_text(canonical({**body, "sha256": digest_of(body)}) + "\n", "utf-8")


def peak_mb() -> float:
    return resource.getrusage(resource.RUSAGE_SELF).ru_maxrss / 1024


class Before:
    """The way it was: the whole split stays, and an epoch builds all of its batches before the first step."""

    def __init__(self, root: Path, r: Recipe) -> None:
        self.r = r
        self.training, self.chosen = ([(s, k) for s, k in read_split(root, p) if k.expected == "rank"] for p in ("training", "selection"))
        self.validation = self._batches(self.chosen)

    def _batches(self, pairs: list[Any]) -> list[Batch]:
        return [labelled([(s.task, k) for s, k in pairs[i : i + self.r.batch]]) for i in range(0, len(pairs), self.r.batch)]

    def model(self) -> Ranker:
        model, batches = build(self.r.architecture, self.r.seed), self._batches(self.training)
        for name, parts in (("scene", [b.scene for b in batches]), ("candidate", [b.candidates[b.mask] for b in batches])):
            rows = torch.cat(parts).to(torch.float64)
            spread = rows.std(0, correction=0)
            model.get_buffer(f"{name}_mean").copy_(rows.mean(0))
            model.get_buffer(f"{name}_scale").copy_(torch.where(spread > 1e-6, spread, torch.ones_like(spread)))
        return model

    def epoch(self, model: Ranker, number: int) -> Iterator[Callable[[], Tensor]]:
        order = torch.randperm(len(self.training), generator=torch.Generator().manual_seed(self.r.seed * 10_007 + number)).tolist()
        for b in self._batches([self.training[i] for i in order]):
            yield partial(training._loss, model, b, self.r)

    def validate(self, model: Ranker) -> float:
        return math.fsum(float(training._loss(model, b, self.r)) * b.mask.shape[0] for b in self.validation) / len(self.chosen)


def timed(out: dict[str, Any], name: str, work: Callable[[], Any]) -> Any:
    start = time.perf_counter()
    cpu, got = time.process_time(), work()
    out[name] = {"seconds": round(time.perf_counter() - start, 3), "cpuSeconds": round(time.process_time() - cpu, 3), "peakMb": round(peak_mb(), 1)}
    return got


def epoch_digest(order: Iterable[str]) -> str:
    return hashlib.sha256("\n".join(order).encode()).hexdigest()


def whole(root: Path, way: str) -> dict[str, Any]:
    """Every part of an epoch without a step: read, scale, forward and backward, validate, write a checkpoint."""
    r = recipe()
    out: dict[str, Any] = {}
    out["start"] = {"peakMb": round(peak_mb(), 1)}
    if way == "read-ahead":
        stream.ahead = partial(stream.ahead, depth=2)
    data: Any = timed(out, "read", lambda: Before(root, r) if way == "before" else training._Data.read(root, r))
    model = timed(out, "scale", data.model)
    start = copy_state(model)

    def passes() -> list[float]:
        return [backward(model, compute(), r.clip) for compute in data.epoch(model, 0)]

    norms = timed(out, "epoch", passes)
    with torch.no_grad():
        loss = timed(out, "validation", lambda: data.validate(model))
    assert checkpoint.state_digest(start) == checkpoint.state_digest(copy_state(model))
    with tempfile.TemporaryDirectory() as where:
        timed(out, "checkpoint", lambda: checkpoint.save(
            Path(where) / "c", "initial", start, r, code_revision="c" * 40, manifest_sha256="d" * 64, grant=None, progress=Progress(),
            optimizer=make_optimizer(model, r)))  # fmt: skip
    out.update(way=way, steps=len(norms), validationLoss=loss, gradientNorms=hashlib.sha256(repr(norms).encode()).hexdigest())
    out["scaleSha256"] = checkpoint.state_digest({k: v for k, v in start.items() if k.endswith(("_mean", "_scale"))})
    if way != "before":
        out["indexBytes"] = data.training.index_bytes + data.validation.index_bytes
    return out


def order(root: Path) -> dict[str, Any]:
    """The names of the samples in the order in which the first epoch reads them."""
    data = training._Data.read(root, recipe())
    rows = torch.randperm(len(data.training), generator=torch.Generator().manual_seed(recipe().seed * 10_007)).tolist()
    names = [s.id for i in range(0, len(rows), 32) for s, _ in data.training.read(rows[i : i + 32])]
    return {"consumed": len(names), "once": len(set(names)) == len(names), "sha256": epoch_digest(names)}


def loss(places: int, budget: int) -> dict[str, Any]:
    """One loss with its gradient, for lists of random numbers."""
    lists = 32
    g = torch.Generator().manual_seed(1)
    s = torch.randn(lists, places, generator=g).requires_grad_()
    grades, mask = torch.randint(0, 4, (lists, places), generator=g), torch.ones(lists, places, dtype=torch.bool)
    before, start = peak_mb(), time.perf_counter()
    value = pairwise_logistic(s, grades, mask, budget)
    value.backward()  # type: ignore[no-untyped-call]
    return {"places": places, "inParts": budget < 2**60, "tableMb": round(table_bytes(lists, places, places, torch.float32) / 2**20, 1),
            "seconds": round(time.perf_counter() - start, 3), "addedMb": round(peak_mb() - before, 1), "loss": float(value)}  # fmt: skip


def alone(*arguments: str) -> Any:
    """In a process of its own."""
    done = subprocess.run([sys.executable, "-m", __spec__.name, *arguments], capture_output=True, text=True, check=False)
    assert done.returncode == 0, done.stderr[-2000:]
    return json.loads(done.stdout)


def main() -> None:
    p = argparse.ArgumentParser()
    p.add_argument("--part", nargs="*")
    p.add_argument("--check", action="store_true", help="fail when a ceiling is broken")
    args = p.parse_args()
    if args.part:
        resource.setrlimit(resource.RLIMIT_DATA, (HOST_MB * 2**20, HOST_MB * 2**20))
        name, *rest = args.part
        part: Any = {"whole": lambda: whole(Path(rest[0]), rest[1]), "order": lambda: order(Path(rest[0])),
                     "loss": lambda: loss(int(rest[0]), int(rest[1]))}[name]  # fmt: skip
        print(json.dumps(part()))
        assert threading.active_count() == 1
        return
    out: dict[str, Any] = {"schema": "scenographist-model.streaming-bench/v1", "data": "synthetic", "trained": False, "environment": environment(),
                           "listsAtScale1": LISTS, "ceilingMb": CEILING_MB, "scales": {}, "loss": []}  # fmt: skip
    with tempfile.TemporaryDirectory() as folder:
        for scale in SCALES:
            root = Path(folder) / str(scale)
            write(root, LISTS * scale)
            own = {way: alone("--part", "whole", str(root), way) for way in ("before", "read-ahead", "streamed")}
            out["scales"][str(scale)] = {**own, "order": alone("--part", "order", str(root))}
            same = {(w["steps"], w["gradientNorms"], w["validationLoss"], w["scaleSha256"]) for w in own.values() if w["way"] != "before"}
            assert len(same) == 1
    for places in (64, 512, 2048):
        for budget in (2**62, 64 * 2**20):
            out["loss"].append(alone("--part", "loss", str(places), str(budget)))
    peaks = [out["scales"][str(s)]["streamed"]["checkpoint"]["peakMb"] for s in SCALES]
    out["addedByTenfoldMb"] = [round(b - a, 1) for a, b in zip(peaks, peaks[1:], strict=False)]
    out["withinCeiling"] = max(out["addedByTenfoldMb"]) <= CEILING_MB
    print(json.dumps(out, indent=1))
    assert out["withinCeiling"] or not args.check


if __name__ == "__main__":
    main()
