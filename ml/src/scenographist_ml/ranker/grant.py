"""Permission to train. Issue 219 defines who gives it. Until then the only verifier says no."""

from collections.abc import Callable
from dataclasses import dataclass
from pathlib import Path

from ..errors import Refusal, need


@dataclass(frozen=True, slots=True)
class Request:
    """Exactly what would be trained on what. A permission for one of these is none for another."""

    recipe_sha256: str
    manifest_sha256: str
    code_revision: str
    #: Digest of the source files that run. A revision is only what the caller says.
    code_sha256: str
    #: Digest of the paused run to go on from, if any. Its folder cannot vouch for itself.
    resume_sha256: str | None = None
    purpose: str = "training"
    #: Name of the run, which is that of its folder. One permission is for one run.
    run: str = "run"


@dataclass(frozen=True, slots=True)
class Grant:
    reference: str
    request: Request
    #: Supplied by the reviewed authority, never by an output path or request.
    attempt_root: Path | None = None


type Verifier = Callable[[Request], Grant]


def no_authority(request: Request) -> Grant:
    raise Refusal("TRAINING_NOT_AUTHORIZED", "admission/v1 denies training, and issue 219 has not put anything in its place")


def permitted(request: Request, verifier: Verifier) -> Grant:
    grant = verifier(request)
    need(isinstance(grant, Grant) and grant.request == request and grant.reference, "TRAINING_NOT_AUTHORIZED", "a grant for something else")
    return grant
