"""A signed permission for one training run (#219), checked here and issued elsewhere.

The product's admission and `native-grant/v1` allow no training: an inference runtime refuses that purpose always. This
is the same kind of document for the other side, signed in the same way: Ed25519 over a line that names the schema and
then canonical JSON, by a key that is known by the digest of its public part. This repository can check one. Whether an
authority counts is a reviewed change to `REVIEWED_AUTHORITY`, and no option or variable stands in for it.
"""

import base64
import os
import platform
import subprocess
import time
import unicodedata
from collections.abc import Callable, Mapping
from dataclasses import dataclass
from pathlib import Path
from typing import TYPE_CHECKING, Any

from ..canonical import Json, canonical, digest_of, sha256_hex
from ..errors import Refusal, need
from .grant import Grant, Request, Verifier

if TYPE_CHECKING:
    # Checking a signature alone does not require PyTorch.
    from .config import Recipe

GRANT_SCHEMA = "sceno.model.training-grant/v1"
SIGNED_SCHEMA = "sceno.model.signed-training-grant/v1"
MAX_GRANT_MS = 90 * 86_400_000


@dataclass(frozen=True, slots=True)
class NativeVerifier:
    """An explicitly reviewed immutable executable, not an option or an environment variable."""

    executable: Path
    sha256: str

    def verify(self, der: bytes, signature: bytes, message: bytes) -> bool:
        # The deployment directory must be protected against untrusted writes, including during execution.
        if len(der) != 44 or len(signature) != 64 or len(message) > 2 * 1024 * 1024:
            return False
        frame = b"SCNGRNT1" + der + signature + len(message).to_bytes(4, "big") + message
        try:
            if not self.executable.is_absolute() or self.executable.resolve(strict=True) != self.executable:
                return False
            if not self.executable.is_file():
                return False
            with self.executable.open("rb") as binary:
                content = binary.read(32 * 1024 * 1024 + 1)
            if len(content) > 32 * 1024 * 1024 or sha256_hex(content) != self.sha256:
                return False
            result = subprocess.run(  # noqa: S603 - a reviewed, digest-pinned executable, never supplied by a caller
                [str(self.executable)], input=frame, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL,
                env={}, timeout=5, check=False,
            )  # fmt: skip
        except (OSError, ValueError, RuntimeError, subprocess.SubprocessError):
            return False
        return result.returncode == 0


@dataclass(frozen=True, slots=True)
class Authority:
    """Who issues grants, and what it says now. Every answer is read again for every check."""

    #: Key id to the public key, as SPKI in DER.
    keys: Mapping[str, bytes]
    #: Any revocation raises it, which retires every older grant.
    epoch: Callable[[], int]
    #: Whether the owner approved this exact grant, by its digest.
    approved: Callable[[str], bool]
    #: The kill switch. Anything but `False` stops everything.
    stopped: Callable[[], bool]
    #: Reviewed native verifier; no fallback is allowed.
    native_verifier: NativeVerifier | None = None
    #: One durable private store for attempts in this authority's scope.
    attempt_root: Path | None = None


#: Nobody has reviewed an authority for training. Changing this line needs the owner and an independent review.
REVIEWED_AUTHORITY: Authority | None = None


def machine_fingerprint() -> str:
    """What the numbers depend on: the kind of processor, how many, and the versions. No name of a host or a person."""
    import torch  # noqa: PLC0415

    facts: dict[str, Json] = {
        "machine": platform.machine(), "system": platform.system(), "processors": os.cpu_count(),
        "python": platform.python_version(), "torch": str(torch.__version__),
    }  # fmt: skip
    return digest_of(facts)


def _closed(value: object, keys: tuple[str, ...]) -> Mapping[str, Any]:
    if not isinstance(value, Mapping) or set(value) != {*keys}:
        raise Refusal("TRAINING_NOT_AUTHORIZED", "this is not a closed training-grant/v1 document")
    return value


def _hex(value: object, length: int = 64) -> bool:
    return isinstance(value, str) and len(value) == length and set(value) <= set("0123456789abcdef")


def person(value: object, code: str = "TRAINING_NOT_AUTHORIZED") -> str:
    need(isinstance(value, str) and 0 < len(value) <= 128, code, "a person is not named")
    return unicodedata.normalize("NFKC", str(value)).lower()


def request_json(request: Request) -> dict[str, Json]:
    return {
        "recipeSha256": request.recipe_sha256, "dataManifestSha256": request.manifest_sha256, "codeRevision": request.code_revision,
        "codeSha256": request.code_sha256, "resumeSha256": request.resume_sha256, "run": request.run,
    }  # fmt: skip


def draft(request: Request, recipe: "Recipe") -> dict[str, Json]:
    """Everything of a grant that the run decides. What people decide is null, so this can't be signed by mistake."""
    return {
        "schema": GRANT_SCHEMA, "subject": "training-run", "purpose": request.purpose, "request": request_json(request),
        "dataRights": {"basis": "authored-synthetic", "permits": ["training"], "reviewedBy": None},
        "machine": {"fingerprint": machine_fingerprint(), "device": "cpu"},
        "budgets": {"steps": recipe.maxSteps, "seconds": recipe.maxSeconds, "parametersAtMost": 100_000}, "egress": "none",
        "requestedBy": None, "approvedBy": None, "epoch": None, "notBefore": None, "expiresAt": None,
    }  # fmt: skip


def grant_message(grant: Mapping[str, Any], schema: str = GRANT_SCHEMA) -> bytes:
    """The exact bytes that are signed. The first line keeps a signature from counting for another kind of document."""
    return f"{schema}\n{canonical(grant)}".encode()


def key_id(spki_der: bytes) -> str:
    return sha256_hex(spki_der)


def genuine(authority: Authority, key: object, grant: Mapping[str, Any], signature: object, schema: str = GRANT_SCHEMA) -> bool:
    if schema not in (GRANT_SCHEMA, "sceno.model.ranker-shadow-grant/v1"):
        return False
    der = authority.keys.get(key) if isinstance(key, str) else None
    verifier = authority.native_verifier
    if verifier is None or der is None or key_id(der) != key or not isinstance(signature, str) or len(signature) != 88:
        return False
    try:
        decoded = base64.b64decode(signature, validate=True)
        if len(decoded) != 64 or base64.b64encode(decoded).decode("ascii") != signature:
            return False
        message = grant_message(grant, schema)
    except (ValueError, TypeError, UnicodeError):
        return False
    return verifier.verify(der, decoded, message)


def signed(
    document: object, recipe: "Recipe", authority: Authority | None, *,
    parameters: int, fingerprint: str | None = None, now_ms: Callable[[], int] = lambda: time.time_ns() // 1_000_000,
) -> Verifier:  # fmt: skip
    """A verifier for `train`. It checks everything again each time it is asked, so a withdrawal counts at once."""

    def no(reason: str) -> Refusal:
        return Refusal("TRAINING_NOT_AUTHORIZED", reason)

    def check(request: Request) -> Grant:
        if authority is None:
            raise no("nobody has reviewed an authority for training (#219)")
        if authority.stopped() is not False:
            raise no("the kill switch is on")
        d = _closed(document, ("schema", "keyId", "grant", "signature"))
        g = _closed(d["grant"], (
            "schema", "subject", "purpose", "request", "dataRights", "machine", "budgets", "egress", "requestedBy", "approvedBy", "epoch",
            "notBefore", "expiresAt",
        ))  # fmt: skip
        # Nothing in it means anything before this.
        if d["schema"] != SIGNED_SCHEMA or not genuine(authority, d["keyId"], g, d["signature"]):
            raise no("the authority did not sign this grant")
        kind = (g["schema"], g["subject"], g["purpose"], g["egress"])
        if kind != (GRANT_SCHEMA, "training-run", "training", "none") or request.purpose != "training":
            raise no("a grant for another purpose")
        if g["request"] != request_json(request) or recipe.digest() != request.recipe_sha256:
            raise no("a grant for another run, recipe, data set, code or paused run")
        rights = _closed(g["dataRights"], ("basis", "permits", "reviewedBy"))
        if rights["basis"] != "authored-synthetic" or rights["permits"] != ["training"]:
            raise no("the data may not be used for training")
        asked = person(g["requestedBy"])
        if asked in (person(g["approvedBy"]), person(rights["reviewedBy"])):
            raise no("whoever asked cannot approve or review")
        here = {"fingerprint": fingerprint or machine_fingerprint(), "device": "cpu"}
        if g["machine"] != here:
            raise no("a grant for another machine")
        limits = _closed(g["budgets"], ("steps", "seconds", "parametersAtMost"))
        needed = {"steps": recipe.maxSteps, "seconds": recipe.maxSeconds, "parametersAtMost": parameters}
        if not all(type(limits[k]) is int and v <= limits[k] for k, v in needed.items()):
            raise no("the recipe wants more than the grant allows")
        start, end = g["notBefore"], g["expiresAt"]
        if type(start) is not int or type(end) is not int or not 0 < end - start <= MAX_GRANT_MS or not start <= now_ms() < end:
            raise no("the grant is not valid now")
        digest = digest_of(dict(g))
        if authority.approved(digest) is not True:
            raise no("the owner has not approved this exact grant")
        if type(g["epoch"]) is not int or g["epoch"] != authority.epoch():
            raise no("the grant was revoked")
        return Grant(digest, request, authority.attempt_root)

    return check
