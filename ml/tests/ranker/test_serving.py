"""Learned scoring in shadow. The weights are arithmetic written by hand, and the authority lives as long as one test."""

import json
import shutil
import subprocess
import sys
import threading
import time
from collections.abc import Callable
from dataclasses import replace
from pathlib import Path
from typing import Any

import pytest
import torch

from scenographist_ml.canonical import canonical, digest_of
from scenographist_ml.data.files import frozen
from scenographist_ml.data.schema import Task, judge
from scenographist_ml.errors import Refusal
from scenographist_ml.evaluation.compare import compare, run
from scenographist_ml.evaluation.product_report import beside_ranking
from scenographist_ml.evaluation.review import RULES, pairs
from scenographist_ml.planner import ranking_worker
from scenographist_ml.planner.baseline import Revision, plan, revision_of
from scenographist_ml.planner.ranking_worker import BUILD, rank
from scenographist_ml.planner.receipt import offered
from scenographist_ml.planner.score import BASELINES, WISHES, explain_wishes, wishes
from scenographist_ml.protocol import Failure, Job, Tensor
from scenographist_ml.ranker import serving
from scenographist_ml.ranker.checkpoint import load_ranker
from scenographist_ml.ranker.lifecycle import Record
from scenographist_ml.ranker.serving import CAPABILITY, REVIEWED_SHADOW_AUTHORITY, Scope, Shadow, ShadowAuthority, ShadowRanker, worker

from ..evaluation.test_product_report import MINE, OTHER, measured, plan_with
from ..evaluation.test_product_report import run as product_report
from .shadow_fixture import REVISION, SCOPE, Issuer, arithmetic

#: A room with a choice between several allowed edits.
SAMPLE = next(s for s, la in ((s, frozen()[1][s.id]) for s in frozen()[0]) if la.expected == "rank" and len(s.task.candidates) > 3)
TASK = SAMPLE.task


@pytest.fixture(scope="module")
def made(tmp_path_factory: pytest.TempPathFactory) -> tuple[Path, str]:
    where = tmp_path_factory.mktemp("shadow") / "arithmetic"
    return where, arithmetic(where)


def ask(r: ShadowRanker, task: Task = TASK, scope: Scope = SCOPE, **more: Any) -> Shadow:
    return r.compare(task, scope, **{"current": lambda: revision_of(TASK), "offered_sha256": offered(TASK), **more})


def refused(code: str, r: ShadowRanker, **more: Any) -> None:
    """No answer, and nothing warm that the next question could use."""
    with pytest.raises(Refusal, match=rf"^{code}:"):
        ask(r, **more)
    assert not r.warm


def test_nobody_may_score_today_and_no_file_is_opened(tmp_path: Path) -> None:
    assert REVIEWED_SHADOW_AUTHORITY is None
    refused("SHADOW_NOT_AUTHORIZED", ShadowRanker(tmp_path / "is not there", {"anything": 1}, None))


def test_a_comparison_names_everything_that_ran(made: tuple[Path, str]) -> None:
    where, digest = made
    issuer = Issuer()
    document = issuer.permit(where, digest)
    found = ask(issuer.ranker(where, document))
    r: Any = found.receipt
    assert (r["mode"], r["evidence"], r["scorer"]) == ("shadow", "fixture", {"id": f"pairwise-linear/1:{digest[:12]}", "learned": True})
    assert r["model"]["checkpointSha256"] == digest and r["scaler"]["sha256"] == document["grant"]["artifact"]["scalerSha256"]
    assert r["candidates"] == {"count": len(TASK.candidates), "sha256": offered(TASK)} and r["responseSha256"] == found.learned.digest()
    assert r["source"] == {"sha256": BUILD, "revision": REVISION} and r["grant"]["sha256"] == digest_of(document["grant"])
    assert set(r["lineage"]) == {*serving._LINEAGE} and None not in r["lineage"].values()
    # The scorer beside it is the one that serves, on the same edits.
    assert found.baseline == plan(TASK, revision_of(TASK), wishes, WISHES, explain=explain_wishes)
    assert {x.candidate.id for x in found.learned.ranked} == {x.candidate.id for x in found.baseline.ranked}
    assert all(judge(TASK, x.candidate).feasible for x in found.learned.ranked)
    told: Any = found.to_json()
    assert told["servesCaller"] is False and "score" not in told["baseline"]


@pytest.mark.parametrize("purpose", ["training", "evaluation", "qualification", "serving", "customer-serving"])
def test_another_purpose_is_none_for_this(made: tuple[Path, str], purpose: str) -> None:
    issuer = Issuer()
    refused("SHADOW_NOT_AUTHORIZED", issuer.ranker(made[0], issuer.permit(*made, purpose=purpose)))


def changed_people() -> dict[str, dict[str, Any]]:
    now = time.time_ns() // 1_000_000
    return {
        "answers people": {"answersCaller": True}, "network": {"egress": "any"}, "own approval": {"approvedBy": "ＡＧＥＮＴ"},
        "nobody": {"approvedBy": None},
        "expired": {"expiresAt": now - 1}, "not yet": {"notBefore": now + 60_000}, "for ever": {"expiresAt": now + 10**12},
        "older epoch": {"epoch": 0}, "true is no epoch": {"epoch": True}, "other project": {"scope": {"accountId": "a", "projectId": "project-2"}},
        "whole account": {"scope": {"accountId": "a", "projectId": None}}, "open document": {"note": "x"},
        "other machine": {"runtime": {"fingerprint": "0" * 64, "sourceSha256": BUILD, "revision": REVISION}},
    }  # fmt: skip


@pytest.mark.parametrize("name", list(changed_people()))
def test_a_grant_for_something_else_is_none(made: tuple[Path, str], name: str) -> None:
    issuer = Issuer()
    refused("SHADOW_NOT_AUTHORIZED", issuer.ranker(made[0], issuer.permit(*made, **changed_people()[name])))


def test_a_grant_that_others_signed_or_nobody_approved_is_none(made: tuple[Path, str]) -> None:
    issuer, other = Issuer(), Issuer()
    good = issuer.permit(*made)
    refused("SHADOW_NOT_AUTHORIZED", issuer.ranker(made[0], other.permit(*made)))
    refused("SHADOW_NOT_AUTHORIZED", issuer.ranker(made[0], issuer.permit(*made, requestedBy="nobody approved this", approve=False)))
    refused("SHADOW_NOT_AUTHORIZED", issuer.ranker(made[0], {**good, "grant": {**good["grant"], "requestedBy": "me"}}))
    # A signature over a training grant does not count for this document.
    refused("SHADOW_NOT_AUTHORIZED", issuer.ranker(made[0], issuer.sign(good["grant"], schema="sceno.model.training-grant/v1")))
    refused("SHADOW_NOT_AUTHORIZED", issuer.ranker(made[0], None))
    assert ask(issuer.ranker(made[0], good)).learned.learned


def test_another_scale_or_other_weights_do_not_answer(made: tuple[Path, str], tmp_path: Path) -> None:
    issuer = Issuer()
    other = arithmetic(tmp_path / "scaled", scale=3.0)
    allowed = issuer.permit(*made)
    # The whole other checkpoint in its place, which is sound in itself.
    refused("CHECKPOINT_REFUSED", issuer.ranker(tmp_path / "scaled", allowed))
    # Only the tensors, under the manifest that was approved.
    mixed = tmp_path / "mixed"
    shutil.copytree(made[0], mixed)
    shutil.copy(tmp_path / "scaled/weights.safetensors", mixed / "weights.safetensors")
    with pytest.raises(Refusal):
        ask(issuer.ranker(mixed, allowed))
    # A grant that names the right checkpoint and the scale of another one.
    g = allowed["grant"]
    scale = issuer.permit(tmp_path / "scaled", other)["grant"]["artifact"]["scalerSha256"]
    for wrong in ({"scalerSha256": scale}, {"weightsSha256": "0" * 64}, {"dataManifestSha256": "0" * 64}, {"trainingGrant": "another"},
                  {"features": {"version": "x", "sha256": "0" * 64}}, {"calibrationSha256": "0" * 64}):  # fmt: skip
        refused("ARTIFACT_MISMATCH", issuer.ranker(made[0], issuer.sign({**g, "artifact": {**g["artifact"], **wrong}})))
    refused("CHECKPOINT_REFUSED", issuer.ranker(made[0], issuer.sign({**g, "artifact": {**g["artifact"], "checkpointSha256": other}})))


def test_numbers_that_change_in_memory_do_not_answer(made: tuple[Path, str]) -> None:
    issuer = Issuer()
    r = issuer.ranker(made[0], issuer.permit(*made))
    ask(r)
    assert r._warm is not None
    r._warm.scorer.model.get_buffer("candidate_scale").add_(1)
    refused("ARTIFACT_MISMATCH", r)


def test_an_unfinished_or_withdrawn_run_does_not_answer(made: tuple[Path, str], tmp_path: Path) -> None:
    issuer = Issuer()
    allowed = issuer.permit(*made)
    for i, gone in enumerate(("manifest.json", "calibration.json", "weights.safetensors")):
        part = tmp_path / str(i)
        shutil.copytree(made[0], part)
        (part / gone).unlink()
        with pytest.raises(Refusal):
            ask(issuer.ranker(part, allowed))
    first = tmp_path / "initial"
    digest = arithmetic(first, kind="initial")
    g = allowed["grant"]
    refused("NOT_TRAINED", issuer.ranker(first, issuer.sign({**g, "artifact": {**g["artifact"], "checkpointSha256": digest}})))
    unsure = tmp_path / "unsure"
    digest = arithmetic(unsure, margin=None)
    refused("NOT_CALIBRATED", issuer.ranker(unsure, issuer.permit(unsure, digest)))
    # The run behind warm weights is revoked.
    run_folder = tmp_path / "run"
    shutil.copytree(made[0], run_folder / "arithmetic")
    record = Record(run_folder, "run", "0" * 64, "made-up-for-a-test")
    record.add("finished", 1, 1, made[1])
    r = issuer.ranker(run_folder / "arithmetic", allowed)
    ask(r)
    record.add("revoked", 1, 1, made[1], "the data was withdrawn")
    with pytest.raises(Refusal):
        ask(r)
    assert not r.warm


def test_other_candidates_or_a_newer_scene_have_no_answer(made: tuple[Path, str]) -> None:
    issuer = Issuer()
    allowed = issuer.permit(*made)
    fewer, turned = replace(TASK, candidates=TASK.candidates[1:]), replace(TASK, candidates=TASK.candidates[::-1])
    for task in (fewer, turned):
        refused("CANDIDATES_CHANGED", issuer.ranker(made[0], allowed), task=task)
    now = revision_of(TASK)
    for later in (replace(now, revision=now.revision + 1), replace(now, sha256="0" * 64), Revision("another", now.revision, now.sha256)):
        refused("STALE_REVISION", issuer.ranker(made[0], allowed), current=lambda later=later: later)


def after(calls: int, before: Any, then: Any) -> Callable[[], Any]:
    """The first answers are `before`, and all later ones `then`."""
    count = iter(range(10**6))
    return lambda: before if next(count) < calls else then


@pytest.mark.parametrize("calls", [1, 2], ids=["before the score", "before the answer"])
def test_what_changes_on_the_way_ends_the_answer(made: tuple[Path, str], calls: int) -> None:
    """The permission is read three times: before the weights open, before they score and before anything is returned."""
    now = revision_of(TASK)
    issuer = Issuer()
    refused("STALE_REVISION", issuer.ranker(made[0], issuer.permit(*made)), current=after(calls, now, replace(now, revision=now.revision + 1)))
    issuer = Issuer()
    issuer.stop = after(calls, False, True)
    refused("SHADOW_NOT_AUTHORIZED", issuer.ranker(made[0], issuer.permit(*made)))


def test_a_revoked_grant_ends_a_warm_scorer(made: tuple[Path, str]) -> None:
    ways: list[Callable[[Issuer], object]] = [
        lambda i: setattr(i, "now", 2), lambda i: i.approvals.clear(), lambda i: setattr(i, "stop", lambda: True),
    ]  # fmt: skip
    for way in ways:
        issuer = Issuer()
        r = issuer.ranker(made[0], issuer.permit(*made))
        assert ask(r).load_ms > 0 and r.warm and ask(r).load_ms == 0
        way(issuer)
        refused("SHADOW_NOT_AUTHORIZED", r)
    issuer, clock = Issuer(), [time.time_ns() // 1_000_000]
    r = issuer.ranker(made[0], issuer.permit(*made), now_ms=lambda: clock[0])
    ask(r)
    clock[0] += 600_001
    refused("SHADOW_NOT_AUTHORIZED", r)
    refused("SHADOW_NOT_AUTHORIZED", issuer.ranker(made[0], issuer.permit(*made)), scope=Scope("b", "project-1"))


def test_weights_that_are_not_sure_say_so(tmp_path: Path) -> None:
    digest, issuer = arithmetic(tmp_path / "a", margin=1e9), Issuer()
    told: Any = ask(issuer.ranker(tmp_path / "a", issuer.permit(tmp_path / "a", digest))).to_json()
    assert (told["learned"]["decision"], told["learned"]["reason"], told["learned"]["ranked"]) == ("abstain", "not-confident", [])
    assert told["agreement"] == {"sameFirst": None, "sameOrder": None}


def job(task_text: str | None = None, *, scene: Any = "own", **more: bytes) -> Job:
    now = revision_of(TASK)
    texts = {"sample": (task_text or canonical(SAMPLE.to_json())).encode(), "candidates_sha256": offered(TASK).encode(), **more}
    at = {"sceneId": now.scene, "baseRevision": now.revision, "snapshotSha256": now.sha256} if scene == "own" else scene
    request = {"caller": {"accountId": "a", "projectId": "project-1"}, "scene": at}
    return Job(request, {n: Tensor(n, "u8", (len(t),), t) for n, t in texts.items()}, threading.Event(), time.monotonic() + 60)


def test_a_request_cannot_name_a_scorer(made: tuple[Path, str]) -> None:
    issuer = Issuer()
    w = worker(issuer.ranker(made[0], issuer.permit(*made)))
    handler = w.handlers[CAPABILITY]
    assert (w.evidence, w.build, list(w.handlers)) == ("fixture", BUILD, [CAPABILITY])
    assert json.loads(handler(job()).text)["receipt"]["evidence"] == "fixture"
    for bad in (job(scorer=b"fixture"), job(checkpoint=b"/tmp"), job(grant=b"{}"), job(scene=None), job(candidates_sha256=b"\xff")):
        with pytest.raises(Failure):
            handler(bad)
    gone = job()
    gone.cancelled.set()
    with pytest.raises(Failure, match="CANCELLED"):
        handler(gone)
    # And what production starts is the reviewed authority or nothing, whatever its arguments are.
    assert worker(ShadowRanker(None, None, REVIEWED_SHADOW_AUTHORITY)).evidence == "model"


def test_the_package_never_mentions_the_fixture() -> None:
    root = Path(serving.__file__).resolve().parents[1]
    assert not [p.name for p in root.rglob("*.py") if "shadow_fixture" in p.read_text("utf-8")]
    makers = [p.name for p in root.rglob("*.py") if "ShadowAuthority(" in p.read_text("utf-8")]
    assert makers == [], "nothing in the package makes an authority"


def test_the_planner_that_serves_does_not_know_about_it(made: tuple[Path, str]) -> None:
    """The same bytes with the comparison running, refused, or never loaded."""
    text = canonical(SAMPLE.to_json()).encode()
    alone = Job({"caller": {}}, {"sample": Tensor("sample", "u8", (len(text),), text)}, threading.Event(), time.monotonic() + 60)
    before = rank(alone).text
    issuer = Issuer()
    r = issuer.ranker(made[0], issuer.permit(*made))
    ask(r)
    assert rank(alone).text == before
    issuer.now = 2
    refused("SHADOW_NOT_AUTHORIZED", r)
    assert rank(alone).text == before
    code = "import sys, scenographist_ml.planner.ranking_worker; print([m for m in sys.modules if 'torch' in m or 'ranker' in m])"
    out = subprocess.run([sys.executable, "-c", code], capture_output=True, text=True, check=True, timeout=60)
    assert out.stdout.strip() == "[]" and "ranker" not in Path(ranking_worker.__file__).read_text("utf-8").replace("ranker/serving.py", "")


def better_below(task: Task, candidates: Any) -> list[float]:
    """The first edit of the product's rules, and the best order behind it. It reads the labels, so it is no ranker."""
    rules = BASELINES[RULES](task, candidates)
    top = min(range(len(candidates)), key=lambda i: (-rules[i], candidates[i].id))
    grades = LABELS[offered(task)].candidates
    return [1e6 if i == top else float(grades[c.id].grade) for i, c in enumerate(candidates)]


FOUND = pairs()
LABELS = {offered(s.task): la for s, la in FOUND}


def test_a_better_order_without_more_coverage_is_blocked() -> None:
    order: Any = compare(FOUND, {RULES: run(FOUND, BASELINES[RULES], RULES), WISHES: run(FOUND, better_below, WISHES, learned=True)}, RULES)
    gain = order["scorers"][WISHES]["ndcgMinusReference"]
    assert gain["low95"] >= 0.05, "by its order alone it would pass a gain of 0.05"
    # The first edits are those of the rules, so every brief is met exactly as far.
    first = {r.sample.id: r.response.ranked[0].candidate.id for r in run(FOUND, better_below, "b") if r.response.ranked}
    assert first == {r.sample.id: r.response.ranked[0].candidate.id for r in run(FOUND, BASELINES[RULES], RULES) if r.response.ranked}
    same = [replace(r, runner=WISHES) for r in OTHER]
    people = [{"synthetic": False, "judgment": "accept"}] * 30
    # Every other limit is met, so the reasons are about coverage alone.
    exact = [replace(r, cue_residuals=(0.0,)) for r in measured(same, WISHES)]
    rows = (exact, measured(OTHER, RULES), measured(OTHER, "Workers AI"))
    told: Any = beside_ranking(product_report(plan_with(), *rows, reviews=people), order, WISHES)
    assert told["product"]["comparison"] == {
        "verdict": "below-thresholds", "reasons": ["coverage gain over rules below 0.05", "coverage gain over Workers AI below 0.05"],
    }  # fmt: skip
    assert told["product"]["release"]["state"] == "blocked" and told["product"]["releases"] is False
    assert (told["ranking"]["gain"], told["ranking"]["countsForRelease"]) == (gain, False)


@pytest.mark.parametrize("state", ["missing", "withdrawn"])
def test_a_better_order_does_not_stand_in_for_a_comparator(state: str) -> None:
    order: Any = compare(FOUND, {RULES: run(FOUND, BASELINES[RULES], RULES), WISHES: run(FOUND, wishes, WISHES)}, RULES)
    people = [{"synthetic": False, "judgment": "accept"}] * 30
    rows: Any = (measured(MINE, WISHES), measured(OTHER, RULES, covered=0.5), [])
    told: Any = beside_ranking(product_report(plan_with(state), *rows, reviews=people), order, WISHES)
    assert told["ranking"]["gain"]["low95"] >= 0.05 and told["product"]["comparison"]["verdict"] == "blocked"
    assert told["product"]["release"]["state"] == "blocked" and any("Workers AI" in b and "D6" in b for b in told["product"]["blocked"])


def test_the_fixture_is_arithmetic(made: tuple[Path, str]) -> None:
    state = load_ranker(*made)[0].state_dict()
    assert int(torch.count_nonzero(state["score.weight"])) == 1 and float(state["score.bias"].abs().sum()) == 0
    assert ShadowAuthority(Issuer().authority).fixture is True


@pytest.mark.parametrize("name", ["manifest.json", "weights.safetensors", "calibration.json"])
def test_warm_lease_ends_when_an_artifact_disappears(made: tuple[Path, str], tmp_path: Path, name: str) -> None:
    issuer = Issuer()
    folder = tmp_path / "copy"
    shutil.copytree(made[0], folder)
    r = issuer.ranker(folder, issuer.permit(*made))
    assert ask(r).learned.ranked and r.warm
    (folder / name).unlink()
    refused("ARTIFACT_MISMATCH", r)


def test_an_artifact_changed_after_the_score_cannot_leave_the_worker(
    made: tuple[Path, str],
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    issuer = Issuer()
    folder = tmp_path / "copy"
    shutil.copytree(made[0], folder)
    r = issuer.ranker(folder, issuer.permit(*made))
    assert ask(r).learned.ranked
    assert r._warm is not None
    original = r._warm.scorer.model.forward

    def change(*args: Any, **kwargs: Any) -> Any:
        found = original(*args, **kwargs)
        path = folder / "calibration.json"
        path.write_bytes(path.read_bytes() + b"\n")
        return found

    monkeypatch.setattr(r._warm.scorer.model, "forward", change)
    refused("ARTIFACT_MISMATCH", r)
