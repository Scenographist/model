"""What a result from a picture rests on, and whether that still holds.

A length, a place or a camera pose is about one file, one right to use it, one revision of a scene and, for a photo or a
render, one camera. When any of them is no longer the same, the result isn't wrong in a way that one could see. So it
carries all of them, and whoever uses it asks again.
"""

import re
from collections.abc import Callable
from dataclasses import dataclass
from typing import Literal

from ..canonical import Json, digest_of
from ..errors import need
from .align import PageTransform
from .camera import Camera, Pose
from .measure import Evidence
from .observe import Source

_HEX = re.compile(r"[0-9a-f]{64}")
type Kind = Literal["length", "page-transform", "camera-pose"]
type Broken = Literal[
    "reference-withdrawn", "reference-changed", "wrong-project", "rights-changed", "rights-expired", "rights-unknown", "wrong-purpose",
    "scene-changed", "camera-changed",
]  # fmt: skip


@dataclass(frozen=True, slots=True)
class Reference:
    """A picture or drawing as whoever keeps the rights knows it now. This module never makes one up."""

    project: str
    asset: str
    sha256: str
    #: Digest of the record that permits the use. None when nobody knows of one.
    grant_sha256: str | None
    purposes: frozenset[str]
    #: Seconds since 1970. None when the right has no end.
    until: int | None


@dataclass(frozen=True, slots=True)
class Subject:
    """What the picture shows."""

    scene: str
    revision: int
    scene_sha256: str
    camera: Camera | None = None

    def camera_sha256(self) -> str | None:
        c = self.camera
        return None if c is None else digest_of([c.id, c.fx, c.fy, c.cx, c.cy, list(c.position), c.yaw, c.pitch])


@dataclass(frozen=True, slots=True)
class Bound:
    kind: Kind
    result: Json
    project: str
    asset: str
    source_sha256: str
    page: int
    grant_sha256: str
    purpose: str
    scene: str
    revision: int
    scene_sha256: str
    camera_sha256: str | None

    def to_json(self) -> dict[str, Json]:
        return {
            "schema": "scenographist-model.bound-observation/v1", "kind": self.kind, "result": self.result, "authoritative": False,
            "reference": {"project": self.project, "asset": self.asset, "sha256": self.source_sha256, "page": self.page,
                          "grantSha256": self.grant_sha256, "purpose": self.purpose},
            "subject": {"scene": self.scene, "revision": self.revision, "sceneSha256": self.scene_sha256, "cameraSha256": self.camera_sha256},
        }  # fmt: skip

    def digest(self) -> str:
        return digest_of(self.to_json())


def _rights(r: Reference, purpose: str, now: int) -> Broken | None:
    if r.grant_sha256 is None:
        return "rights-unknown"
    if r.until is not None and now >= r.until:
        return "rights-expired"
    return None if purpose in r.purposes else "wrong-purpose"


def bind(result: Evidence | PageTransform | Pose, source: Source, reference: Reference, subject: Subject, *, purpose: str, now: int) -> Bound:
    """Refuses a result that was already without a right, or that was made for another page, scene or camera."""
    need(
        (source.project, source.asset, source.sha256) == (reference.project, reference.asset, reference.sha256), "REFERENCE_MISMATCH", "another file"
    )
    broken = _rights(reference, purpose, now)
    need(broken is None, "NOT_AUTHORIZED", broken or "")
    grant = reference.grant_sha256 or ""
    need(_HEX.fullmatch(grant) and _HEX.fullmatch(subject.scene_sha256) and subject.revision >= 0, "BINDING_REFUSED", "a digest or a revision")
    kind: Kind = "length"
    if isinstance(result, PageTransform):
        kind = "page-transform"
        need((result.source_sha256, result.page) == (source.sha256, source.page), "REFERENCE_MISMATCH", "a transform of another page")
        need(result.scene_sha256 == subject.scene_sha256, "SUBJECT_MISMATCH", "a transform into another revision")
    elif isinstance(result, Pose):
        kind = "camera-pose"
        # The pose was found from the camera of the scene, so that one has to be named.
        need(subject.camera is not None and subject.camera.id == result.camera.id, "SUBJECT_MISMATCH", "a pose of another camera")
    return Bound(
        kind, result.to_json(), source.project, source.asset, source.sha256, source.page, grant, purpose,
        subject.scene, subject.revision, subject.scene_sha256, subject.camera_sha256(),
    )  # fmt: skip


def broken(b: Bound, current: Callable[[str], Reference | None], subject: Subject, now: int) -> Broken | None:
    """Why a result may not be used any more, or None. `current` is asked for the reference as it is now."""
    r = current(b.asset)
    if r is None:
        return "reference-withdrawn"
    if r.project != b.project:
        return "wrong-project"
    if r.sha256 != b.source_sha256:
        return "reference-changed"
    if (reason := _rights(r, b.purpose, now)) is not None:
        return reason
    if r.grant_sha256 != b.grant_sha256:
        return "rights-changed"
    if (subject.scene, subject.revision, subject.scene_sha256) != (b.scene, b.revision, b.scene_sha256):
        return "scene-changed"
    return None if subject.camera_sha256() == b.camera_sha256 else "camera-changed"
