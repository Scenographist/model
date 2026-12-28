"""What reading and measuring costs, row by row and all at once. Nothing is trained: no optimizer exists here.

The rows are copies of the frozen synthetic set under other names. Copies teach nothing, and here they only have to
take time and memory. Every measurement runs in a process of its own, because a peak never goes down.
"""

import contextlib
import hashlib
import json
import math
import subprocess
import sys
import tempfile
import time
from collections.abc import Callable, Iterable
from dataclasses import replace
from functools import partial
from itertools import islice
from pathlib import Path
from typing import Any, Literal

import torch
from torch import Tensor

from ..canonical import Json, canonical, digest_of
from ..data import files
from ..data.files import frozen, read_split
from ..data.schema import Labels, Sample, sample_digest
from ..data.splits import MANIFEST_SCHEMA
from ..errors import Refusal, need
from ..runtime.tensors import deterministic, environment
from . import checkpoint
from .batch import Batch, labelled
from .config import Recipe, read_recipe
from .loop import backward, copy_state
from .loss import pairwise_dense, pairwise_logistic
from .model import Ranker, build
from .train import _Data, _loss

type Mode = Literal["eager", "streamed"]
#: Batches of forward and backward passes that are timed. All rows are read and measured before that.
STEPS = 24
#: A process that needs more is stopped, and the result says so.
HOST_BYTES = 6 * 1024**3
HOST_SECONDS = 420


def scaled(out: Path, times: int) -> str:
    """The frozen training and validation rows, `times` times. Written row by row. Gives the digest of its manifest."""
    samples, labels, manifest = frozen()
    entries: Any = manifest["entries"]
    split = {e["id"]: e["split"] for e in entries}
    out.mkdir(parents=True)
    rows: list[Json] = []
    for name in ("train", "validation"):
        own = [s for s in samples if split[s.id] == name]
        with (out / f"samples-{name}.jsonl").open("x") as a, (out / f"labels-{name}.jsonl").open("x") as b:
            for n in range(times):
                for s in own:
                    copy = replace(s, id=f"{s.id}.{n}", family=f"{s.family}.{n}")
                    label = replace(labels[s.id], sample=copy.id, sample_sha256=sample_digest(copy))
                    a.write(canonical(copy.to_json()) + "\n")
                    b.write(canonical(label.to_json()) + "\n")
                    rows.append({
                        "id": copy.id, "family": copy.family, "split": name, "sampleSha256": label.sample_sha256,
                        "labelsSha256": digest_of(label.to_json()),
                    })  # fmt: skip
    body: dict[str, Json] = {"schema": MANIFEST_SCHEMA, "synthetic": True, "copies": times, "entries": rows}
    (out / "manifest.json").write_text(canonical({**body, "sha256": digest_of(body)}))
    return digest_of(body)


# The way it was before issue 338, as the reference for numbers and for cost.


def eager_batches(pairs: list[tuple[Sample, Labels]], size: int) -> list[Batch]:
    return [labelled([(s.task, own) for s, own in pairs[i : i + size]]) for i in range(0, len(pairs), size)]


def eager_scale(model: Ranker, batches: list[Batch]) -> None:
    for name, parts in {"scene": [b.scene for b in batches], "candidate": [b.candidates[b.mask] for b in batches]}.items():
        rows = torch.cat(parts).to(torch.float64)
        spread = rows.std(0, correction=0)
        model.get_buffer(f"{name}_mean").copy_(rows.mean(0))
        model.get_buffer(f"{name}_scale").copy_(torch.where(spread > 1e-6, spread, torch.ones_like(spread)))


def eager_order(count: int, recipe: Recipe, number: int) -> list[int]:
    order: list[int] = torch.randperm(count, generator=torch.Generator().manual_seed(recipe.seed * 10_007 + number)).tolist()
    return order


def _memory(key: str) -> int | None:
    """Bytes from the kernel's own count for this process, or None where there is none."""
    try:
        line = next(row for row in Path("/proc/self/status").read_text().splitlines() if row.startswith(key))
    except (OSError, StopIteration):
        return None
    return int(line.split()[1]) * 1024


class _Stages:
    """Time, processor time and highest memory of each stage. The peak is set back in between, where the kernel can."""

    def __init__(self) -> None:
        self.found: dict[str, Json] = {}

    def __call__[T](self, name: str, work: Callable[[], T]) -> T:
        try:
            Path("/proc/self/clear_refs").write_text("5")
            apart = True
        except OSError:
            apart = False
        wall, cpu = time.perf_counter(), time.process_time()
        out = work()
        self.found[name] = {
            "seconds": time.perf_counter() - wall, "cpuSeconds": time.process_time() - cpu,
            "peakBytes": _memory("VmHWM") if apart else None, "bytesAfter": _memory("VmRSS"),
        }  # fmt: skip
        return out


def _batch_bytes(b: Batch) -> int:
    return sum(t.numel() * t.element_size() for t in (b.scene, b.candidates, b.mask, b.grades))


def once(root: Path, recipe: Recipe, mode: Mode, steps: int = STEPS) -> dict[str, Json]:
    """One process: reading, scale, `steps` passes with gradients, `steps` validation batches and one checkpoint."""
    stage = _Stages()

    def passes(model: Ranker, losses: Iterable[Callable[[], Tensor]]) -> list[float]:
        out = []
        for compute in islice(losses, steps):
            loss = compute()
            backward(model, loss, recipe.clip)
            out.append(float(loss.detach()))
        return out

    with deterministic(recipe.seed), tempfile.TemporaryDirectory() as scratch:
        begin = _memory("VmRSS")
        if mode == "eager":
            # Only so that the old way can be measured beyond the size at which it refuses.
            files.MAX_FILE_BYTES = max(files.MAX_FILE_BYTES, 1024**3)

            def read() -> tuple[list[tuple[Sample, Labels]], list[Batch]]:
                training, validation = ([p for p in read_split(root, name) if p[1].expected == "rank"] for name in ("training", "selection"))
                return training, eager_batches(validation, recipe.batch)

            training, validation = stage("read", read)
            model = build(recipe.architecture, recipe.seed)
            stage("scale", lambda: eager_scale(model, eager_batches(training, recipe.batch)))
            order = eager_order(len(training), recipe, 0)
            some = [training[i] for i in order[: steps * recipe.batch]]
            losses = stage("passes", lambda: passes(model, [lambda b=b: _loss(model, b, recipe) for b in eager_batches(some, recipe.batch)]))
            held: int | None = None
            disk = 0
            first = eager_batches(some[: recipe.batch], recipe.batch)[0]
            read_digest = _digest(eager_batches(some, recipe.batch))
            scores = stage("validation", lambda: _score(model, validation[:steps], recipe))
            count = len(training)
        else:
            with contextlib.ExitStack() as stack:
                data = stage("read", lambda: stack.enter_context(_Data.read(root, recipe)))
                count = len(data.training)
                model = stage("scale", data.model)
                losses = stage("passes", lambda: passes(model, data.epoch(model, 0)))
                scores = stage("validation", lambda: _score(model, data._batches(data.validation, range(len(data.validation))), recipe, steps))
                held = data.training.index_bytes + data.validation.index_bytes
                disk = data.training.disk_bytes + data.validation.disk_bytes
                order = [int(i) for i in data.order(0)]
                first = data.training.read(order[: recipe.batch])
                some_at = [order[at : at + recipe.batch] for at in range(0, min(len(order), steps * recipe.batch), recipe.batch)]
                read_digest = _digest(map(data.training.read, some_at))
        stage("checkpoint", lambda: checkpoint.save(
            Path(scratch) / "c", "initial", copy_state(model), recipe, code_revision="0" * 40, manifest_sha256="0" * 64, grant=None))  # fmt: skip
    return {
        "mode": mode, "lists": count, "atStartBytes": begin, "indexBytes": held, "spoolBytes": disk, "largestBatchBytes": _batch_bytes(first),
        "stages": stage.found, "batchesReadSha256": read_digest, "startingStateSha256": checkpoint.state_digest(copy_state(model)),
        "lossSum": math.fsum(losses), "validationSum": scores,
    }  # fmt: skip


def _digest(batches: Iterable[Batch]) -> str:
    """Of the numbers themselves, so another row or another order gives another digest."""
    whole = hashlib.sha256()
    for b in batches:
        for t in (b.scene, b.candidates, b.mask, b.grades):
            whole.update(repr((tuple(t.shape), str(t.dtype))).encode() + t.contiguous().numpy().tobytes())
    return whole.hexdigest()


def _score(model: Ranker, batches: Iterable[Batch], recipe: Recipe, steps: int = STEPS) -> float:
    with torch.no_grad():
        return math.fsum(float(_loss(model, b, recipe)) for b in islice(batches, steps))


def pairs(lists: int = 32, places: tuple[int, ...] = (16, 64, 256), budget: int = 2 * 1024 * 1024) -> list[Json]:
    """The loss over all pairs, at once and in tiles, with its slope."""
    out: list[Json] = []
    for n in places:
        g = torch.Generator().manual_seed(n)
        s, grades = torch.randn(lists, n, generator=g), torch.randint(0, 4, (lists, n), generator=g)
        mask = torch.rand(lists, n, generator=g) < 0.9
        row: dict[str, Json] = {"lists": lists, "places": n, "budgetBytes": budget}
        slopes = []
        for name, allowed in (("dense", None), ("tiled", budget)):
            loss = pairwise_dense if allowed is None else partial(pairwise_logistic, temporary_bytes=allowed)
            x = s.clone().requires_grad_()
            start = time.perf_counter()
            for _ in range(5):
                (slope,) = torch.autograd.grad(loss(x, grades, mask), x)
            row[f"{name}Ms"] = (time.perf_counter() - start) * 200
            slopes.append(slope)
        row["largestSlopeDifference"] = float((slopes[0] - slopes[1]).abs().max())
        out.append(row)
    return out


def bench(recipe: Recipe, scales: tuple[int, ...] = (1, 10), modes: tuple[Mode, ...] = ("eager", "streamed")) -> dict[str, Json]:
    """Each cell in its own process, one after the other, so that they do not share a processor."""
    need(all(1 <= s <= 100 for s in scales), "BUDGET_REFUSED", "1 to 100 times")
    runs: list[Json] = []
    with tempfile.TemporaryDirectory() as folder:
        where = Path(folder) / "recipe.json"
        where.write_text(canonical(recipe.to_json()))
        for scale in scales:
            root = Path(folder) / f"x{scale}"
            digest = scaled(root, scale)
            size = sum(p.stat().st_size for p in root.iterdir())
            for mode in modes:
                runs.append({"scale": scale, "manifestSha256": digest, "bytesOnDisk": size, **_apart(root, where, mode)})
    return {
        "kind": "arithmetic-only", "trained": False, "recipeSha256": recipe.digest(), "environment": dict(environment()),
        "steps": STEPS, "batch": recipe.batch, "hostBytes": HOST_BYTES, "runs": runs, "pairs": pairs(),
    }  # fmt: skip


_CAPPED = """
import resource, sys
from scenographist_ml.ranker.bench import _child
resource.setrlimit(resource.RLIMIT_DATA, ({0}, {0}))
_child(sys.argv[1:])
"""


def _apart(root: Path, recipe: Path, mode: Mode) -> dict[str, Json]:
    command = [sys.executable, "-c", _CAPPED.format(HOST_BYTES), str(root), str(recipe), mode]
    try:
        done = subprocess.run(command, capture_output=True, text=True, timeout=HOST_SECONDS, check=False)  # noqa: S603 - our own interpreter
    except subprocess.TimeoutExpired:
        return {"mode": mode, "stopped": f"over {HOST_SECONDS} seconds"}
    if done.returncode:
        return {"mode": mode, "stopped": (done.stderr.strip().splitlines() or ["no output"])[-1][:200]}
    out: dict[str, Json] = json.loads(done.stdout)
    return out


def _child(argv: list[str]) -> None:
    root, recipe, mode = argv
    if mode not in ("eager", "streamed"):
        raise Refusal("CONFIG_REFUSED", "eager or streamed")
    print(json.dumps(once(Path(root), read_recipe(json.loads(Path(recipe).read_text())), "eager" if mode == "eager" else "streamed")))
