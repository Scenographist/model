"""Learned weights next to the deterministic planner, for comparison only (#339).

`python -m scenographist_ml.ranker.serving` answers `planner.learned-shadow` over the internal channel. Nobody is served
by it: an answer says `shadow`, and the route on the other side has no stage in which it could reach a person.

Weights open only under a signed `ranker-shadow-grant/v1` for exactly this checkpoint, scale, calibration, source,
machine and project. The grant and what the authority says now are read before the weights are opened, before they score
and before anything is returned. Whatever does not fit is a refusal with no learned answer in it. There is no other
model, no older one and no second scorer to go to: the deterministic order comes from another process and stays.

Nobody has reviewed an authority for this, so today every request is refused before a file is opened.
"""

import argparse
import re
import sys
import time
from collections.abc import Callable, Mapping, Sequence
from dataclasses import dataclass
from pathlib import Path
from typing import TYPE_CHECKING, Any, Final

from ..canonical import Json, canonical, digest_of, parse_json, sha256_hex
from ..data.candidates import Candidate
from ..data.schema import Task, judge, open_questions, read_sample
from ..errors import Refusal, need
from ..planner.baseline import Response, Revision, plan, revision_of
from ..planner.ranking_worker import BUILD
from ..planner.receipt import Evidence, feature_schema, offered, receipt
from ..planner.score import WISHES, Scorer, explain_wishes, wishes
from ..protocol import Answer, Failure, Job, Worker, serve
from . import authority as signing
from .authority import Authority, machine_fingerprint

if TYPE_CHECKING:
    from .scorer import LearnedScorer

NAME: Final = "scenographist-learned-shadow"
VERSION: Final = "1"
CAPABILITY: Final = ("planner.learned-shadow", 1)
GRANT_SCHEMA: Final = "sceno.model.ranker-shadow-grant/v1"
SIGNED_SCHEMA: Final = "sceno.model.signed-ranker-shadow-grant/v1"
PURPOSE: Final = "shadow-scoring"
MAX_GRANT_MS: Final = 30 * 86_400_000
MAX_BYTES: Final = 4 * 1024 * 1024
_LINEAGE: Final = ("dataManifestSha256", "recipeSha256", "trainingGrant", "trainedRevision", "trainedSourceSha256", "calibrationSha256")
_DENIED: Final = "SHADOW_NOT_AUTHORIZED"


@dataclass(frozen=True, slots=True)
class ShadowAuthority:
    """Who may allow a comparison, and whether what it allows is evidence about a model at all."""

    authority: Authority
    #: Anything but a reviewed authority is a fixture, and every receipt under it says so.
    fixture: bool = True


#: Nobody has reviewed an authority for this. The one for training would not count here either: its grants have another
#: schema and purpose. Changing this line needs the owner and an independent review.
REVIEWED_SHADOW_AUTHORITY: ShadowAuthority | None = None


@dataclass(frozen=True, slots=True)
class Scope:
    """Whose scenes may be compared."""

    account: str
    project: str | None

    def to_json(self) -> dict[str, Json]:
        return {"accountId": self.account, "projectId": self.project}


@dataclass(frozen=True, slots=True)
class _Open:
    scorer: "LearnedScorer"
    facts: Mapping[str, Json]
    #: The numbers in memory. Checked again before each score, because a file that was right says nothing about them later.
    state_sha256: str
    file_sha256: tuple[str, ...]
    margin: float


@dataclass(frozen=True, slots=True)
class Shadow:
    """One comparison. `learned` has an empty order when the weights were not sure enough."""

    baseline: Response
    learned: Response
    receipt: Mapping[str, Json]
    load_ms: float
    score_ms: float

    def to_json(self) -> dict[str, Json]:
        mine, theirs = [r.candidate.id for r in self.learned.ranked], [r.candidate.id for r in self.baseline.ranked]
        return {
            "receipt": dict(self.receipt), "servesCaller": False,
            "learned": self.learned.to_json(),
            "baseline": {"scorer": self.baseline.scorer, "responseSha256": self.baseline.digest(), "order": list(theirs)},
            "agreement": {"sameFirst": mine[0] == theirs[0] if mine and theirs else None, "sameOrder": mine == theirs if mine else None},
            "timing": {"loadMs": self.load_ms, "scoreMs": self.score_ms},
        }  # fmt: skip


def facts_of(directory: Path, checkpoint_sha256: str) -> tuple["LearnedScorer", dict[str, Json], float | None]:
    """The weights, everything that a grant has to name about them, and the margin that validation chose."""
    from .checkpoint import read_manifest, state_digest  # noqa: PLC0415 - only a permission needs PyTorch
    from .config import read_recipe  # noqa: PLC0415
    from .report import read_calibration  # noqa: PLC0415
    from .scorer import open_scorer  # noqa: PLC0415

    scorer = open_scorer(directory, checkpoint_sha256)
    m, state = read_manifest(directory), scorer.model.state_dict()
    need((directory / "calibration.json").exists(), "CHECKPOINT_INCOMPLETE", "nobody measured when these weights may answer")
    calibration = read_calibration(directory / "calibration.json", checkpoint_sha256)
    return scorer, {
        "checkpointSha256": m["sha256"], "architecture": m["recipe"]["architecture"], "weightsSha256": m["files"]["weights"]["sha256"],
        "scalerSha256": state_digest({k: v for k, v in state.items() if k.endswith(("_mean", "_scale"))}),
        "features": feature_schema(), "vocabulary": m["vocabulary"], "recipeSha256": read_recipe(m["recipe"]).digest(),
        "dataManifestSha256": m["dataManifestSha256"], "trainingGrant": m["grant"], "trainedRevision": m["codeRevision"],
        "trainedSourceSha256": m["codeSha256"], "calibrationSha256": calibration["sha256"],
    }, calibration["margin"]  # fmt: skip


def _artifact_files(directory: Path) -> tuple[str, ...]:
    """Identity of the local files, checked with bounded reads that refuse file links."""
    from ..runtime.artifacts import MAX_ARTIFACT_BYTES, read_file  # noqa: PLC0415 - only a permission needs PyTorch

    try:
        return tuple(
            sha256_hex(read_file(directory, name, limit))
            for name, limit in (
                ("manifest.json", 1024 * 1024),
                ("weights.safetensors", MAX_ARTIFACT_BYTES),
                ("calibration.json", 64 * 1024),
            )
        )
    except Refusal as error:
        raise Refusal("ARTIFACT_MISMATCH", "the checkpoint or calibration is missing or unreadable") from error


def draft(directory: Path, checkpoint_sha256: str, scope: Scope, revision: str) -> dict[str, Json]:
    """Everything of a grant that files and this machine decide. What people decide is null, so it can't be signed by mistake."""
    return {
        "schema": GRANT_SCHEMA, "subject": "learned-ranker", "purpose": PURPOSE, "answersCaller": False, "egress": "none",
        "artifact": facts_of(directory, checkpoint_sha256)[1], "scope": scope.to_json(),
        "runtime": {"fingerprint": machine_fingerprint(), "sourceSha256": BUILD, "revision": revision},
        "requestedBy": None, "approvedBy": None, "epoch": None, "notBefore": None, "expiresAt": None,
    }  # fmt: skip


_GRANT: Final = (
    "schema", "subject", "purpose", "answersCaller", "egress", "artifact", "scope", "runtime", "requestedBy", "approvedBy", "epoch",
    "notBefore", "expiresAt",
)  # fmt: skip


def _no(reason: str) -> Refusal:
    return Refusal(_DENIED, reason)


def _closed(value: object, keys: Sequence[str]) -> Mapping[str, Any]:
    if not isinstance(value, Mapping) or set(value) != {*keys}:
        raise _no("this is not a closed ranker-shadow-grant/v1 document")
    return value


class ShadowRanker:
    """One checkpoint under one grant. It keeps the weights warm, and drops them with the first refusal."""

    def __init__(
        self, directory: Path | None, document: object, authority: ShadowAuthority | None,
        *, now_ms: Callable[[], int] = lambda: time.time_ns() // 1_000_000,
    ) -> None:  # fmt: skip
        self._directory, self._document, self._authority, self._now = directory, document, authority, now_ms
        self._warm: _Open | None = None
        self._machine: str | None = None

    @property
    def evidence(self) -> Evidence:
        return "fixture" if self._authority is not None and self._authority.fixture is not False else "model"

    @property
    def warm(self) -> bool:
        return self._warm is not None

    def _permit(self, scope: Scope) -> Mapping[str, Any]:
        """Everything about the permission, from the start, each time."""
        if self._authority is None:
            raise _no("nobody has reviewed an authority for learned scoring (#339)")
        a = self._authority.authority
        if a.stopped() is not False:
            raise _no("the kill switch is on")
        d = _closed(self._document, ("schema", "keyId", "grant", "signature"))
        g = _closed(d["grant"], _GRANT)
        # Nothing in it means anything before this.
        if d["schema"] != SIGNED_SCHEMA or not signing.genuine(a, d["keyId"], g, d["signature"], GRANT_SCHEMA):
            raise _no("the authority did not sign this grant")
        kind = (g["schema"], g["subject"], g["purpose"], g["egress"])
        if kind != (GRANT_SCHEMA, "learned-ranker", PURPOSE, "none") or g["answersCaller"] is not False:
            raise _no("a grant for another purpose")
        if g["scope"] != scope.to_json():
            raise _no("a grant for another project")
        if signing.person(g["requestedBy"], _DENIED) == signing.person(g["approvedBy"], _DENIED):
            raise _no("whoever asked cannot approve")
        start, end = g["notBefore"], g["expiresAt"]
        if type(start) is not int or type(end) is not int or not 0 < end - start <= MAX_GRANT_MS or not start <= self._now() < end:
            raise _no("the grant is not valid now")
        if a.approved(digest_of(dict(g))) is not True:
            raise _no("the owner has not approved this exact grant")
        if type(g["epoch"]) is not int or g["epoch"] != a.epoch():
            raise _no("the grant was revoked")
        return g

    def _runs_here(self, g: Mapping[str, Any]) -> None:
        self._machine = self._machine or machine_fingerprint()
        r = _closed(g["runtime"], ("fingerprint", "sourceSha256", "revision"))
        if (r["fingerprint"], r["sourceSha256"]) != (self._machine, BUILD):
            raise _no("a grant for another machine or other source")
        if not isinstance(r["revision"], str) or re.fullmatch(r"[0-9a-f]{40}", r["revision"]) is None:
            raise _no("a grant without a source revision")

    def _open(self, g: Mapping[str, Any]) -> _Open:
        from .checkpoint import state_digest  # noqa: PLC0415
        from .lifecycle import refuse_unfinished  # noqa: PLC0415

        artifact, directory = g["artifact"], self._directory
        if not isinstance(artifact, Mapping) or not isinstance(artifact.get("checkpointSha256"), str):
            raise _no("a grant that names no checkpoint")
        if directory is None:
            raise Refusal("CHECKPOINT_INCOMPLETE", "no checkpoint was given")
        # A warm scorer still depends on the run and its original files.
        refuse_unfinished(directory, str(artifact["checkpointSha256"]))
        files = _artifact_files(directory)
        if self._warm is None:
            scorer, facts, margin = facts_of(directory, artifact["checkpointSha256"])
            if margin is None:
                raise Refusal("NOT_CALIBRATED", "validation found no margin at which these weights may answer")
            need(_artifact_files(directory) == files, "ARTIFACT_MISMATCH", "the checkpoint changed during load")
            self._warm = _Open(scorer, facts, state_digest(scorer.model.state_dict()), files, margin)
        need(self._warm.file_sha256 == files, "ARTIFACT_MISMATCH", "the checkpoint or calibration changed on disk")
        need(dict(self._warm.facts) == dict(artifact), "ARTIFACT_MISMATCH", "weights, scale, features or lineage are not those of the grant")
        need(state_digest(self._warm.scorer.model.state_dict()) == self._warm.state_sha256, "ARTIFACT_MISMATCH", "the numbers in memory were changed")
        return self._warm

    def compare(
        self, task: Task, scope: Scope, *, current: Callable[[], Revision], offered_sha256: str, check: Callable[[], None] = lambda: None,
    ) -> Shadow:  # fmt: skip
        """Both scorers on the same checked candidates. A refusal leaves nothing learned behind, neither an answer nor warm weights."""
        try:
            return self._compare(task, scope, current, offered_sha256, check)
        except BaseException:
            self._warm = None
            raise

    def _compare(self, task: Task, scope: Scope, current: Callable[[], Revision], offered_sha256: str, check: Callable[[], None]) -> Shadow:
        def allowed() -> Mapping[str, Any]:
            check()
            grant = self._permit(scope)
            need(current() == revision_of(task), "STALE_REVISION", "the scene has changed since the candidates were made")
            need(offered(task) == offered_sha256, "CANDIDATES_CHANGED", "these are not the candidates that the caller asked about")
            return grant

        begin, was_warm = time.perf_counter(), self.warm
        grant = allowed()
        self._runs_here(grant)
        about = self._open(grant)
        loaded = time.perf_counter()
        seen: list[str] = []

        def watched(score: Scorer, *, learned: bool) -> Scorer:
            def run(t: Task, candidates: Sequence[Candidate]) -> Sequence[float]:
                if learned:
                    need(allowed() == grant and self._open(grant) is about, _DENIED, "the grant or the weights changed")
                seen.append(digest_of([c.to_json() for c in candidates]))
                return score(t, candidates)

            return run

        revision = revision_of(task)
        baseline = plan(task, revision, watched(wishes, learned=False), WISHES, explain=explain_wishes)
        start = time.perf_counter()
        own = plan(task, revision, watched(about.scorer, learned=True), about.scorer.name, learned=True, min_margin=about.margin)
        done = time.perf_counter()
        need(len(set(seen)) <= 1, "CANDIDATES_CHANGED", "the two scorers did not see the same candidates")
        if own.ranked:
            # The first one once more, from the scene itself and not from what the gate remembered.
            first = next((c for c in task.candidates if c.id == own.ranked[0].candidate.id), None)
            ok = first is not None and first == own.ranked[0].candidate and judge(task, first).feasible and not open_questions(task, first)
            need(ok, "HARD_CHECK_FAILED", "the first edit does not pass the hard checks")
        # Withdrawn, expired or changed meanwhile: then this answer does not exist.
        need(allowed() == grant and self._open(grant) is about, _DENIED, "the grant or the weights changed")
        a: Mapping[str, Any] = about.facts
        learned: dict[str, Json] = {
            "model": {"id": about.scorer.name, **{k: a[k] for k in ("architecture", "checkpointSha256", "weightsSha256")}},
            "features": {**a["features"], "vocabulary": a["vocabulary"]}, "scaler": {"sha256": a["scalerSha256"]},
            "lineage": {k: a[k] for k in _LINEAGE},
            "grant": {"sha256": digest_of(dict(grant)), **{k: grant[k] for k in ("purpose", "epoch", "expiresAt", "scope")}},
        }  # fmt: skip
        own_receipt = receipt(
            task, own, evidence=self.evidence, runtime=NAME, version=VERSION, source_sha256=grant["runtime"]["sourceSha256"],
            source_revision=grant["runtime"]["revision"], learned=learned,
        )  # fmt: skip
        return Shadow(baseline, own, own_receipt, 0.0 if was_warm else (loaded - begin) * 1000, (done - start) * 1000)


def _text(job: Job, name: str) -> bytes:
    tensor = job.tensors[name]
    raw = bytes(tensor.data)
    need(tensor.dtype == "u8" and len(raw) <= MAX_BYTES, "INPUT_REFUSED", f"{name} is no text that is short enough")
    return raw


def worker(ranker: ShadowRanker) -> Worker:
    """A request names a sample and what the caller believes about it. It cannot name a scorer, a file or a grant."""

    def answer(job: Job) -> Answer:
        try:
            need(set(job.tensors) == {"sample", "candidates_sha256"}, "INPUT_REFUSED", "one sample, and the digest of its candidates")
            at, who = job.request["scene"], job.request["caller"]
            need(at is not None, "INPUT_REFUSED", "the request has to say which scene is current")
            now = Revision(at["sceneId"], at["baseRevision"], at["snapshotSha256"])
            task = read_sample(parse_json(_text(job, "sample"))).task
            told = _text(job, "candidates_sha256").decode("ascii", "replace")
            found = ranker.compare(task, Scope(who["accountId"], who["projectId"]), current=lambda: now, offered_sha256=told, check=job.check)
            return Answer(canonical(found.to_json()))
        except Refusal as refusal:
            raise Failure(refusal.code, str(refusal)) from None

    return Worker(NAME, VERSION, BUILD, ranker.evidence, {CAPABILITY: answer})


def main(argv: Sequence[str]) -> None:
    """Files come from whoever starts the process. The authority is the reviewed one or none: no argument names another."""
    p = argparse.ArgumentParser(prog="scenographist_ml.ranker.serving")
    p.add_argument("--checkpoint", type=Path)
    p.add_argument("--grant", type=Path)
    a = p.parse_args(argv)
    document = None
    # Not opened at all while no authority could make anything of it.
    if REVIEWED_SHADOW_AUTHORITY is not None and a.grant is not None:
        document = parse_json(a.grant.read_bytes(), 64 * 1024)
    serve(worker(ShadowRanker(a.checkpoint, document, REVIEWED_SHADOW_AUTHORITY)))


if __name__ == "__main__":
    main(sys.argv[1:])
