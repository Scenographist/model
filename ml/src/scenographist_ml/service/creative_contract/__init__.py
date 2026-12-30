"""Offline capability and receipt checks for a possible paired creative contract.

These are typed fixture inputs at the negotiation boundary. No wire format,
decoder, storage service, quota authority or transport lives here.
"""

from __future__ import annotations

import re
from collections.abc import Callable, Mapping
from dataclasses import dataclass
from threading import Lock
from typing import Final, Literal

from ...canonical import Json, digest_of, sha256_hex
from ...errors import need

type Media = Literal["image", "sketch", "plan", "document", "audio", "video"]
type Purpose = Literal["design-reference", "geometry-reference"]
type Transform = Literal["observe", "crop", "sample"]
type ResultKind = Literal["observation", "proposal"]
type Availability = Literal["ready", "metadata-only", "unavailable"]

_MIME: Final[Mapping[Media, frozenset[str]]] = {
    "image": frozenset({"image/png", "image/jpeg"}),
    "sketch": frozenset({"image/png", "image/jpeg"}),
    "plan": frozenset({"application/pdf", "application/json"}),
    "document": frozenset({"application/pdf", "text/plain"}),
    "audio": frozenset({"audio/wav", "audio/mpeg"}),
    "video": frozenset({"video/mp4"}),
}
_ID = re.compile(r"[a-zA-Z0-9][a-zA-Z0-9_-]{0,99}")
_HASH = re.compile(r"[0-9a-f]{64}")


@dataclass(frozen=True, slots=True)
class Scope:
    account: str
    project: str
    request: str
    request_digest: str
    step: str
    scene: str
    plan: str
    epoch: int
    purpose: Purpose

    def digest(self) -> str:
        return digest_of([self.account, self.project, self.request, self.request_digest, self.step, self.scene, self.plan, self.epoch, self.purpose])


@dataclass(frozen=True, slots=True)
class Region:
    unit: Literal["page", "ms", "pixel-row"]
    start: int
    end: int


@dataclass(frozen=True, slots=True)
class Reference:
    id: str
    sha256: str
    scope: Scope
    media: Media
    mime: str
    transform: Transform
    expires_ms: int
    bytes: int
    decoded_limit: int
    provenance: str
    region: Region | None = None

    def receipt(self) -> str:
        area: Json = None if self.region is None else [self.region.unit, self.region.start, self.region.end]
        return digest_of([
            self.id, self.sha256, self.scope.digest(), self.media, self.mime, self.transform,
            self.expires_ms, self.bytes, self.decoded_limit, self.provenance, area,
        ])  # fmt: skip


@dataclass(frozen=True, slots=True)
class Limits:
    assets: int
    encoded: int
    decoded: int
    text: int

    def intersect(self, other: Limits) -> Limits:
        return Limits(min(self.assets, other.assets), min(self.encoded, other.encoded), min(self.decoded, other.decoded), min(self.text, other.text))


@dataclass(frozen=True, slots=True)
class Peer:
    versions: frozenset[int]
    results: frozenset[ResultKind]
    limits: Limits


@dataclass(frozen=True, slots=True)
class Work:
    scope: Scope
    references: tuple[Reference, ...]
    result: ResultKind
    text_bytes: int


@dataclass(frozen=True, slots=True)
class Decoded:
    """A trusted resolver's measured result. The fixture never decodes media itself."""

    encoded: bytes
    decoded_bytes: int


@dataclass(frozen=True, slots=True)
class Offer:
    version: int
    work: Work
    limits: Limits
    transferred: int
    decoded: int

    def digest(self) -> str:
        w = self.work
        return digest_of([
            self.version, w.scope.digest(), w.result, w.text_bytes, [r.receipt() for r in w.references],
            [self.limits.assets, self.limits.encoded, self.limits.decoded, self.limits.text], self.transferred, self.decoded,
        ])  # fmt: skip


@dataclass(frozen=True, slots=True)
class Answer:
    request: str
    offer: str
    result: ResultKind
    referenced: tuple[str, ...]
    content_digest: str
    output_bytes: int


type Check = Callable[[Scope, Reference], bool]


def _available(work: Work, current: Callable[[], Scope], cancelled: Callable[[], bool]) -> None:
    need(not cancelled(), "CANCELLED", "the request was cancelled")
    need(current() == work.scope, "STALE_PLAN", "the request scope changed")


def _rights(work: Work, allowed: Check, now_ms: Callable[[], int]) -> None:
    for ref in work.references:
        need(ref.scope == work.scope and now_ms() < ref.expires_ms, "REFERENCE_SCOPE", "the reference is outside this live request")
        need(allowed(work.scope, ref), "REFERENCE_WITHDRAWN", "the reference is no longer authorized")


def prepare(
    work: Work,
    client: Peer,
    policy: Peer,
    inventory: Mapping[Media, Availability],
    *,
    current: Callable[[], Scope],
    cancelled: Callable[[], bool],
    allowed: Check,
    now_ms: Callable[[], int],
    resolve: Callable[[Reference], Decoded],
) -> Offer:
    """Negotiate and preflight the complete request before the first trusted read."""
    _available(work, current, cancelled)
    s = work.scope
    need(all(_ID.fullmatch(i) for i in (s.account, s.project, s.request, s.step))
        and all(_HASH.fullmatch(h) for h in (s.scene, s.plan, s.request_digest))
        and s.epoch >= 0,
         "SCOPE_REFUSED", "invalid request scope")  # fmt: skip
    version = 2 if work.references or work.result == "proposal" else 1
    need(version in client.versions & policy.versions, "VERSION_UNSUPPORTED", "the required version is unavailable")
    need(work.result in client.results & policy.results, "RESULT_UNSUPPORTED", "the required result is unavailable")
    limits = client.limits.intersect(policy.limits)
    need(
        len(work.references) <= limits.assets and 0 <= work.text_bytes <= limits.text
        and sum(r.bytes for r in work.references) <= limits.encoded
        and sum(r.decoded_limit for r in work.references) <= limits.decoded,
        "CONTEXT_LIMIT", "the declared input does not fit",
    )  # fmt: skip
    need(len({r.id for r in work.references}) == len(work.references), "REFERENCE_DUPLICATE", "duplicate source handle")
    for ref in work.references:
        need(_ID.fullmatch(ref.id) and _HASH.fullmatch(ref.sha256) and _HASH.fullmatch(ref.provenance), "REFERENCE_SHAPE", "invalid source handle")
        need(ref.mime in _MIME.get(ref.media, ()), "MEDIA_UNSUPPORTED", "the media type is unsupported")
        need(ref.bytes > 0 and ref.decoded_limit > 0, "CONTEXT_LIMIT", "invalid source bounds")
        need(inventory.get(ref.media) == "ready", "CAPABILITY_UNAVAILABLE", "the requested media is not ready")
        if ref.region is not None:
            _region(ref)
        else:
            need(ref.transform == "observe", "REGION_REFUSED", "a bounded transform requires a region")

    _rights(work, allowed, now_ms)
    transferred = decoded = 0
    for ref in work.references:
        _available(work, current, cancelled)
        _rights(work, allowed, now_ms)
        data = resolve(ref)
        need(len(data.encoded) == ref.bytes and sha256_hex(data.encoded) == ref.sha256, "REFERENCE_DIGEST", "the returned bytes differ")
        need(0 < data.decoded_bytes <= ref.decoded_limit, "DECODE_LIMIT", "the returned decode exceeds the approved bound")
        transferred += len(data.encoded)
        decoded += data.decoded_bytes
        del data
    _available(work, current, cancelled)
    _rights(work, allowed, now_ms)
    return Offer(version, work, limits, transferred, decoded)


def _region(ref: Reference) -> None:
    r = ref.region
    need(r is not None and 0 <= r.start < r.end, "REGION_REFUSED", "the source region is invalid")
    if r is not None:
        kind, transform = {
            "page": (ref.media in {"document", "plan"}, "sample"),
            "ms": (ref.media in {"audio", "video"}, "sample"),
            "pixel-row": (ref.media in {"image", "sketch"}, "crop"),
        }.get(r.unit, (False, None))
        need(kind and ref.transform == transform, "REGION_REFUSED", "the region is incompatible with the authorized transform")


class Receipt:
    """Single-use acceptance in an offline fixture. The owning service would persist its own receipt."""

    def __init__(self, offer: Offer) -> None:
        self.offer = offer
        self._used = False
        self._lock = Lock()

    def accept(
        self,
        answer: Answer,
        *,
        current: Callable[[], Scope],
        cancelled: Callable[[], bool],
        allowed: Check,
        now_ms: Callable[[], int],
    ) -> Answer:
        offer = self.offer
        work = offer.work
        with self._lock:
            need(not self._used, "DUPLICATE_RESPONSE", "this offer already accepted a response")
            _available(work, current, cancelled)
            _rights(work, allowed, now_ms)
            need(
                answer.request == work.scope.request and answer.offer == offer.digest() and answer.result == work.result,
                "RESPONSE_SCOPE",
                "this response does not belong to the offer",
            )
            need(
                len(set(answer.referenced)) == len(answer.referenced) and set(answer.referenced) <= {r.id for r in work.references},
                "RESPONSE_REFERENCE",
                "the answer used a source outside its offer",
            )
            need(
                _HASH.fullmatch(answer.content_digest) and 0 <= answer.output_bytes <= offer.limits.text,
                "RESPONSE_LIMIT",
                "the response digest or size is invalid",
            )
            _available(work, current, cancelled)
            _rights(work, allowed, now_ms)
            self._used = True
            return answer
