"""Checkpoints, permissions and calibration. Every weight here is a random number, and the code says so."""

import json
import math
import shutil
from dataclasses import replace
from pathlib import Path
from typing import Any

import pytest
import torch

from scenographist_ml.canonical import digest_of, sha256_hex
from scenographist_ml.data.files import frozen, read_manifest, write_dataset
from scenographist_ml.data.generate import generate, sample_of
from scenographist_ml.data.labels import label
from scenographist_ml.data.schema import judge
from scenographist_ml.data.splits import build_manifest
from scenographist_ml.data.stream import rows
from scenographist_ml.errors import Refusal
from scenographist_ml.evaluation.compare import compare, run
from scenographist_ml.planner.baseline import plan, revision_of
from scenographist_ml.planner.score import wishes
from scenographist_ml.ranker import checkpoint, lifecycle
from scenographist_ml.ranker import train as training
from scenographist_ml.ranker.batch import inputs
from scenographist_ml.ranker.calibrate import best_temperature, choose_margin
from scenographist_ml.ranker.checkpoint import (
    code_digest,
    load_optimizer,
    load_ranker,
    optimizer_tensors,
    product_manifest,
    read_tensors,
    save,
    state_digest,
)
from scenographist_ml.ranker.checkpoint import read_manifest as read_checkpoint
from scenographist_ml.ranker.config import Recipe, read_recipe
from scenographist_ml.ranker.grant import Grant, Request, permitted
from scenographist_ml.ranker.loop import Outcome, Progress, copy_state, fit, make_optimizer
from scenographist_ml.ranker.model import build
from scenographist_ml.ranker.scorer import LearnedScorer, diagnose, open_scorer
from scenographist_ml.runtime.artifacts import write_new

from .helpers import random_batch

CONFIGS = Path(__file__).resolve().parents[2] / "configs"
CODE, DATA = "c" * 40, "d" * 64


def refused(code: str) -> Any:
    return pytest.raises(Refusal, match=f"^{code}:")


def recipe(name: str = "compact-set") -> Recipe:
    return read_recipe(json.loads((CONFIGS / f"{name}.v1.json").read_text()))


def start(where: Path, **more: Any) -> dict[str, Any]:
    r = recipe()
    return save(where, "initial", build(r.architecture, 1).state_dict(), r, code_revision=CODE, manifest_sha256=DATA, grant=None, **more)


@pytest.fixture(scope="module")
def data(tmp_path_factory: pytest.TempPathFactory) -> Path:
    root = tmp_path_factory.mktemp("data") / "set"
    samples = generate(12, 1, "ranker-tests")
    labels = {s.id: label(s) for s in samples}
    write_dataset(root, samples, labels, build_manifest(samples, labels, "ranker-tests"))
    return root


def test_both_recipes_read_and_the_first_is_the_products() -> None:
    linear = recipe("pairwise-linear")
    assert (linear.learningRate, linear.l2, linear.epochs, linear.seed) == (0.05, 0.01, 200, 7)
    assert linear.digest() != recipe().digest()


@pytest.mark.parametrize(("field", "value"), [
    ("epochs", 0), ("epochs", 2.0), ("epochs", True), ("learningRate", math.nan), ("learningRate", 5), ("loss", "mse"), ("architecture", "x"),
    ("features", "scene-cue-features/0"), ("status", "trained"), ("note", "x"), ("maxSeconds", 10**9),
])  # fmt: skip
def test_recipes_outside_the_bounds(field: str, value: object) -> None:
    with refused("CONFIG_REFUSED"):
        read_recipe({**recipe().to_json(), field: value})


def test_a_checkpoint_comes_back_exactly(tmp_path: Path) -> None:
    m = start(tmp_path / "a")
    again = start(tmp_path / "b")
    assert m == again and (tmp_path / "a/weights.safetensors").read_bytes() == (tmp_path / "b/weights.safetensors").read_bytes()
    model, manifest = load_ranker(tmp_path / "a", m["sha256"])
    assert state_digest(model.state_dict()) == state_digest(build("compact-set/1", 1).state_dict()) == m["files"]["weights"]["sha256"]
    assert manifest["kind"] == "initial" and manifest["grant"] is None and manifest["recipe"]["status"] == "specified-not-run"


def test_random_numbers_are_never_offered_as_a_model(tmp_path: Path) -> None:
    m = start(tmp_path / "a")
    with refused("NOT_TRAINED"):
        open_scorer(tmp_path / "a", m["sha256"])
    with refused("CHECKPOINT_REFUSED"):
        product_manifest(m, "1")
    r = recipe()
    state = build(r.architecture, 1).state_dict()
    with refused("CHECKPOINT_REFUSED"):
        save(tmp_path / "b", "trained", state, r, code_revision=CODE, manifest_sha256=DATA, grant=None)
    with refused("CHECKPOINT_REFUSED"):
        save(tmp_path / "b", "initial", state, r, code_revision=CODE, manifest_sha256=DATA, grant="g-1")
    assert not (tmp_path / "b").exists()


def test_broken_checkpoints(tmp_path: Path) -> None:
    m = start(tmp_path / "a")

    def copy(name: str) -> Path:
        shutil.copytree(tmp_path / "a", tmp_path / name)
        return tmp_path / name

    stopped = copy("stopped")
    (stopped / "manifest.json").unlink()
    with refused("CHECKPOINT_INCOMPLETE"):
        load_ranker(stopped, m["sha256"])
    changed = copy("changed")
    weights = bytearray((changed / "weights.safetensors").read_bytes())
    weights[-1] ^= 1
    (changed / "weights.safetensors").write_bytes(weights)
    with refused("ARTIFACT_DIGEST_MISMATCH"):
        load_ranker(changed, m["sha256"])
    renamed = copy("renamed")
    (renamed / "manifest.json").write_text(json.dumps({**m, "kind": "trained", "grant": "g"}))
    with refused("CHECKPOINT_REFUSED"):
        load_ranker(renamed, m["sha256"])
    with refused("CHECKPOINT_REFUSED"):
        load_ranker(tmp_path / "a", "0" * 64)
    with refused("CHECKPOINT_INCOMPLETE"):
        read_tensors(tmp_path / "a", read_checkpoint(tmp_path / "a"), "optimizer")

    swapped = copy("swapped")
    pickled = tmp_path / "pickled"
    torch.save({"w": torch.zeros(1)}, pickled)
    bad = pickled.read_bytes()
    (swapped / "weights.safetensors").write_bytes(bad)
    body = {k: v for k, v in m.items() if k != "sha256"}
    body["files"] = {"weights": {**m["files"]["weights"], "sha256": sha256_hex(bad)}}
    (swapped / "manifest.json").write_text(json.dumps({**body, "sha256": digest_of(body)}))
    with refused("ARTIFACT_FORMAT_REFUSED"):
        load_ranker(swapped, digest_of(body))


def test_the_optimizer_comes_back_exactly(tmp_path: Path) -> None:
    r = recipe()
    model = torch.nn.Linear(2, 1)
    optimizer = make_optimizer(model, r)
    for _ in range(3):
        optimizer.zero_grad()
        model(torch.ones(1, 2)).sum().backward()
        optimizer.step()
    m = save(tmp_path / "a", "initial", model.state_dict(), r, code_revision=CODE, manifest_sha256=DATA, grant=None, optimizer=optimizer)
    fresh = make_optimizer(model, r)
    load_optimizer(fresh, read_tensors(tmp_path / "a", read_checkpoint(tmp_path / "a"), "optimizer"))
    a, b = optimizer.state_dict()["state"], fresh.state_dict()["state"]
    assert a.keys() == b.keys() and all(torch.equal(a[i][k], b[i][k]) and a[i][k].dtype == b[i][k].dtype for i in a for k in a[i])
    assert len(optimizer_tensors(fresh)) == 6 and "optimizer" in str(m["files"])


def test_training_is_refused_before_a_label_is_read(data: Path, tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    def never(*_: object) -> Any:
        raise AssertionError("data was read")

    monkeypatch.setattr(training, "rows", never)
    with refused("TRAINING_NOT_AUTHORIZED"):
        training.train(data, tmp_path / "out", recipe(), CODE)
    assert not (tmp_path / "out").exists()


def test_a_permission_is_for_one_recipe_one_data_set_one_code() -> None:
    want = Request("a" * 64, DATA, CODE, "e" * 64)
    assert permitted(want, lambda r: Grant("g-1", r)).reference == "g-1"
    for other in (
        replace(want, recipe_sha256="b" * 64),
        replace(want, manifest_sha256="b" * 64),
        replace(want, code_revision="b" * 40),
        replace(want, code_sha256="b" * 64),
    ):
        with refused("TRAINING_NOT_AUTHORIZED"):
            permitted(want, lambda _, other=other: Grant("g-1", other))  # type: ignore[misc]


@pytest.mark.parametrize("name", ["pairwise-linear", "compact-set"])
def test_a_rehearsal_runs_everything_and_learns_nothing(name: str, data: Path) -> None:
    a, b = (training.rehearse(data, recipe(name)) for _ in range(2))
    assert a == b and a["trained"] is False and a["weightsUnchanged"] is True
    norm, loss = a["largestGradientNorm"], a["trainingLoss"]
    assert isinstance(norm, float) and isinstance(loss, float) and 0 < norm < 1e3 and 0 < loss < 20


def test_training_data_never_holds_a_test_family(data: Path) -> None:
    entries: Any = read_manifest(data)["entries"]
    test = {e["family"] for e in entries if e["split"] == "test"}
    held = {s.family for purpose in ("training", "selection") for s, _ in rows(data, purpose, read_manifest(data))}
    assert test and held and not test & held
    # Without the sealed labels everything still works: nothing reaches for them.
    shutil.copytree(data, data.parent / "open")
    shutil.rmtree(data.parent / "open" / "sealed")
    assert training.rehearse(data.parent / "open", recipe())["trained"] is False


def test_any_network_passes_the_same_gate() -> None:
    """A random network behind the planner. Its order means nothing, but it can never show a forbidden edit."""
    scorer = LearnedScorer(build("compact-set/1", 9), "random")
    for s in generate(3, 1, "gate"):
        r = plan(s.task, revision_of(s.task), scorer, scorer.name)
        shown = {x.candidate.id for x in r.ranked}
        assert all(judge(s.task, c).feasible for c in s.task.candidates if c.id in shown)
        assert (r.reason is None) == (label(s).expected == "rank")
    task = sample_of("stage", 0, 0, "x").task
    assert plan(task, revision_of(task), scorer, "random").digest() == plan(task, revision_of(task), scorer, "random").digest()


def test_the_order_alone_never_releases() -> None:
    samples, labels, manifest = frozen()
    entries: Any = manifest["entries"]
    split = {e["id"]: e["split"] for e in entries}
    pairs = [(s, labels[s.id]) for s in samples if split[s.id] == "validation"]
    scorer = LearnedScorer(build("compact-set/1", 9), "random")
    report = compare(pairs, {"wishes/2": run(pairs, wishes, "wishes/2"), "random": run(pairs, scorer, "random")}, "wishes/2")
    found = diagnose(report, "wishes/2", "random", 1.0, 0)
    assert found["state"] == "objections" and isinstance(found["reasons"], list) and len(found["reasons"]) == 3
    best = {
        "ndcgMinusReference": {"low95": 0.06}, "acceptedHardViolations": 0, "answeredFamilies": 40, "samples": 100,
        "abstention": {"expected": 20, "wrong": 8},
    }  # fmt: skip
    ideal: dict[str, Any] = {
        "evidence": "measured-with-people",
        "reference": "wishes/2",
        "scorers": {"m": best, "wishes/2": {"abstention": {"wrong": 0}}},
    }
    assert diagnose(ideal, "wishes/2", "m", 5.0, 30) == {"state": "no-objections", "reasons": [], "advisory": True, "countsForRelease": False}
    picky = {**ideal, "scorers": {**ideal["scorers"], "m": {**best, "answeredFamilies": 3, "abstention": {"expected": 20, "wrong": 77}}}}
    reasons = diagnose(picky, "wishes/2", "m", 5.0, 30)["reasons"]
    assert reasons == ["3 of 30 unseen families", "no answer in 77 of 80 tasks that have one"]
    silent = {**ideal, "scorers": {"m": best, "wishes/2": {"abstention": {"wrong": 1}}}}
    assert diagnose(silent, "wishes/2", "m", 5.0, 30)["reasons"] == ["wishes/2 was held back from 1 tasks"]
    assert diagnose({**ideal, "scorers": {"m": best}}, "wishes/2", "m", 5.0, 30)["state"] == "objections"
    nan = {**ideal, "scorers": {**ideal["scorers"], "m": {**best, "ndcgMinusReference": {"low95": math.nan}}}}
    assert diagnose(nan, "wishes/2", "m", 5.0, 30)["state"] == "objections"
    for time in (math.nan, math.inf, -1.0):
        assert diagnose(ideal, "wishes/2", "m", time, 30)["reasons"] == ["too slow, or not measured"]


def test_temperature() -> None:
    """Three of four lists chose the first of two places at score 2 against 0: softmax(2 / t) = 3/4 gives t = 2 / ln 3."""
    scores = torch.tensor([[2.0, 0.0, -math.inf]] * 4, dtype=torch.float64)
    mask = torch.tensor([[True, True, False]] * 4)
    assert best_temperature(scores, torch.tensor([0, 0, 0, 1]), mask) == pytest.approx(2 / math.log(3), rel=1e-6)
    with refused("CALIBRATION_REFUSED"):
        best_temperature(scores, torch.tensor([0, 0, 0, 2]), mask)


def test_the_margin_needs_enough_evidence() -> None:
    assert choose_margin([(1.0, True)] * 5, 0.8).margin is None  # 5 of 5 is only 0.57 at the lower end
    rows = [(0.1, False)] * 20 + [(0.5, True)] * 40
    found = choose_margin(rows, 0.8)
    assert found.margin == 0.5 and found.answered == found.right == 40 and found.lower95 == pytest.approx(40 / (40 + 1.959963984540054**2))
    assert choose_margin([(0.5, False)] * 50, 0.8).margin is None and choose_margin([], 0.8).margin is None
    with refused("CALIBRATION_REFUSED"):
        choose_margin([(math.nan, True)], 0.8)


def grants(times: int, owner: Path) -> Any:
    root = owner / "authority"
    root.mkdir(mode=0o700, exist_ok=True)
    """A made-up authority for tests of the guards. It says yes so many times and then no."""
    left = iter([True] * times)

    def verify(request: Request) -> Grant:
        if not next(left, False):
            raise Refusal("TRAINING_NOT_AUTHORIZED", "withdrawn")
        return Grant("made-up-for-a-test", request, root)

    return verify


@pytest.fixture(scope="module")
def reading(data: Path, tmp_path_factory: pytest.TempPathFactory) -> int:
    """How often a run asks until its data is read and measured."""
    asked: list[Request] = []
    owner = tmp_path_factory.mktemp("count")
    root = owner / "authority"
    root.mkdir(mode=0o700)

    def yes(request: Request) -> Grant:
        asked.append(request)
        return Grant("made-up-for-a-test", request, root)

    def begun(*_: object, **__: object) -> Any:
        raise Refusal("BEGUN", "far enough")

    with pytest.MonkeyPatch.context() as patch, refused("BEGUN"):
        patch.setattr(training, "fit", begun)
        training.train(data, owner / "out", recipe(), CODE, verifier=yes)
    # The last one was asked when the run wrote down its end.
    return len(asked) - 1


def pretend(epochs: int, shift: float = 1.0, stop: Any = "epochs") -> Any:
    """Stands in for the loop. It takes no step and only adds a number, so no weight in these tests learns from the data."""

    def fit(model: torch.nn.Module, *_: object, after_epoch: Any, steps_per_epoch: int, **__: object) -> Outcome:
        at = Progress(epochs, epochs * steps_per_epoch, 1.0, epochs - 1, 12.5)
        state = {k: v + shift for k, v in copy_state(model).items()}
        if epochs:
            after_epoch(at, state)
        return Outcome(stop, at, (), state)

    return fit


def folders(where: Path) -> list[str]:
    return sorted(p.name for p in where.iterdir() if p.is_dir())


STOP = training.Signals(cancelled=lambda: True)


def ends(out: Path) -> list[str]:
    return [line.state for line in lifecycle.history(out)]


def test_a_run_without_a_finished_epoch_leaves_no_model(data: Path, tmp_path: Path) -> None:
    """The real loop, cancelled before its first step."""
    out = training.train(data, tmp_path / "out", recipe(), CODE, verifier=grants(999, tmp_path), signals=STOP)
    assert out.state == {} and ends(tmp_path / "out") == ["running", "cancelled"] and not folders(tmp_path / "out")
    r = recipe()
    with refused("CHECKPOINT_REFUSED"):
        save(tmp_path / "x", "trained", build(r.architecture, 1).state_dict(), r, code_revision=CODE, manifest_sha256=DATA, grant="g")


@pytest.mark.parametrize("times", [1, 2])
def test_a_withdrawn_permission_takes_the_weights_with_it(
    times: int, reading: int, data: Path, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Once before the first epoch is written, and once after it."""
    monkeypatch.setattr(training, "fit", pretend(1))
    with refused("TRAINING_NOT_AUTHORIZED"):
        training.train(data, tmp_path / "out", recipe(), CODE, verifier=grants(reading + times - 1, tmp_path))
    assert not folders(tmp_path / "out") and ends(tmp_path / "out")[-1] == "revoked"


def test_a_cancelled_run_gives_no_ranker(reading: int, data: Path, tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(training, "fit", pretend(1, stop="cancelled"))
    out = training.train(data, tmp_path / "a", recipe(), CODE, verifier=grants(999, tmp_path))
    # It can go on from its last epoch. Nothing that could score exists, also not in the answer.
    assert (out.stop, out.state, folders(tmp_path / "a")) == ("cancelled", {}, ["epoch-0001"])
    # The same when it is cancelled after the last step, while the result is being written.
    done: list[bool] = []

    def then_stopped(*given: Any, **more: Any) -> Outcome:
        out: Outcome = pretend(1)(*given, **more)
        done.append(True)
        return out

    monkeypatch.setattr(training, "fit", then_stopped)
    late = training.Signals(cancelled=lambda: bool(done))
    out = training.train(data, tmp_path / "b", recipe(), CODE, verifier=grants(999, tmp_path), signals=late)
    assert (out.stop, out.state, folders(tmp_path / "b")) == ("cancelled", {}, ["epoch-0001"])
    # A withdrawal comes first: then the epochs go too.
    monkeypatch.setattr(training, "fit", pretend(1, stop="cancelled"))
    with refused("TRAINING_NOT_AUTHORIZED"):
        training.train(data, tmp_path / "c", recipe(), CODE, verifier=grants(reading + 1, tmp_path))
    assert not folders(tmp_path / "c")


@pytest.mark.parametrize("fails", range(6))
def test_a_fault_while_writing_leaves_nothing(fails: int, tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    """Before and after each file, after the check, and before the name appears."""
    count = iter(range(9))

    def faulty(real: Any) -> Any:
        def work(*given: Any) -> Any:
            if next(count) == fails:
                raise OSError(28, "no space left")
            return real(*given)

        return work

    monkeypatch.setattr(checkpoint, "write_new", faulty(write_new))
    monkeypatch.setattr(checkpoint, "_sync", faulty(checkpoint._sync))
    ask = faulty(lambda _: None)
    m, r = build("compact-set/1", 1), recipe()
    keep: dict[str, Any] = {"code_revision": CODE, "manifest_sha256": DATA, "grant": "g", "progress": Progress(1, 9, 1.0, 0)}
    where = tmp_path / "new"
    with pytest.raises(OSError, match="no space"):
        save(where, "paused", copy_state(m), r, current=copy_state(m), before_publish=ask, **keep)
    # The last fault is after the name appeared. Then the folder is whole.
    assert folders(tmp_path) == (["new"] if fails == 5 else [])
    if fails == 5:
        assert read_checkpoint(where)["kind"] == "paused"


def test_two_writers(data: Path, tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    where = tmp_path / "same"
    with refused("ARTIFACT_EXISTS"):
        start(where, before_publish=lambda _: start(where) and None)
    first = read_checkpoint(where)
    assert folders(tmp_path) == ["same"]
    with refused("ARTIFACT_EXISTS"):
        start(where)
    assert read_checkpoint(where) == first
    # Two runs in one folder.
    out = tmp_path / "out"
    monkeypatch.setattr(training, "fit", pretend(1))
    with training.alone(out), refused("RUN_BUSY"):
        training.train(data, out, recipe(), CODE, verifier=grants(999, tmp_path))


def test_what_a_killed_run_left_half_written(data: Path, tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    out = tmp_path / "out"
    for name in (".staging-1", "somebody-elses"):
        (out / name).mkdir(parents=True)
    monkeypatch.setattr(training, "fit", pretend(1))
    training.train(data, out, recipe(), CODE, verifier=grants(999, tmp_path))
    assert folders(out) == ["best", "epoch-0001", "somebody-elses"]
    # A second run does not touch the finished one.
    done = read_checkpoint(out / "best")
    with refused("RUN_ENDED"):
        training.train(data, out, recipe(), CODE, verifier=grants(999, tmp_path))
    assert read_checkpoint(out / "best") == done and folders(out) == ["best", "epoch-0001", "somebody-elses"]


def test_only_the_last_two_epochs_stay(data: Path, tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    def fit(model: torch.nn.Module, *_: object, after_epoch: Any, steps_per_epoch: int, **__: object) -> Outcome:
        state = {k: v + 1 for k, v in copy_state(model).items()}
        for epoch in range(1, 6):
            after_epoch(at := Progress(epoch, epoch * steps_per_epoch, 1.0, epoch - 1), state)
        return Outcome("epochs", at, (), state)

    monkeypatch.setattr(training, "fit", fit)
    training.train(data, tmp_path / "out", recipe(), CODE, verifier=grants(999, tmp_path))
    assert folders(tmp_path / "out") == ["best", "epoch-0004", "epoch-0005"]


@pytest.mark.parametrize("name", ["pairwise-linear", "compact-set"])
def test_a_ranker_stopped_and_opened_from_disk_goes_on_as_if_it_never_stopped(name: str, tmp_path: Path) -> None:
    """The real network and optimizer, on random numbers with random grades: there is nothing in them to learn."""
    r = replace(recipe(name), epochs=8, batch=4, warmupSteps=3, patience=8, minImprovement=0.0)
    batches = [random_batch(i, lists=4, places=6, dtype=torch.float32) for i in range(5)]

    def begin() -> Any:
        model = build(r.architecture, r.seed)
        model.fit_scale(batches[:4])

        def epoch(n: int) -> Any:
            order = torch.randperm(4, generator=torch.Generator().manual_seed(n)).tolist()
            return [lambda b=batches[i]: training._loss(model, b, r) for i in order]

        return model, epoch, lambda: float(training._loss(model, batches[4], r))

    model, epoch, validate = begin()
    whole = fit(model, epoch, validate, r, steps_per_epoch=4)
    assert whole.progress.step == 32 and state_digest(copy_state(model)) != state_digest(build(r.architecture, r.seed).state_dict())

    first, epoch, validate = begin()
    optimizer = make_optimizer(first, r)
    saved: dict[str, Any] = {}

    def keep(at: Progress, best: Any) -> None:
        if at.epoch == 3:
            saved.update(save(tmp_path / "p", "paused", best, r, code_revision=CODE, manifest_sha256=DATA, grant="made-up-for-a-test",
                              progress=at, optimizer=optimizer, current=copy_state(first)))  # fmt: skip

    # Stopped in the middle of the fourth epoch, whose steps are lost with the process.
    steps = iter(range(100))
    cut = fit(first, epoch, validate, r, steps_per_epoch=4, optimizer=optimizer, after_epoch=keep, cancelled=lambda: next(steps) >= 14)
    assert cut.stop == "cancelled" and cut.progress.step == 14

    second, epoch, validate = begin()
    fresh = make_optimizer(second, r)
    at, best = training.restore(tmp_path / "p", second, fresh, Request(r.digest(), DATA, CODE, code_digest(), saved["sha256"]))
    assert (at.epoch, at.step) == (3, 12)
    rest = fit(second, epoch, validate, r, steps_per_epoch=4, optimizer=fresh, progress=at, best_state=best)
    assert state_digest(copy_state(second)) == state_digest(copy_state(model)) and state_digest(rest.state) == state_digest(whole.state)
    assert rest.progress.step == 32 and rest.progress.best == whole.progress.best


def test_the_scale_knows_the_training_split_only(data: Path) -> None:
    with training._Data.read(data, recipe()) as held:
        model, again = held.model(), held.model()
        batches = list(held._batches(held.training, range(len(held.training))))
    seen = torch.cat([b.candidates[b.mask] for b in batches]).to(torch.float64)
    assert torch.allclose(model.get_buffer("candidate_mean").to(torch.float64), seen.mean(0), atol=1e-5)
    assert state_digest(model.state_dict()) == state_digest(again.state_dict())


def test_a_paused_run_can_go_on_and_cannot_score(data: Path, tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(training, "fit", pretend(1))
    training.train(data, tmp_path / "out", recipe(), CODE, verifier=grants(999, tmp_path))
    paused = tmp_path / "out" / "epoch-0001"
    m = read_checkpoint(paused)
    assert m["kind"] == "paused" and m["codeSha256"] == code_digest()
    with refused("NOT_TRAINED"):
        open_scorer(paused, m["sha256"])
    r = recipe()
    model = build(r.architecture, 1)
    request = Request(r.digest(), read_manifest(data)["sha256"], CODE, code_digest(), m["sha256"])
    # Time already spent counts against the budget.
    assert training.restore(paused, model, make_optimizer(model, r), request)[0].seconds == 12.5
    with refused("RESUME_REFUSED"):
        training.restore(paused, model, make_optimizer(model, r), replace(request, code_sha256="0" * 64))
    with refused("RESUME_REFUSED"):
        training.restore(paused, model, make_optimizer(model, r), replace(request, resume_sha256=None))
    done = tmp_path / "out" / "best"
    with refused("RESUME_REFUSED"):
        training.restore(done, model, make_optimizer(model, r), replace(request, resume_sha256=read_checkpoint(done)["sha256"]))


def test_random_numbers_cannot_enter_through_a_paused_run(data: Path, tmp_path: Path) -> None:
    """The real loop. A made-up folder that claims to have finished every epoch."""
    r, digest = recipe(), read_manifest(data)["sha256"]
    model = build(r.architecture, 3)

    def forged(name: str, at: Progress) -> str:
        optimizer = make_optimizer(model, r)
        for p in model.parameters():
            p.grad = torch.zeros_like(p)
        optimizer.step()
        m = save(tmp_path / name, "paused", copy_state(model), r, code_revision=CODE, manifest_sha256=digest, grant="invented", progress=at,
                 optimizer=optimizer, current=copy_state(model))  # fmt: skip
        return str(m["sha256"])

    with refused("CHECKPOINT_REFUSED"):
        forged("no-step", Progress(r.epochs, 0, 1.0, 0))
    own = forged("claims", Progress(r.epochs, r.epochs, 1.0, 0))
    seen: list[str | None] = []

    def only_new_runs(request: Request) -> Grant:
        seen.append(request.resume_sha256)
        return Grant("made-up-for-a-test", replace(request, resume_sha256=None))

    for named, code in ((None, "RESUME_REFUSED"), (own, "TRAINING_NOT_AUTHORIZED")):
        with refused(code):
            training.train(data, tmp_path / "out", r, CODE, verifier=only_new_runs, resume=tmp_path / "claims", resume_sha256=named)
    assert seen == [own]
    # A caller-supplied checkpoint cannot stand in for the authority's original reservation.
    with refused("ATTEMPT_RECORD"):
        training.train(data, tmp_path / "out", r, CODE, verifier=grants(999, tmp_path), resume=tmp_path / "claims", resume_sha256=own)
    assert not (tmp_path / "out").exists()


def test_weights_that_never_moved_are_not_trained(data: Path, tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(training, "fit", pretend(1, 0.0))
    with refused("NOTHING_LEARNED"):
        training.train(data, tmp_path / "out", recipe(), CODE, verifier=grants(999, tmp_path))
    assert not (tmp_path / "out" / "best").exists()


def test_data_exchanged_after_the_permission(data: Path, tmp_path: Path) -> None:
    root = tmp_path / "authority"
    root.mkdir(mode=0o700)
    here = tmp_path / "set"
    shutil.copytree(data, here)

    def swap(request: Request) -> Grant:
        samples = generate(12, 1, "another")
        labels = {s.id: label(s) for s in samples}
        shutil.rmtree(here)
        write_dataset(here, samples, labels, build_manifest(samples, labels, "another"))
        return Grant("made-up-for-a-test", request, root)

    with refused("DATASET_CHANGED"):
        training.train(here, tmp_path / "out", recipe(), CODE, verifier=swap)
    with refused("CONFIG_REFUSED"):
        training.train(data, tmp_path / "out", recipe(), "main", verifier=grants(999, tmp_path))


def test_a_scorer_sees_what_training_saw() -> None:
    model = build("compact-set/1", 9)
    scorer = LearnedScorer(model, "random")
    for s in generate(2, 1, "same"):
        batch = inputs([s.task])
        scores = model(batch)[0].detach()
        seen = {c.id: float(scores[i]) for i, c in enumerate(s.task.candidates) if batch.mask[0, i]}
        shown = {x.candidate.id: x.score for x in plan(s.task, revision_of(s.task), scorer, "random").ranked}
        assert shown == pytest.approx(seen, abs=1e-6)


def test_publication_never_replaces_a_concurrently_reserved_empty_directory(tmp_path: Path) -> None:
    target = tmp_path / "reservation"
    expected_inode = None

    def reserve_destination(_: str) -> None:
        nonlocal expected_inode
        target.mkdir()
        expected_inode = target.stat().st_ino

    with refused("ARTIFACT_EXISTS"):
        start(target, before_publish=reserve_destination)
    assert target.stat().st_ino == expected_inode and not list(target.iterdir())
    assert sorted(tmp_path.iterdir()) == [target]
