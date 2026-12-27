"""The training entry point, and a rehearsal that runs all of it except the step that changes a weight."""

import contextlib
import math
import os
import re
import shutil
from collections.abc import Callable, Iterator
from dataclasses import dataclass, field, replace
from pathlib import Path
from typing import Any

import torch
from torch import Tensor

from ..canonical import Json
from ..data.files import Purpose, read_manifest, read_split
from ..data.schema import Labels, Sample
from ..errors import Refusal, need
from ..runtime.tensors import deterministic
from . import checkpoint
from .batch import Batch, labelled
from .config import Recipe, read_recipe
from .grant import Grant, Request, Verifier, no_authority, permitted
from .loop import Outcome, Progress, backward, copy_state, fit, make_optimizer
from .loss import LOSSES
from .model import Ranker, build, parameters, weights

_PURPOSES: tuple[Purpose, ...] = ("training", "selection")


def useful(pairs: list[tuple[Sample, Labels]]) -> list[tuple[Sample, Labels]]:
    """Lists that have an answer. The others are for the gate, and hold no preference to learn."""
    return [(s, own) for s, own in pairs if own.expected == "rank"]


def _batches(pairs: list[tuple[Sample, Labels]], size: int) -> list[Batch]:
    return [labelled([(s.task, own) for s, own in pairs[i : i + size]]) for i in range(0, len(pairs), size)]


def _loss(model: Ranker, batch: Batch, recipe: Recipe) -> Tensor:
    return LOSSES[recipe.loss](model(batch), batch.grades, batch.mask)


@dataclass(slots=True)
class _Data:
    training: list[tuple[Sample, Labels]]
    validation: list[Batch]
    recipe: Recipe
    counts: dict[str, int] = field(default_factory=dict)

    @classmethod
    def read(cls, root: Path, recipe: Recipe, manifest_sha256: str | None = None) -> "_Data":
        """Two splits. The test split is not named here, and `read_split` would not give it for these purposes."""
        training, validation = (useful(read_split(root, p, manifest_sha256)) for p in _PURPOSES)
        need(training and validation, "DATASET_INCOMPLETE", "a split has nothing to learn from")
        both = {s.family for s, _ in training} & {s.family for s, _ in validation}
        need(not both, "SPLIT_LEAK", "a family is in training and in validation")
        return cls(training, _batches(validation, recipe.batch), recipe, {"training": len(training), "validation": len(validation)})

    def model(self) -> Ranker:
        """Random weights from the seed, and the scale of the features from the training split alone."""
        model = build(self.recipe.architecture, self.recipe.seed)
        model.fit_scale(_batches(self.training, self.recipe.batch))
        return model

    @property
    def steps(self) -> int:
        return math.ceil(len(self.training) / self.recipe.batch)

    def epoch(self, model: Ranker, number: int) -> Iterator[Callable[[], Tensor]]:
        """In an order that depends on the seed and the number of the epoch only, so a stopped run can go on."""
        order = torch.randperm(len(self.training), generator=torch.Generator().manual_seed(self.recipe.seed * 10_007 + number)).tolist()
        for batch in _batches([self.training[i] for i in order], self.recipe.batch):
            yield lambda batch=batch: _loss(model, batch, self.recipe)  # type: ignore[misc]

    def validate(self, model: Ranker) -> float:
        return math.fsum(float(_loss(model, b, self.recipe)) * b.mask.shape[0] for b in self.validation) / self.counts["validation"]


def rehearse(root: Path, recipe: Recipe) -> dict[str, Json]:
    """One epoch of real forward and backward passes on random weights. No optimizer exists, so nothing is learned."""
    with deterministic(recipe.seed):
        data = _Data.read(root, recipe)
        model = data.model()
        before = checkpoint.state_digest(copy_state(model))
        losses, norms = [], []
        for compute in data.epoch(model, 0):
            loss = compute()
            norms.append(backward(model, loss, recipe.clip))
            losses.append(float(loss.detach()))
        with torch.no_grad():
            validation = data.validate(model)
        after = checkpoint.state_digest(copy_state(model))
    need(before == after, "REHEARSAL_BROKEN", "a weight changed")
    return {
        "kind": "rehearsal", "trained": False, "weightsUnchanged": True, "architecture": recipe.architecture, "parameters": parameters(model),
        "recipeSha256": recipe.digest(), "lists": dict(data.counts), "steps": len(losses),
        "trainingLoss": math.fsum(losses) / len(losses), "validationLoss": validation, "largestGradientNorm": max(norms),
    }  # fmt: skip


def request_for(root: Path, recipe: Recipe, code_revision: str, resume_sha256: str | None = None) -> Request:
    """What has to be permitted for this run on this data by this code."""
    need(re.fullmatch(r"[0-9a-f]{40}", code_revision), "CONFIG_REFUSED", "the full revision of the code")
    return Request(recipe.digest(), read_manifest(root)["sha256"], code_revision, checkpoint.code_digest(), resume_sha256)


def train(
    root: Path, out: Path, recipe: Recipe, code_revision: str, *, verifier: Verifier = no_authority,
    resume: Path | None = None, resume_sha256: str | None = None, cancelled: Callable[[], bool] = lambda: False,
) -> Outcome:  # fmt: skip
    """Asks for permission before it reads one label, before every step, and before any folder of weights appears.

    A withdrawal comes before everything else and removes the weights of this run. A cancelled run keeps its paused
    epochs, gives no finished ranker, and returns no weights. Only a run that ended by its own limits is finished.

    `resume_sha256` is the digest of the paused manifest. The permission names it too.
    """
    need((resume is None) == (resume_sha256 is None), "RESUME_REFUSED", "a paused run and its digest go together")
    request = request_for(root, recipe, code_revision, resume_sha256)
    grant = permitted(request, verifier)
    with deterministic(recipe.seed):
        data = _Data.read(root, recipe, request.manifest_sha256)
        model = data.model()
        optimizer = make_optimizer(model, recipe)
        progress, best = Progress(), None
        if resume:
            progress, best = restore(resume, model, optimizer, request)
            need(progress.step == progress.epoch * data.steps, "RESUME_REFUSED", "its steps do not fit its epochs")
        with _alone(out):
            return _learn(_Run(out, recipe, request, verifier, grant, cancelled), data, model, optimizer, (progress, best))


#: Where to begin, and the best weights until then.
type _Start = tuple[Progress, dict[str, Tensor] | None]


@dataclass(slots=True)
class _Run:
    out: Path
    recipe: Recipe
    request: Request
    verifier: Verifier
    grant: Grant
    cancelled: Callable[[], bool]
    #: Folders that this run made. No other is ever removed.
    written: list[Path] = field(default_factory=list)

    def allowed(self) -> None:
        permitted(self.request, self.verifier)

    def not_cancelled(self) -> None:
        self.allowed()
        need(not self.cancelled(), "CANCELLED", "the run was cancelled before its result was written")


@contextlib.contextmanager
def _alone(out: Path) -> Iterator[None]:
    """One run in a folder at a time. What a killed run left half written goes."""
    try:
        import fcntl  # noqa: PLC0415 - not on Windows
    except ImportError as error:
        raise Refusal("PLATFORM_REFUSED", "training needs file locks of Linux or macOS") from error
    out.mkdir(parents=True, exist_ok=True)
    handle = os.open(out, os.O_RDONLY)
    try:
        try:
            fcntl.flock(handle, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except OSError as error:
            raise Refusal("RUN_BUSY", "another run is writing there") from error
        need(not (out / "best").exists(), "ARTIFACT_EXISTS", "a finished ranker is there already")
        for left in out.glob(f"{checkpoint.STAGING}*"):
            shutil.rmtree(left)
        yield
    finally:
        os.close(handle)


def _learn(run: _Run, data: _Data, model: Ranker, optimizer: torch.optim.AdamW, start: _Start) -> Outcome:
    about: Any = {"code_revision": run.request.code_revision, "manifest_sha256": run.request.manifest_sha256, "grant": run.grant.reference}
    recipe, written = run.recipe, run.written

    def keep(at: Progress, state: dict[str, Tensor]) -> None:
        where = run.out / f"epoch-{at.epoch:04d}"
        now = copy_state(model)
        checkpoint.save(where, "paused", state, recipe, progress=at, optimizer=optimizer, current=now, before_publish=run.allowed, **about)
        written.append(where)
        # Going on needs the last one only. The one before stays, in case the disk failed.
        for old in written[:-2]:
            shutil.rmtree(old)
        del written[:-2]

    def batches(epoch: int) -> Iterator[Callable[[], Tensor]]:
        for compute in data.epoch(model, epoch):
            run.allowed()
            yield compute

    def learn() -> Outcome:
        return fit(
            model, batches, lambda: data.validate(model), recipe, steps_per_epoch=data.steps, optimizer=optimizer,
            progress=start[0], best_state=start[1], after_epoch=keep, cancelled=run.cancelled,
        )  # fmt: skip

    outcome = _until_refused(written, learn)
    need(outcome.progress.best_epoch >= 0, "NOTHING_LEARNED", f"the run ended ({outcome.stop}) before one epoch was finished")
    if outcome.stop == "cancelled":
        _until_refused(written, run.allowed)
        return replace(outcome, state={})
    started = weights(build(recipe.architecture, recipe.seed))
    moved = checkpoint.state_digest({k: outcome.state[k] for k in started}) != checkpoint.state_digest(started)
    need(moved, "NOTHING_LEARNED", "the best weights are the ones it started with")

    def finish() -> None:
        checkpoint.save(run.out / "best", "trained", outcome.state, recipe, progress=outcome.progress, before_publish=run.not_cancelled, **about)

    try:
        _until_refused(written, finish)
    except Refusal as refusal:
        if refusal.code != "CANCELLED":
            raise
        return replace(outcome, stop="cancelled", state={})
    return outcome


def _until_refused[T](written: list[Path], work: Callable[[], T]) -> T:
    """What was learned under a permission goes when the permission goes. Only folders of this run are removed."""
    try:
        return work()
    except Refusal as refusal:
        if refusal.code == "TRAINING_NOT_AUTHORIZED":
            for where in written:
                shutil.rmtree(where)
        raise


def restore(directory: Path, model: torch.nn.Module, optimizer: torch.optim.AdamW, request: Request) -> tuple[Progress, dict[str, Tensor]]:
    """Goes on where a run stopped, with the same recipe, data and code only."""
    m = checkpoint.read_manifest(directory)
    need(m["sha256"] == request.resume_sha256, "RESUME_REFUSED", "not the paused run that was permitted")
    need(m["kind"] == "paused", "RESUME_REFUSED", "not a run that can go on")
    same = (read_recipe(m["recipe"]).digest(), m["dataManifestSha256"], m["codeRevision"], m["codeSha256"])
    need(
        same == (request.recipe_sha256, request.manifest_sha256, request.code_revision, request.code_sha256),
        "RESUME_REFUSED",
        "another recipe, data set or code",
    )
    model.load_state_dict(checkpoint.read_tensors(directory, m, "current"))
    checkpoint.load_optimizer(optimizer, checkpoint.read_tensors(directory, m, "optimizer"))
    p = m["progress"]
    at = Progress(p["epoch"], p["step"], math.inf if p["best"] is None else p["best"], p["bestEpoch"], p["seconds"])
    return at, checkpoint.read_tensors(directory, m, "weights")
