"""An arithmetic scorer, a made-up authority and a worker that uses them. No weight here was learned from anything.

Only tests import or start this file. The package can't reach it, and what it answers says `fixture`.

From `ml/`: `python -m tests.ranker.shadow_fixture FOLDER [ACCOUNT PROJECT]` serves the real channel, and while
`FOLDER/revoked` exists, the grant is revoked. `--measure FOLDER` prints what the arithmetic costs here, which says
nothing about a trained model.
"""

import base64
import json
import sys
import time
from collections.abc import Callable, Mapping
from pathlib import Path
from typing import Any

import torch

from scenographist_ml.canonical import digest_of, parse_json
from scenographist_ml.data.features import CANDIDATE_FEATURES
from scenographist_ml.data.files import frozen
from scenographist_ml.evaluation.metrics import quantile
from scenographist_ml.planner.baseline import revision_of
from scenographist_ml.planner.receipt import offered
from scenographist_ml.protocol import serve
from scenographist_ml.ranker.authority import Authority, grant_message, key_id
from scenographist_ml.ranker.checkpoint import save
from scenographist_ml.ranker.config import read_recipe
from scenographist_ml.ranker.loop import Progress
from scenographist_ml.ranker.model import build
from scenographist_ml.ranker.report import CALIBRATION_SCHEMA, peak_bytes
from scenographist_ml.ranker.serving import GRANT_SCHEMA, SIGNED_SCHEMA, Scope, ShadowAuthority, ShadowRanker, draft, worker
from scenographist_ml.runtime.artifacts import pretty, write_new
from scenographist_ml.runtime.tensors import environment

from .test_authority import node_fixture, verifier

CONFIGS = Path(__file__).resolve().parents[2] / "configs"
REVISION, SCOPE = "c" * 40, Scope("a", "project-1")


def arithmetic(where: Path, *, scale: float = 1.0, margin: float | None = 0.0, kind: Any = "trained") -> str:
    """`score = -(the first feature) / scale`, written by hand. Returns the digest of the checkpoint."""
    recipe = read_recipe(parse_json((CONFIGS / "pairwise-linear.v1.json").read_bytes()))
    state = {k: torch.zeros_like(v) for k, v in build(recipe.architecture, 0).state_dict().items()}
    state["score.weight"][0, 0] = -1.0
    state["scene_scale"] += 1
    state["candidate_scale"] += scale
    whole: dict[str, Any] = {"grant": "made-up-for-a-test", "progress": Progress(1, 1, 1.0, 0)} if kind != "initial" else {"grant": None}
    m = save(where, kind, state, recipe, code_revision=REVISION, manifest_sha256="d" * 64, **whole)
    body = {"schema": CALIBRATION_SCHEMA, "checkpointSha256": m["sha256"], "kind": "trained", "margin": margin}
    write_new(where / "calibration.json", pretty({**body, "sha256": digest_of(body)}))
    assert len(CANDIDATE_FEATURES) == state["candidate_scale"].numel()
    return str(m["sha256"])


class Issuer:
    """Whatever it signs is worth nothing outside of the process that made it."""

    def __init__(self, stopped: Callable[[], bool] = lambda: False, revoked: Callable[[], bool] = lambda: False) -> None:
        keys = json.loads(node_fixture("generate"))
        self.key: str = keys["privateKey"]
        self.der = base64.b64decode(keys["publicKey"], validate=True)
        self.now, self.approvals = 1, set[str]()
        self.stop = stopped
        # Asked for each time, because a test changes them on the way.
        now, approved, stop = lambda: self.now + revoked(), lambda d: d in self.approvals, lambda: self.stop()  # noqa: PLW0108
        self.authority = Authority({key_id(self.der): self.der}, now, approved, stop, verifier())

    def sign(self, grant: Mapping[str, Any], *, schema: str = GRANT_SCHEMA, approve: bool = True) -> dict[str, Any]:
        if approve:
            self.approvals.add(digest_of(dict(grant)))
        payload = {"key": self.key, "message": base64.b64encode(grant_message(grant, schema)).decode()}
        signature = node_fixture("sign", data=json.dumps(payload).encode()).decode()
        return {"schema": SIGNED_SCHEMA, "keyId": key_id(self.der), "grant": dict(grant), "signature": signature}

    def permit(self, where: Path, sha256: str, whose: Scope = SCOPE, *, approve: bool = True, **changes: Any) -> dict[str, Any]:
        now = time.time_ns() // 1_000_000
        people = {"requestedBy": "agent", "approvedBy": "owner", "epoch": 1, "notBefore": now - 1000, "expiresAt": now + 600_000}
        return self.sign({**draft(where, sha256, whose, REVISION), **people, **changes}, approve=approve)

    def ranker(self, where: Path, document: object, **more: Any) -> ShadowRanker:
        return ShadowRanker(where, document, ShadowAuthority(self.authority), **more)


def measure(folder: Path) -> dict[str, Any]:
    """In a new process each time: the import and the first load happen once."""
    issuer, where, rest = Issuer(), folder / "arithmetic", peak_bytes()
    r = issuer.ranker(where, issuer.permit(where, arithmetic(where)))
    ready = peak_bytes()
    tasks = [s.task for s in frozen()[0] if len(s.task.candidates) > 1]
    found, whole = [], []
    for task in tasks:
        begin = time.perf_counter()
        found.append(r.compare(task, SCOPE, current=lambda t=task: revision_of(t), offered_sha256=offered(task)))  # type: ignore[misc]
        whole.append((time.perf_counter() - begin) * 1000)
    # The model alone with its gate, and the whole comparison with both scorers and three looks at the permission.
    score = [f.score_ms for f in found[1:]]
    return {
        "evidence": r.evidence, "tasks": len(tasks), "firstLoadMs": found[0].load_ms,
        "scoreP50Ms": quantile(score, 0.5), "scoreP95Ms": quantile(score, 0.95),
        "wholeP50Ms": quantile(whole[1:], 0.5), "wholeP95Ms": quantile(whole[1:], 0.95),
        "peakBytes": {"imports": rest, "ready": ready, "after": peak_bytes()}, "environment": environment(),
    }  # fmt: skip


def main(folder: Path, account: str = SCOPE.account, project: str = SCOPE.project or "") -> None:
    issuer, where = Issuer(revoked=(folder / "revoked").exists), folder / "arithmetic"
    digest = str(json.loads((where / "manifest.json").read_text())["sha256"]) if where.exists() else arithmetic(where)
    serve(worker(issuer.ranker(where, issuer.permit(where, digest, Scope(account, project)))))


if __name__ == "__main__":
    if sys.argv[1] == "--measure":
        print(json.dumps(measure(Path(sys.argv[2]))))
    else:
        main(Path(sys.argv[1]), *sys.argv[2:])
