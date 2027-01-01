"""The training entry point, and a rehearsal that runs all of it except the step that changes a weight."""

import contextlib
import math
import os
import re
import shutil
import time
from collections.abc import Callable, Iterable, Iterator, Sequence
from dataclasses import dataclass, field, replace
from pathlib import Path
from typing import Any, Protocol

import torch
from torch import Tensor

from ..canonical import Json, digest_of
from ..data.files import read_manifest
from ..data.schema import Labels, Sample
from ..data.stream import nothing, prefetched, rows
from ..errors import Refusal, need
from ..runtime.tensors import deterministic
from . import checkpoint, lifecycle
from .attempt_budget import Attempt, reserve
from .authority import request_json
from .batch import NOBODY_SAID, Batch, labelled
from .config import Recipe, read_recipe
from .grant import Grant, Request, Verifier, no_authority, permitted
from .loop import Outcome, Progress, Stop, backward, copy_state, fit, make_optimizer
from .loss import LOSSES
from .model import Ranker, build, parameters, weights
from .spool import Spool

#: Batches that are read ahead. It changes neither their order nor a number.
AHEAD = 2


def useful(pairs: Iterable[tuple[Sample, Labels]]) -> Iterator[Batch]:
    """Lists that have an answer. The others are for the gate, and hold no preference to learn."""
    return (labelled([(s.task, own)]) for s, own in pairs if own.expected == "rank")


def _loss(model: Ranker, batch: Batch, recipe: Recipe) -> Tensor:
    # What nobody judged is scored and takes no part in a comparison.
    return LOSSES[recipe.loss](model(batch), batch.grades, batch.mask & (batch.grades > NOBODY_SAID))


@dataclass(slots=True)
class _Data:
    """The two splits that a run may see. A batch exists only while it is used or waits as one of the next few."""

    training: Spool
    validation: Spool
    recipe: Recipe
    ahead: int = AHEAD

    @classmethod
    @contextlib.contextmanager
    def read(
        cls, root: Path, recipe: Recipe, manifest_sha256: str | None = None, guard: Callable[[], None] = nothing, ahead: int = AHEAD
    ) -> Iterator["_Data"]:
        """Two splits. The test split is not named here, and `rows` would not give it for these purposes."""
        manifest = read_manifest(root)
        need(manifest_sha256 in (None, manifest["sha256"]), "DATASET_CHANGED", "not the data set that was named")
        families = [{e["family"] for e in manifest["entries"] if e["split"] == name} for name in ("train", "validation")]
        need(not families[0] & families[1], "SPLIT_LEAK", "a family is in training and in validation")
        with Spool(guard) as training, Spool(guard) as validation:
            training.fill(useful(rows(root, "training", manifest, guard)))
            validation.fill(useful(rows(root, "selection", manifest, guard)))
            del manifest, families
            need(len(training) and len(validation), "DATASET_INCOMPLETE", "a split has nothing to learn from")
            yield cls(training, validation, recipe, ahead)

    def _batches(self, lists: Spool, order: Sequence[int] | Tensor) -> Iterator[Batch]:
        size = self.recipe.batch
        return prefetched((lists.read([int(i) for i in order[at : at + size]]) for at in range(0, len(order), size)), self.ahead)

    @property
    def counts(self) -> dict[str, int]:
        return {"training": len(self.training), "validation": len(self.validation)}

    def model(self) -> Ranker:
        """Random weights from the seed, and the scale of the features from the training split alone."""
        model = build(self.recipe.architecture, self.recipe.seed)
        model.fit_scale(self._batches(self.training, range(len(self.training))))
        return model

    @property
    def steps(self) -> int:
        return math.ceil(len(self.training) / self.recipe.batch)

    def order(self, number: int) -> Tensor:
        """Depends on the seed and the number of the epoch only, so a stopped run can go on."""
        return torch.randperm(len(self.training), generator=torch.Generator().manual_seed(self.recipe.seed * 10_007 + number))

    def epoch(self, model: Ranker, number: int, skip: int = 0) -> Iterator[Callable[[], Tensor]]:
        """The losses of one epoch, without the first `skip` batches. Those are not read either."""
        need(0 <= skip <= self.steps, "RESUME_REFUSED", "an epoch has fewer batches")
        for batch in self._batches(self.training, self.order(number)[skip * self.recipe.batch :]):
            yield lambda batch=batch: _loss(model, batch, self.recipe)  # type: ignore[misc]

    def validate(self, model: Ranker) -> float:
        batches = self._batches(self.validation, range(len(self.validation)))
        return math.fsum(float(_loss(model, b, self.recipe)) * b.mask.shape[0] for b in batches) / len(self.validation)


def rehearse(root: Path, recipe: Recipe) -> dict[str, Json]:
    """One epoch of real forward and backward passes on random weights. No optimizer exists, so nothing is learned."""
    with deterministic(recipe.seed), _Data.read(root, recipe) as data:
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


def request_for(root: Path, recipe: Recipe, code_revision: str, resume_sha256: str | None = None, run: str = "run") -> Request:
    """What has to be permitted for this run on this data by this code."""
    need(re.fullmatch(r"[0-9a-f]{40}", code_revision), "CONFIG_REFUSED", "the full revision of the code")
    return Request(
        recipe.digest(), read_manifest(root)["sha256"], code_revision, checkpoint.code_digest(), resume_sha256, run=lifecycle.run_name(run)
    )


def _never() -> bool:
    return False


@dataclass(frozen=True, slots=True)
class Signals:
    """What an operator can ask of a run while it goes. A pause waits for the end of the epoch."""

    cancelled: Callable[[], bool] = _never
    paused: Callable[[], bool] = _never
    clock: Callable[[], float] = time.monotonic


def train(
    root: Path, out: Path, recipe: Recipe, code_revision: str, *, verifier: Verifier = no_authority,
    resume: Path | None = None, resume_sha256: str | None = None, signals: Signals = Signals(),
) -> Outcome:  # fmt: skip
    """Asks for permission before it reads one label, before every batch and step, and before any checkpoint appears.

    The name of `out` is the name of the run, and the permission has to name it. `resume_sha256` is the digest of the
    paused manifest, and the permission names it too. How a run ends is in `run_job`.
    """
    need((resume is None) == (resume_sha256 is None), "RESUME_REFUSED", "a paused run and its digest go together")
    request = request_for(root, recipe, code_revision, resume_sha256, out.name)
    grant = permitted(request, verifier)
    if resume:
        permitted_pause(resume, request)
    with reserve(grant, recipe.maxSeconds, recipe.maxSteps, signals.clock) as attempt, alone(out, resume), deterministic(recipe.seed):
        job = Job(out, recipe, request, verifier, grant, signals, attempt=attempt)
        job.allowed()
        try:
            # The authority's reservation is durable before labels, feature spools or paused tensors are opened.
            with _Data.read(root, recipe, request.manifest_sha256, job.may_read) as data:
                model = data.model()
                optimizer = make_optimizer(model, recipe)
                started, progress, best = weights(model), Progress(), None
                if resume:
                    job.may_read()
                    progress, best = restore(resume, model, optimizer, request)
                    need(progress.step == progress.epoch * data.steps, "RESUME_REFUSED", "its steps do not fit its epochs")
                    need(
                        progress.step <= attempt.previous_steps and progress.seconds <= attempt.previous_ms / 1000,
                        "ATTEMPT_RECORD",
                        "the checkpoint spent more than the authority recorded",
                    )
                progress.seconds = job.used()
                return run_job(job, data, Start(model, optimizer, started, progress, best))
        except Refusal as refusal:
            if refusal.code not in _NEVER_BEGAN:
                raise
            return _never_began(job, resume, refusal.code)
        finally:
            if job.last_pause is not None:
                where, digest = job.last_pause
                if where.is_dir():
                    attempt.next_parent = digest


_NEVER_BEGAN: dict[str, tuple[Stop, lifecycle.State]] = {"CANCELLED": ("cancelled", "cancelled"), "OUT_OF_TIME": ("seconds", "timed-out")}


def _never_began(job: "Job", resume: Path | None, code: str) -> Outcome:
    stop, state = _NEVER_BEGAN[code]
    p = checkpoint.read_manifest(resume)["progress"] if resume else {"epoch": 0, "step": 0}
    record = _record(job)
    record.add("running", p["epoch"], p["step"])
    record.add(state, p["epoch"], p["step"], reason=code)
    return Outcome(stop, Progress(p["epoch"], p["step"], seconds=job.used()), (), {})


class Work(Protocol):
    """What a job goes through. The tests give it four points of a line."""

    @property
    def steps(self) -> int: ...

    def epoch(self, model: Any, number: int) -> Iterable[Callable[[], Tensor]]: ...

    def validate(self, model: Any) -> float: ...


@dataclass(frozen=True, slots=True)
class Start:
    """Where a job begins: at random weights, or where a paused one stopped."""

    model: Any
    optimizer: torch.optim.AdamW
    #: The weights before any step.
    untrained: dict[str, Tensor]
    progress: Progress = field(default_factory=Progress)
    best: dict[str, Tensor] | None = None


@dataclass(slots=True)
class Job:
    out: Path
    recipe: Recipe
    request: Request
    verifier: Verifier
    grant: Grant
    signals: Signals = field(default_factory=Signals)
    #: Folders that this job made. No other is ever removed.
    written: list[Path] = field(default_factory=list)
    attempt: Attempt | None = None
    last_pause: tuple[Path, str] | None = None
    began: float = field(init=False)

    def __post_init__(self) -> None:
        self.began = self.signals.clock()

    def used(self) -> float:
        return self.attempt.used() if self.attempt else self.signals.clock() - self.began

    def allowed(self) -> None:
        found = permitted(self.request, self.verifier)
        need(found == self.grant, "TRAINING_NOT_AUTHORIZED", "the grant changed during the attempt")

    def not_cancelled(self) -> None:
        self.allowed()
        need(not self.signals.cancelled(), "CANCELLED", "the run was cancelled before its result was written")

    def may_publish(self) -> None:
        self.not_cancelled()
        need(self.used() < self.recipe.maxSeconds, "OUT_OF_TIME", "the publication exceeded the time budget")

    def may_read(self) -> None:
        """Before every read of the data, also when it is read ahead."""
        self.allowed()
        need(not self.signals.cancelled(), "CANCELLED", "the run was cancelled, so no more data is read")
        need(self.used() < self.recipe.maxSeconds, "OUT_OF_TIME", "the permitted seconds went into reading")

    def before_step(self) -> None:
        self.not_cancelled()
        if self.attempt:
            self.attempt.charge_step()


def _best_digest(out: Path) -> str | None:
    """Of a finished ranker that is whole. A damaged one is none."""
    try:
        manifest = checkpoint.read_manifest(out / "best")
        checkpoint.read_tensors(out / "best", manifest, "weights")
    except Refusal:
        return None
    return str(manifest["sha256"])


#: Settling needs no permission: it writes down what already happened.
_NOBODY = "none"


@contextlib.contextmanager
def alone(out: Path, resume: Path | None = None) -> Iterator[None]:
    """One run in a folder at a time, and one run in a folder ever. What a killed run left half written goes."""
    try:
        import fcntl  # noqa: PLC0415 - not on Windows
    except ImportError as error:
        raise Refusal("PLATFORM_REFUSED", "training needs file locks of Linux or macOS") from error
    made = not out.exists()
    out.mkdir(parents=True, exist_ok=True)
    handle = os.open(out, os.O_RDONLY)
    try:
        try:
            fcntl.flock(handle, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except OSError as error:
            raise Refusal("RUN_BUSY", "another run is writing there") from error
        for left in out.glob(f"{checkpoint.STAGING}*"):
            shutil.rmtree(left)
        _free(out, resume)
        yield
    finally:
        if made:
            # Refused before it began, so nothing is in it.
            with contextlib.suppress(OSError):
                out.rmdir()
        os.close(handle)


def _free(out: Path, resume: Path | None) -> None:
    """Whether a run may begin or go on in this folder."""
    lines = lifecycle.history(out)
    epochs = sorted(p for p in out.glob("epoch-*"))
    if lines:
        previous = lines[-1]
        if previous.state == "publishing":
            _discard_best(out, previous.checkpoint)
        last = lifecycle.Record(out, previous.run, _NOBODY, _NOBODY).settle()
        need(last and last.state in lifecycle.CAN_GO_ON, "RUN_ENDED", f"this run is {last.state if last else 'unknown'}")
        need(
            resume and epochs and resume.resolve() == epochs[-1].resolve(), "RUN_ENDED",
            "it goes on from its last paused epoch only. Another run needs another folder",
        )  # fmt: skip
    else:
        need(not epochs and not (out / "best").exists(), "ARTIFACT_EXISTS", "checkpoints without a record are there already")


def _record(job: Job) -> lifecycle.Record:
    record = lifecycle.Record(job.out, job.request.run, digest_of(request_json(job.request)), job.grant.reference)
    record.used = lambda: math.ceil(job.used() * 1000)
    return record


def run_job(job: Job, data: Work, start: Start) -> Outcome:
    """Runs to one of six ends and records each change of state.

    A withdrawal comes before everything else and removes the checkpoints of this job. Cancelling, running out of time,
    a fault and a pause keep the last two paused epochs and give no ranker. Only a run that got to its own end does.
    The outcome holds weights only then.
    """
    record = _record(job)
    record.add("running", start.progress.epoch, start.progress.step)
    try:
        outcome = _to_the_end(job, record, data, start)
    except BaseException as error:
        _end(job, record, error)
        raise
    return outcome


def _end(job: Job, record: lifecycle.Record, error: BaseException) -> None:
    """Writes down why a job stopped. A withdrawal counts also when something else failed first."""
    last = record.last
    at = (last.epoch, last.step) if last else (0, 0)
    if last and last.state == "finished":
        return
    if last and last.state == "publishing":
        _discard_best(job.out, last.checkpoint)
    code = error.code if isinstance(error, Refusal) else type(error).__name__
    try:
        job.allowed()
        revoked = code == "TRAINING_NOT_AUTHORIZED"
    except Exception:
        revoked = True
    if revoked:
        for where in job.written:
            shutil.rmtree(where, ignore_errors=True)
        record.add("revoked", *at, reason="TRAINING_NOT_AUTHORIZED")
    elif code == "CANCELLED" or job.signals.cancelled():
        record.add("cancelled", *at, reason=code)
    elif code == "OUT_OF_TIME":
        record.add("timed-out", *at, reason=code)
    else:
        record.add("failed", *at, reason=code)


def _discard_best(out: Path, expected: str | None) -> None:
    if expected is not None and _best_digest(out) == expected:
        shutil.rmtree(out / "best")


_ENDS_EARLY: dict[str, lifecycle.State] = {"cancelled": "cancelled", "seconds": "timed-out", "paused": "paused"}


def _to_the_end(job: Job, record: lifecycle.Record, data: Work, start: Start) -> Outcome:
    request, recipe, written = job.request, job.recipe, job.written
    about: Any = {"code_revision": request.code_revision, "manifest_sha256": request.manifest_sha256, "grant": job.grant.reference}
    model, optimizer = start.model, start.optimizer

    def keep(at: Progress, state: dict[str, Tensor]) -> None:
        where = job.out / f"epoch-{at.epoch:04d}"
        now = copy_state(model)
        need(not where.exists(), "ARTIFACT_EXISTS", f"{where.name} is already there")
        # Before it is written: a fault right after it got its name would else leave it behind when the permission goes.
        written.append(where)
        m = checkpoint.save(
            where, "paused", state, recipe, progress=at, optimizer=optimizer, current=now, before_publish=lambda _: job.allowed(), **about
        )  # fmt: skip
        job.allowed()
        record.add("saved", at.epoch, at.step, str(m["sha256"]))
        job.last_pause = where, str(m["sha256"])
        # Going on needs the last one only. The one before stays, in case the disk failed.
        for old in written[:-2]:
            shutil.rmtree(old)
        del written[:-2]

    outcome = fit(
        model, lambda n: data.epoch(model, n), lambda: data.validate(model), recipe, steps_per_epoch=data.steps, optimizer=optimizer,
        progress=start.progress, best_state=start.best, after_epoch=keep, cancelled=job.signals.cancelled, paused=job.signals.paused, 
        guard=job.allowed, clock=job.used if job.attempt else job.signals.clock, before_step=job.before_step,
    )  # fmt: skip
    at = outcome.progress
    job.allowed()
    early = _ENDS_EARLY.get(outcome.stop)
    if early:
        record.add(early, at.epoch, at.step)
        return replace(outcome, state={})
    need(at.best_epoch >= 0, "NOTHING_LEARNED", f"the run ended ({outcome.stop}) before one epoch was finished")
    moved = checkpoint.state_digest({k: outcome.state[k] for k in start.untrained}) != checkpoint.state_digest(start.untrained)
    need(moved, "NOTHING_LEARNED", "the best weights are the ones it started with")

    def decide(sha256: str) -> None:
        need(checkpoint.code_digest() == request.code_sha256, "CODE_CHANGED", "the code is not the one that was permitted any more")
        record.add("publishing", at.epoch, at.step, sha256)
        # The last word, after everything that takes time.
        job.may_publish()

    try:
        m = checkpoint.save(job.out / "best", "trained", outcome.state, recipe, progress=at, before_publish=decide, **about)
        # Renaming the files stages a complete artifact. Only the terminal record makes it scoreable.
        job.may_publish()
        if job.attempt is not None:
            job.attempt.finished = True
            job.attempt.settle()
            job.may_publish()
    except Refusal as refusal:
        if refusal.code not in _NEVER_BEGAN:
            raise
        if record.last is not None and record.last.state == "publishing":
            _discard_best(job.out, record.last.checkpoint)
        stop, state = _NEVER_BEGAN[refusal.code]
        record.add(state, at.epoch, at.step)
        return replace(outcome, stop=stop, state={})
    record.add("finished", at.epoch, at.step, str(m["sha256"]))
    return outcome


def permitted_pause(directory: Path, request: Request) -> dict[str, Any]:
    """The paused run that the permission names, with the same recipe, data and code. Reads no label and no weight."""
    m = checkpoint.read_manifest(directory)
    need(m["sha256"] == request.resume_sha256, "RESUME_REFUSED", "not the paused run that was permitted")
    need(m["kind"] == "paused", "RESUME_REFUSED", "not a run that can go on")
    same = (read_recipe(m["recipe"]).digest(), m["dataManifestSha256"], m["codeRevision"], m["codeSha256"])
    need(
        same == (request.recipe_sha256, request.manifest_sha256, request.code_revision, request.code_sha256),
        "RESUME_REFUSED",
        "another recipe, data set or code",
    )
    return m


def restore(directory: Path, model: torch.nn.Module, optimizer: torch.optim.AdamW, request: Request) -> tuple[Progress, dict[str, Tensor]]:
    """Goes on where a run stopped."""
    m = permitted_pause(directory, request)
    current, state, best = (checkpoint.read_tensors(directory, m, k) for k in ("current", "optimizer", "weights"))
    # Everything is read and checked before the first of it counts.
    model.load_state_dict(current)
    checkpoint.load_optimizer(optimizer, state)
    p = m["progress"]
    return Progress(p["epoch"], p["step"], math.inf if p["best"] is None else p["best"], p["bestEpoch"], p["seconds"]), best
