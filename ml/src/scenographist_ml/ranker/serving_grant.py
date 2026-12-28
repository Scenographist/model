"""A signed permission to run one trained ranker for one purpose (#339, #219), checked here and issued elsewhere.

A permission to train says nothing about scoring, and one to evaluate says nothing about answers for customers. So this
is a document of its own. It names the checkpoint by every digest that matters, the code and machine that run it, the
account and project, the budgets, the epoch and the end. It is read before a file of the checkpoint is opened, and again
before each score and before each score leaves.

Nothing here signs. Whether an authority counts is a reviewed change to `REVIEWED_SERVING`, and no option, variable or
request stands in for it. This module needs no PyTorch, so a refusal costs nothing.
"""

from __future__ import annotations

import base64
import time
import unicodedata
from collections.abc import Callable, Mapping
from dataclasses import asdict, dataclass
from typing import TYPE_CHECKING, Any

from ..canonical import Json, canonical, digest_of, parse_json, sha256_hex
from ..errors import Refusal

if TYPE_CHECKING:
    # Its module loads PyTorch.
    from .authority import Authority

GRANT_SCHEMA = "sceno.model.ranker-serving-grant/v1"
SIGNED_SCHEMA = "sceno.model.signed-ranker-serving-grant/v1"
MAX_GRANT_MS = 30 * 86_400_000
#: What a loaded ranker may do. `evaluation` compares it beside the present scorer, and its order reaches nobody.
PURPOSE = "evaluation"
#: Known by name, so that a grant for them is told apart from nonsense. None of them opens a ranker here.
OTHER_PURPOSES: Mapping[str, str] = {
    "training": "a permission to train is none to score",
    "production-serving": "nobody has decided about answers for customers (product issue 1183)",
}

#: Nobody has reviewed an authority for this. Changing this line needs the owner and an independent review.
REVIEWED_SERVING: Authority | None = None


@dataclass(frozen=True, slots=True)
class Artifact:
    """One checkpoint and where it comes from. Two that differ in one of these are two models."""

    modelId: str
    manifestSha256: str
    weightsSha256: str
    #: Mean and spread of each feature. They lie in the weights too, and are named so that a receipt can show them.
    scalerSha256: str
    featuresSha256: str
    recipeSha256: str
    dataManifestSha256: str
    trainingCodeSha256: str
    trainingGrant: str

    def to_json(self) -> dict[str, Json]:
        return dict(asdict(self))


@dataclass(frozen=True, slots=True)
class Use:
    """What this process wants to do, as the process knows it and not as a request says it."""

    accountId: str
    projectId: str
    #: Digest of the source that scores.
    buildSha256: str
    #: Digest of processor, Python and PyTorch. A function, because PyTorch loads only after the first questions.
    machine: Callable[[], str]
    purpose: str = PURPOSE


@dataclass(frozen=True, slots=True)
class Budgets:
    requests: int
    candidatesAtMost: int
    parametersAtMost: int
    residentBytesAtMost: int
    wallMsAtMost: int


@dataclass(frozen=True, slots=True)
class Granted:
    #: Digest of the grant, which receipts name.
    sha256: str
    epoch: int
    artifact: Artifact
    budgets: Budgets


def _no(code: str, reason: str) -> Refusal:
    return Refusal(code, reason)


def _closed(value: object, keys: tuple[str, ...]) -> Mapping[str, Any]:
    if not isinstance(value, Mapping) or set(value) != {*keys}:
        raise _no("SERVING_NOT_AUTHORIZED", "this is not a closed ranker-serving-grant/v1 document")
    return value


def _person(value: object) -> str:
    if not isinstance(value, str) or not 0 < len(value.strip()) <= 128:
        raise _no("SERVING_NOT_AUTHORIZED", "a person is not named")
    return unicodedata.normalize("NFKC", value).strip().lower()


def _hex(value: object) -> bool:
    return isinstance(value, str) and len(value) == 64 and set(value) <= set("0123456789abcdef")


def serving_message(grant: Mapping[str, Any]) -> bytes:
    """The exact bytes that are signed. The first line keeps a training grant from counting here, and this one there."""
    return f"{GRANT_SCHEMA}\n{canonical(grant)}".encode()


def _genuine(authority: Authority, key: object, message: bytes, signature: object) -> bool:
    from cryptography.exceptions import InvalidSignature  # noqa: PLC0415 - only a permission needs it
    from cryptography.hazmat.primitives.asymmetric.ed25519 import Ed25519PublicKey  # noqa: PLC0415
    from cryptography.hazmat.primitives.serialization import load_der_public_key  # noqa: PLC0415

    der = authority.keys.get(key) if isinstance(key, str) else None
    if der is None or sha256_hex(der) != key or not isinstance(signature, str):
        return False
    public = load_der_public_key(der)
    if not isinstance(public, Ed25519PublicKey):
        return False
    try:
        public.verify(base64.b64decode(signature, validate=True), message)
    except (InvalidSignature, ValueError):
        return False
    return True


def draft(artifact: Artifact, use: Use, budgets: Budgets) -> dict[str, Json]:
    """Everything of a grant that the checkpoint and the machine decide. What people decide is null, so it can't be
    signed by mistake."""
    return {
        "schema": GRANT_SCHEMA, "subject": "ranker-checkpoint", "purpose": use.purpose, "artifact": artifact.to_json(),
        "scope": {"accountId": use.accountId, "projectId": use.projectId},
        "runtime": {"buildSha256": use.buildSha256, "machine": use.machine(), "device": "cpu"},
        "budgets": dict(asdict(budgets)), "egress": "none",
        "requestedBy": None, "approvedBy": None, "reviewedBy": None, "epoch": None, "notBefore": None, "expiresAt": None,
    }  # fmt: skip


class Permission:
    """One signed grant for one use. Every question reads the authority again, so a withdrawal counts at once."""

    def __init__(
        self, document: object, use: Use, authority: Authority | None, *, now_ms: Callable[[], int] = lambda: time.time_ns() // 1_000_000,
    ) -> None:  # fmt: skip
        # A copy: whoever holds the document can't change it between two questions.
        self._document = canonical(document) if isinstance(document, Mapping) else None
        self.use, self._authority, self._now, self._spent = use, authority, now_ms, 0

    def check(self) -> Granted:
        authority, use = self._authority, self.use
        if authority is None:
            raise _no("SERVING_NOT_AUTHORIZED", "nobody has reviewed an authority for a learned ranker (#219)")
        if authority.stopped() is not False:
            raise _no("KILL_SWITCH", "the kill switch is on")
        if self._document is None:
            raise _no("SERVING_NOT_AUTHORIZED", "there is no permission")
        d = _closed(parse_json(self._document), ("schema", "keyId", "grant", "signature"))
        g = _closed(d["grant"], (
            "schema", "subject", "purpose", "artifact", "scope", "runtime", "budgets", "egress", "requestedBy", "approvedBy", "reviewedBy",
            "epoch", "notBefore", "expiresAt",
        ))  # fmt: skip
        # Nothing in it means anything before this.
        if d["schema"] != SIGNED_SCHEMA or not _genuine(authority, d["keyId"], serving_message(g), d["signature"]):
            raise _no("SIGNATURE_INVALID", "the authority did not sign this grant")
        if (g["schema"], g["subject"], g["egress"]) != (GRANT_SCHEMA, "ranker-checkpoint", "none"):
            raise _no("SERVING_NOT_AUTHORIZED", "a grant for something else")
        for wanted in (g["purpose"], use.purpose):
            if wanted != PURPOSE:
                raise _no("PURPOSE_REFUSED", OTHER_PURPOSES.get(wanted, "a purpose that nobody defined") if isinstance(wanted, str) else "no purpose")
        if g["scope"] != {"accountId": use.accountId, "projectId": use.projectId}:
            raise _no("SCOPE_MISMATCH", "a grant for another account or project")
        start, end = g["notBefore"], g["expiresAt"]
        if type(start) is not int or type(end) is not int or not 0 < end - start <= MAX_GRANT_MS or not start <= self._now() < end:
            raise _no("GRANT_EXPIRED", "the grant is not valid now")
        if type(g["epoch"]) is not int or g["epoch"] != authority.epoch():
            raise _no("GRANT_REVOKED", "the grant was revoked")
        asked = _person(g["requestedBy"])
        if asked in (_person(g["approvedBy"]), _person(g["reviewedBy"])):
            raise _no("SERVING_NOT_AUTHORIZED", "whoever asked cannot approve or review")
        digest = digest_of(dict(g))
        if authority.approved(digest) is not True:
            raise _no("SERVING_NOT_AUTHORIZED", "the owner has not approved this exact grant")
        budgets = _budgets(g["budgets"])
        artifact = _artifact(g["artifact"])
        # Last, because it is the first question that loads PyTorch.
        if g["runtime"] != {"buildSha256": use.buildSha256, "machine": use.machine(), "device": "cpu"}:
            raise _no("RUNTIME_MISMATCH", "a grant for other code or another machine")
        return Granted(digest, g["epoch"], artifact, budgets)

    def spend(self) -> Granted:
        """One request. A refused or failed one counts too, because it used the machine."""
        granted = self.check()
        if self._spent >= granted.budgets.requests:
            raise _no("BUDGET_SPENT", f"all {granted.budgets.requests} requests of this grant were used in this process")
        self._spent += 1
        return granted


def _budgets(value: object) -> Budgets:
    b = _closed(value, tuple(Budgets.__dataclass_fields__))
    if not all(type(v) is int and 0 < v < 2**53 for v in b.values()):
        raise _no("SERVING_NOT_AUTHORIZED", "a budget is a whole number above 0")
    return Budgets(**b)


def _artifact(value: object) -> Artifact:
    a = _closed(value, tuple(Artifact.__dataclass_fields__))
    named = all(isinstance(a[k], str) and a[k] for k in ("modelId", "trainingGrant"))
    if not named or not all(_hex(v) for k, v in a.items() if k.endswith("Sha256")):
        raise _no("SERVING_NOT_AUTHORIZED", "the checkpoint is not named by its digests")
    return Artifact(**a)
