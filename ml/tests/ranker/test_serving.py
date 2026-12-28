"""A learned ranker beside the present scorer. No model was trained for this.

The checkpoint is made by the stand-in for the training loop that `test_checkpoint.py` has too: it takes no step and
adds a number, so what lies in it are random numbers with the name of a trained one. The authority is made for one test.
"""

import base64
import json
import shutil
import subprocess
import sys
import threading
import time
from collections.abc import Callable, Sequence
from dataclasses import asdict, replace
from pathlib import Path
from typing import Any

import pytest
from cryptography.hazmat.primitives.asymmetric.ed25519 import Ed25519PrivateKey
from cryptography.hazmat.primitives.serialization import Encoding, PublicFormat

from scenographist_ml.canonical import canonical, digest_of, parse_json, sha256_hex
from scenographist_ml.data.candidates import Candidate
from scenographist_ml.data.files import frozen
from scenographist_ml.data.schema import Sample, Task
from scenographist_ml.errors import Refusal
from scenographist_ml.evaluation.product_report import read_plan
from scenographist_ml.planner import ranking_worker
from scenographist_ml.planner.baseline import Revision, revision_of
from scenographist_ml.planner.score import WISHES, wishes
from scenographist_ml.protocol import Failure, Job, Tensor
from scenographist_ml.ranker import checkpoint
from scenographist_ml.ranker.authority import Authority, machine_fingerprint
from scenographist_ml.ranker.checkpoint import read_manifest, save
from scenographist_ml.ranker.config import Recipe, read_recipe
from scenographist_ml.ranker.loop import Progress, copy_state
from scenographist_ml.ranker.model import build
from scenographist_ml.ranker.scorer import promotion
from scenographist_ml.ranker.serving import PermittedRanker, artifact_of, beside, open_permitted, readiness, resident_bytes
from scenographist_ml.ranker.serving_grant import (
    MAX_GRANT_MS,
    REVIEWED_SERVING,
    SIGNED_SCHEMA,
    Artifact,
    Budgets,
    Permission,
    Use,
    draft,
    serving_message,
)
from scenographist_ml.ranker.serving_worker import opened, shadow, worker
from scenographist_ml.runtime.artifacts import from_bytes, pretty, to_bytes

from ..evaluation.cases import judged
from ..evaluation.test_product_report import MINE, OTHER, SECOND, measured, plan_with, run
from ..evaluation.test_product_report import PLAN as COMPARISON
from .arithmetic_worker import Arithmetic

ROOT = Path(__file__).resolve().parents[3]
RECIPE: Recipe = read_recipe(parse_json((ROOT / "ml/configs/compact-set.v1.json").read_bytes()))
NOW = 1_800_000_000_000
BUILD = ranking_worker.build()
USE = Use("a", "project-1", BUILD, machine_fingerprint)
BUDGETS = Budgets(100, 64, 100_000, 8 * 2**30, 5_000)
SAMPLES: Sequence[Sample] = frozen()[0]


def first_with_choice() -> Task:
    """A task in which the present scorer has at least three edits to order."""
    for s in SAMPLES:
        answer, _ = beside(s.task, revision_of(s.task), Refusal("NO_MODEL", ""))
        if len(answer.ranked) >= 3:
            return s.task
    raise AssertionError("no such task")


TASK = first_with_choice()


def pretended(where: Path) -> Path:
    save(
        where, "trained", copy_state(build(RECIPE.architecture, 7)), RECIPE, code_revision="c" * 40, manifest_sha256="b" * 64,
        grant="made-up-for-a-test", progress=Progress(1, 10, 1.0, 0, 1.0),
    )  # fmt: skip
    return where


@pytest.fixture(scope="module")
def folder(tmp_path_factory: pytest.TempPathFactory) -> Path:
    """Random numbers under the name of a trained checkpoint. Only a test can write one: `train` needs a permission."""
    return pretended(tmp_path_factory.mktemp("run") / "best")


def artifact(where: Path) -> Artifact:
    m = read_manifest(where)
    return artifact_of(m, checkpoint.read_tensors(where, m, "weights"))


class Issuer:
    """A made-up authority. Whatever it signs is worth nothing outside of the test that made it."""

    def __init__(self) -> None:
        self.key = Ed25519PrivateKey.generate()
        der = self.key.public_key().public_bytes(Encoding.DER, PublicFormat.SubjectPublicKeyInfo)
        self.id, self.now, self.stop, self.approvals = sha256_hex(der), 1, False, set[str]()
        self.authority = Authority({self.id: der}, lambda: self.now, lambda d: d in self.approvals, lambda: self.stop)

    def grant(self, named: Artifact, **changes: Any) -> dict[str, Any]:
        whole: dict[str, Any] = {
            **draft(named, USE, BUDGETS), "requestedBy": "agent", "approvedBy": "owner", "reviewedBy": "reviewer", "epoch": 1,
            "notBefore": NOW - 1000, "expiresAt": NOW + 1000,
        }  # fmt: skip
        for path, value in changes.items():
            outer, _, inner = path.partition("__")
            whole[outer] = {**whole[outer], inner: value} if inner else value
        return whole

    def sign(self, grant: dict[str, Any], *, approve: bool = True) -> dict[str, Any]:
        if approve:
            self.approvals.add(digest_of(grant))
        signature = base64.b64encode(self.key.sign(serving_message(grant))).decode()
        return {"schema": SIGNED_SCHEMA, "keyId": self.id, "grant": grant, "signature": signature}

    def permission(self, named: Artifact, *, use: Use = USE, at: Callable[[], int] = lambda: NOW, **changes: Any) -> Permission:
        return Permission(self.sign(self.grant(named, **changes)), use, self.authority, now_ms=at)


def code(work: Callable[[], object]) -> str:
    with pytest.raises(Refusal) as refusal:
        work()
    return refusal.value.code


def opened_by(issuer: Issuer, where: Path, **changes: Any) -> PermittedRanker:
    named = artifact(where)
    return open_permitted(where, named.modelId, issuer.permission(named, **changes))


def silent(receipt: Any, status: str, why: str) -> None:
    """No order, no name and no first place of a ranker that did not count."""
    learned = receipt["learned"]
    assert (learned["status"], learned["code"]) == (status, why)
    assert learned["order"] is None and learned["identity"] is None and learned["margin"] is None and receipt["sameFirst"] is None


def test_the_receipt_names_everything_and_the_answer_stays(folder: Path) -> None:
    plain, _ = beside(TASK, revision_of(TASK), Refusal("NO_MODEL", ""))
    issuer, named = Issuer(), artifact(folder)
    ranker = opened_by(issuer, folder)
    answer, receipt = beside(TASK, revision_of(TASK), ranker)
    assert canonical(answer.to_json()) == canonical(plain.to_json()), "what the ranker said reaches nobody"
    assert (answer.scorer, answer.learned) == (WISHES, False)
    learned: Any = receipt["learned"]
    assert (learned["status"], learned["evidence"]) == ("scored", "model")
    assert sorted(learned["order"]) == sorted(r.candidate.id for r in answer.ranked)
    grant = issuer.grant(named)
    assert learned["identity"] == {**asdict(named), "runtimeBuildSha256": BUILD, "grantSha256": digest_of(grant), "grantEpoch": 1}
    manifest = read_manifest(folder)
    assert named.weightsSha256 == manifest["files"]["weights"]["sha256"], "the numbers in memory have the digest of the file"
    assert named.recipeSha256 == RECIPE.digest() and named.manifestSha256 == manifest["sha256"]
    assert len({named.scalerSha256, named.weightsSha256, named.featuresSha256, named.recipeSha256, named.manifestSha256}) == 5
    assert receipt["sha256"] == digest_of({k: v for k, v in receipt.items() if k != "sha256"})
    assert receipt["releases"] is False and receipt["servedBy"] == WISHES


def test_both_scorers_get_the_same_edits_and_none_that_failed() -> None:
    class Watching(Arithmetic):
        got: Sequence[Candidate] = ()

        def score(self, task: Task, candidates: Sequence[Candidate]) -> list[float]:
            self.got = candidates
            return super().score(task, candidates)

    asked = 0
    for s in SAMPLES[:200]:
        w = Watching()
        answer, receipt = beside(s.task, revision_of(s.task), w)
        passed = {r.candidate.id for r in answer.ranked}
        assert {c.id for c in w.got} == passed
        assert not passed & ({i for i, _ in answer.refused} | {i for i, _ in answer.questions})
        if passed:
            asked += 1
            assert receipt["candidatesSha256"] == digest_of([c.to_json() for c in w.got])
        else:
            silent(receipt, "not-asked", str(answer.reason))
    assert asked > 100


def test_nobody_has_reviewed_an_authority_and_no_file_is_opened(tmp_path: Path) -> None:
    assert REVIEWED_SERVING is None
    missing = tmp_path / "nothing"
    found = opened("m", missing, missing, USE)
    assert isinstance(found, Refusal) and found.code == "SERVING_NOT_AUTHORIZED"
    silent(beside(TASK, revision_of(TASK), found)[1], "refused", "SERVING_NOT_AUTHORIZED")
    nobody = opened(None, None, None, USE)
    assert isinstance(nobody, Refusal) and nobody.code == "NO_MODEL"


@pytest.mark.parametrize(("changes", "why"), [
    ({"purpose": "training"}, "PURPOSE_REFUSED"),
    ({"purpose": "production-serving"}, "PURPOSE_REFUSED"),
    ({"purpose": "something-new"}, "PURPOSE_REFUSED"),
    ({"scope__projectId": "project-2"}, "SCOPE_MISMATCH"),
    ({"scope__accountId": "b"}, "SCOPE_MISMATCH"),
    ({"epoch": 0}, "GRANT_REVOKED"),
    ({"epoch": True}, "GRANT_REVOKED"),
    ({"expiresAt": NOW}, "GRANT_EXPIRED"),
    ({"notBefore": NOW + 1, "expiresAt": NOW + 2}, "GRANT_EXPIRED"),
    ({"expiresAt": NOW - 1000 + MAX_GRANT_MS + 1}, "GRANT_EXPIRED"),
    ({"approvedBy": " AGENT "}, "SERVING_NOT_AUTHORIZED"),
    ({"reviewedBy": "agent"}, "SERVING_NOT_AUTHORIZED"),
    ({"approvedBy": None}, "SERVING_NOT_AUTHORIZED"),
    ({"egress": "any"}, "SERVING_NOT_AUTHORIZED"),
    ({"subject": "training-run"}, "SERVING_NOT_AUTHORIZED"),
    ({"budgets__requests": 0}, "SERVING_NOT_AUTHORIZED"),
    ({"budgets__requests": True}, "SERVING_NOT_AUTHORIZED"),
    ({"artifact__scalerSha256": "none"}, "SERVING_NOT_AUTHORIZED"),
    ({"runtime__buildSha256": "0" * 64}, "RUNTIME_MISMATCH"),
    ({"runtime__machine": "0" * 64}, "RUNTIME_MISMATCH"),
    ({"runtime__device": "cuda"}, "RUNTIME_MISMATCH"),
    ({"extra": 1}, "SERVING_NOT_AUTHORIZED"),
])  # fmt: skip
def test_a_grant_for_something_else_opens_no_file(changes: dict[str, Any], why: str, folder: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    issuer, named = Issuer(), artifact(folder)
    monkeypatch.setattr(checkpoint, "load_ranker", lambda *_: pytest.fail("a file was opened"))
    assert code(lambda: open_permitted(folder, named.modelId, issuer.permission(named, **changes))) == why


def test_what_nobody_signed_or_approved(folder: Path) -> None:
    issuer, named = Issuer(), artifact(folder)

    def ask(document: object) -> str:
        return code(Permission(document, USE, issuer.authority, now_ms=lambda: NOW).check)

    good = issuer.sign(issuer.grant(named))
    assert Permission(good, USE, issuer.authority, now_ms=lambda: NOW).check().artifact == named
    assert ask(None) == ask("x") == ask({}) == "SERVING_NOT_AUTHORIZED"
    assert ask(issuer.sign(issuer.grant(named, epoch=1, expiresAt=NOW + 5), approve=False)) == "SERVING_NOT_AUTHORIZED"
    assert ask({**good, "signature": base64.b64encode(bytes(64)).decode()}) == ask({**good, "signature": "?"}) == "SIGNATURE_INVALID"
    assert ask({**good, "keyId": "0" * 64}) == ask({**good, "grant": {**good["grant"], "epoch": 2}}) == "SIGNATURE_INVALID"
    # The same key and the same fields under the line of a training grant.
    other = base64.b64encode(issuer.key.sign(b"sceno.model.training-grant/v1\n" + canonical(good["grant"]).encode())).decode()
    assert ask({**good, "signature": other}) == "SIGNATURE_INVALID"
    issuer.stop = True
    assert ask(good) == "KILL_SWITCH"


def test_another_purpose_of_the_process_is_refused_too(folder: Path) -> None:
    issuer, named = Issuer(), artifact(folder)
    for purpose in ("production-serving", "training"):
        permission = issuer.permission(named, use=replace(USE, purpose=purpose))
        assert code(permission.check) == "PURPOSE_REFUSED"


def test_a_withdrawal_holds_for_a_loaded_ranker(folder: Path) -> None:
    issuer = Issuer()
    ranker = opened_by(issuer, folder)
    assert beside(TASK, revision_of(TASK), ranker)[1]["learned"]["status"] == "scored"  # type: ignore[index,call-overload]
    issuer.now = 2
    silent(beside(TASK, revision_of(TASK), ranker)[1], "refused", "GRANT_REVOKED")
    issuer.now, issuer.stop = 1, True
    silent(beside(TASK, revision_of(TASK), ranker)[1], "refused", "KILL_SWITCH")


def test_a_withdrawal_while_it_scores_keeps_the_numbers_in(folder: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    issuer = Issuer()
    ranker = opened_by(issuer, folder)
    score = ranker.score

    def withdrawn(task: Task, candidates: Sequence[Candidate]) -> Sequence[float]:
        out = score(task, candidates)
        issuer.now += 1
        return out

    monkeypatch.setattr(ranker, "score", withdrawn)
    silent(beside(TASK, revision_of(TASK), ranker)[1], "refused", "GRANT_REVOKED")


def test_the_grant_runs_out_and_its_requests_do_too(folder: Path) -> None:
    clock, issuer, named = [NOW], Issuer(), artifact(folder)
    ranker = open_permitted(folder, named.modelId, issuer.permission(named, at=lambda: clock[0], budgets__requests=2))
    for _ in range(2):
        assert beside(TASK, revision_of(TASK), ranker)[1]["learned"]["status"] == "scored"  # type: ignore[index,call-overload]
    silent(beside(TASK, revision_of(TASK), ranker)[1], "refused", "BUDGET_SPENT")
    later = open_permitted(folder, named.modelId, issuer.permission(named, at=lambda: clock[0]))
    clock[0] = NOW + 1000
    silent(beside(TASK, revision_of(TASK), later)[1], "refused", "GRANT_EXPIRED")


def test_the_other_budgets(folder: Path) -> None:
    issuer = Issuer()
    assert code(lambda: opened_by(issuer, folder, budgets__parametersAtMost=10)) == "BUDGET_REFUSED"
    silent(beside(TASK, revision_of(TASK), opened_by(issuer, folder, budgets__candidatesAtMost=1))[1], "refused", "BUDGET_REFUSED")
    silent(beside(TASK, revision_of(TASK), opened_by(issuer, folder, budgets__residentBytesAtMost=1))[1], "refused", "MEMORY_BUDGET")
    assert resident_bytes() > 2**20


def test_a_scale_that_was_swapped_in_memory_or_on_disk(folder: Path, tmp_path: Path) -> None:
    issuer = Issuer()
    ranker = opened_by(issuer, folder)
    ranker._model.get_buffer("candidate_scale").mul_(2)
    silent(beside(TASK, revision_of(TASK), ranker)[1], "refused", "ARTIFACT_MISMATCH")
    # Someone who can write the folder also writes a manifest that fits. The grant still names the old one.
    forged = tmp_path / "best"
    shutil.copytree(folder, forged)
    m = read_manifest(forged)
    data = (forged / "weights.safetensors").read_bytes()
    state = from_bytes(data, m["files"]["weights"]["sha256"], {k: (t, tuple(s)) for k, (t, s) in m["files"]["weights"]["tensors"].items()})
    state["scene_mean"], state["scene_scale"] = state["scene_scale"], state["scene_mean"]
    (forged / "weights.safetensors").write_bytes(to_bytes(state))
    named = artifact(folder)
    assert code(lambda: open_permitted(forged, named.modelId, issuer.permission(named))) == "ARTIFACT_DIGEST_MISMATCH"
    m["files"]["weights"]["sha256"] = checkpoint.state_digest(state)
    m["sha256"] = digest_of({k: v for k, v in m.items() if k != "sha256"})
    (forged / "manifest.json").write_bytes(pretty(m))
    assert code(lambda: open_permitted(forged, named.modelId, issuer.permission(named))) == "CHECKPOINT_REFUSED"
    # A grant that names the right manifest and a wrong scale is a grant for something that doesn't exist.
    assert code(lambda: open_permitted(folder, named.modelId, issuer.permission(named, artifact__scalerSha256="0" * 64))) == "ARTIFACT_MISMATCH"


def test_a_wrong_name_and_checkpoints_that_are_not_whole(folder: Path, tmp_path: Path) -> None:
    issuer, named = Issuer(), artifact(folder)
    assert code(lambda: open_permitted(folder, "compact-set/1:000000000000", issuer.permission(named))) == "MODEL_MISMATCH"
    part = tmp_path / "part"
    shutil.copytree(folder, part)
    (part / "manifest.json").unlink()
    assert code(lambda: open_permitted(part, named.modelId, issuer.permission(named))) == "CHECKPOINT_INCOMPLETE"
    raw = tmp_path / "initial"
    save(raw, "initial", copy_state(build(RECIPE.architecture, 1)), RECIPE, code_revision="c" * 40, manifest_sha256="b" * 64, grant=None)
    m = read_manifest(raw)
    random = artifact_of({**m, "grant": "x"}, checkpoint.read_tensors(raw, m, "weights"))
    assert code(lambda: open_permitted(raw, random.modelId, issuer.permission(random))) == "NOT_TRAINED"
    beside_record = tmp_path / "run"
    shutil.copytree(folder, beside_record / "best")
    (beside_record / "run.jsonl").write_bytes(b"")
    assert code(lambda: open_permitted(beside_record / "best", named.modelId, issuer.permission(named))) == "NOT_FINISHED"


def test_edits_or_a_scene_that_changed_leave_no_order() -> None:
    class Adds(Arithmetic):
        def score(self, task: Task, candidates: Sequence[Candidate]) -> list[float]:
            return [*super().score(task, candidates), 9.0]

    class Nan(Arithmetic):
        def score(self, task: Task, candidates: Sequence[Candidate]) -> list[float]:
            return [float("nan")] * len(candidates)

    class Breaks(Arithmetic):
        def score(self, task: Task, candidates: Sequence[Candidate]) -> list[float]:
            raise RuntimeError("a secret folder")

    now = revision_of(TASK)
    silent(beside(TASK, now, Adds())[1], "refused", "SCORE_REFUSED")
    silent(beside(TASK, now, Nan())[1], "refused", "SCORE_REFUSED")
    broken = beside(TASK, now, Breaks())[1]
    silent(broken, "failed", "RuntimeError")
    assert "secret" not in canonical(broken)
    later = Revision(now.scene, now.revision + 1, now.sha256)
    silent(beside(TASK, now, Arithmetic(), still=lambda: later)[1], "refused", "STALE_REVISION")
    assert beside(TASK, now, Arithmetic(), still=lambda: now)[1]["learned"]["status"] == "scored"  # type: ignore[index,call-overload]
    assert code(lambda: beside(TASK, later, Arithmetic())) == "STALE_REVISION"


def job(sample: Sample = SAMPLES[0], **caller: str) -> Job:
    raw = canonical(sample.to_json()).encode()
    request: dict[str, Any] = {"caller": {"accountId": "a", "projectId": "project-1", **caller}}
    return Job(request, {"sample": Tensor("sample", "u8", (len(raw),), raw)}, threading.Event(), time.monotonic() + 60)


def test_without_a_ranker_the_worker_says_what_the_present_one_says() -> None:
    rank = shadow(opened("m", Path("/nowhere"), None, USE), "a", "project-1")
    for s in SAMPLES[:100]:
        try:
            present = ranking_worker.rank(job(s)).text
        except Failure as failure:
            with pytest.raises(Failure) as other:
                rank(job(s))
            assert other.value.code == failure.code
            continue
        found = json.loads(rank(job(s)).text)
        receipt = found.pop("shadow")
        assert canonical(found) == present
        if receipt["learned"]["status"] != "not-asked":
            silent(receipt, "refused", "SERVING_NOT_AUTHORIZED")


def test_another_project_gets_no_score(folder: Path) -> None:
    ranker = opened_by(Issuer(), folder)
    rank = shadow(ranker, "a", "project-1")
    own = next(s for s in SAMPLES if s.task is TASK)
    assert json.loads(rank(job(own)).text)["shadow"]["learned"]["status"] == "scored"
    for other in ({"projectId": "project-2"}, {"accountId": "b"}):
        silent(json.loads(rank(job(own, **other)).text)["shadow"], "refused", "SCOPE_MISMATCH")


def test_a_stand_in_is_no_ranker_and_nothing_in_the_product_can_choose_one(folder: Path) -> None:
    assert worker(Arithmetic(), "a", "p").evidence == "fixture" and worker(opened_by(Issuer(), folder), "a", "p").evidence == "computed"
    learned: Any = beside(TASK, revision_of(TASK), Arithmetic())[1]["learned"]
    assert learned["evidence"] == "arithmetic-fixture"
    source = ROOT / "ml/src/scenographist_ml"
    assert not [p for p in source.rglob("*.py") if "arithmetic_worker" in p.read_text() or "class Arithmetic" in p.read_text()]
    run_it = [sys.executable, "-m", "scenographist_ml.ranker.serving_worker", "--account", "a", "--project", "p"]
    said = subprocess.run([*run_it, "--fixture"], cwd=ROOT / "ml/src", capture_output=True, text=True, check=False, timeout=60)
    assert said.returncode == 2 and "--fixture" in said.stderr


def test_a_good_order_is_no_release() -> None:
    """The golden case: NDCG far above its limit, and coverage below the product's."""
    best: Any = {
        "ndcgMinusReference": {"low95": 0.4}, "acceptedHardViolations": 0, "answeredFamilies": 40, "samples": 100,
        "abstention": {"expected": 0, "wrong": 0},
    }  # fmt: skip
    advice = promotion(
        {"evidence": "measured-with-people", "reference": WISHES, "scorers": {"m": best, WISHES: {"abstention": {"wrong": 0}}}}, WISHES, "m", 5.0, 30,
    )  # fmt: skip
    assert advice["state"] == "advisory-passed" and advice["releaseEvidence"] is False
    # Covers as much as the baselines and not 0.05 more.
    second, rules = measured(OTHER, SECOND, covered=0.5), measured(OTHER, OTHER[0].runner, covered=0.5)
    same = run(plan_with(), measured(MINE, WISHES, covered=0.5), rules, second, reviews=judged(5))
    out: Any = readiness(advice, same)
    assert out["state"] == "blocked" and any("coverage gain" in r for r in out["reasons"])
    assert out["coverage"] == {"candidate": 0.5, "rules": 0.5, "second": 0.5} and out["advisory"]["metric"] == "ndcg@3"
    good = run(plan_with(), measured(MINE, WISHES), rules, second, reviews=judged(5))
    assert readiness(advice, good)["state"] == "ready-for-owner-decision"
    # The order may be bad: that is advice, and the rule of the product decides alone.
    assert readiness({**advice, "state": "blocked", "reasons": ["slow"]}, good)["state"] == "ready-for-owner-decision"
    for state in ("missing", "withdrawn"):
        gone = run(plan_with(state), measured(MINE, WISHES), rules, (), reviews=judged(5))
        assert readiness(advice, gone)["state"] == "blocked", state
    assert readiness(advice, None)["state"] == "blocked"
    free = [replace(r, cost_usd=None) for r in measured(MINE, WISHES)]
    assert readiness(advice, run(plan_with(), free, rules, second, reviews=judged(5)))["state"] == "blocked"
    assert readiness(advice, run(plan_with(), measured(MINE, WISHES), rules, second))["state"] == "blocked", "no reviews"


def test_the_plan_of_today_is_blocked_by_name() -> None:
    assert read_plan(COMPARISON).comparator("second")["state"] != "available"


def test_the_label_is_that_of_the_code() -> None:
    from scenographist_ml.planner.score import BASELINES  # noqa: PLC0415

    said = json.loads(ranking_worker.rank(job()).text)["response"]["scorer"]
    assert said == {"id": WISHES, "learned": False} and BASELINES[said["id"]] is wishes
