"""What a ranking says about itself: which scorer ran, on which candidates, from which source.

The deterministic and the learned path write the same record. Everything that only learned weights have is null on the
deterministic path, so nobody can read one as the other.
"""

import platform
from collections.abc import Mapping
from typing import Final, Literal

from ..canonical import Json, digest_of
from ..data.features import CANDIDATE_FEATURES, FEATURE_VERSION, SCENE_FEATURES
from ..data.schema import Task
from ..errors import need
from .baseline import Response

RECEIPT_SCHEMA: Final = "scenographist-model.rank-receipt/v1"
#: What learned weights have to name. A receipt without one of these is refused, not filled in.
LEARNED_FIELDS: Final = frozenset({"model", "features", "scaler", "lineage", "grant"})
type Evidence = Literal["computed", "fixture", "model"]


def offered(task: Task) -> str:
    """Digest of the candidate set in the order in which it came."""
    return digest_of([c.to_json() for c in task.candidates])


def feature_schema() -> dict[str, Json]:
    names: Json = {"version": FEATURE_VERSION, "scene": list(SCENE_FEATURES), "candidate": list(CANDIDATE_FEATURES)}
    return {"version": FEATURE_VERSION, "sha256": digest_of(names)}


def receipt(
    task: Task, response: Response, *, evidence: Evidence, runtime: str, version: str, source_sha256: str,
    source_revision: str | None = None, learned: Mapping[str, Json] | None = None,
) -> dict[str, Json]:  # fmt: skip
    need(response.learned is (learned is not None), "RECEIPT_REFUSED", "learned weights are named exactly when they ran")
    need((evidence == "computed") is (learned is None), "RECEIPT_REFUSED", "computed evidence has no weights, and weights are not computed evidence")
    need(learned is None or set(learned) == LEARNED_FIELDS, "RECEIPT_REFUSED", "the weights do not say where they come from")
    rest: Mapping[str, Json] = learned or dict.fromkeys(LEARNED_FIELDS)
    at = response.revision
    return {
        "schema": RECEIPT_SCHEMA, "mode": "shadow" if learned else "deterministic", "evidence": evidence,
        "scorer": {"id": response.scorer, "learned": response.learned},
        "scene": {"id": at.scene, "baseRevision": at.revision, "sha256": at.sha256},
        "candidates": {"count": len(task.candidates), "sha256": offered(task)}, "responseSha256": response.digest(),
        "runtime": {"name": runtime, "version": version, "python": platform.python_version()},
        "source": {"sha256": source_sha256, "revision": source_revision}, **rest,
    }  # fmt: skip
