"""Reads a projection, or refuses all of it. Written by `src/research/projection.ts`.

A refusal says what kind of thing is wrong and never repeats the text.
"""

import re
from collections.abc import Mapping
from dataclasses import dataclass
from typing import Any, Final

from ..canonical import MAX_SAFE_INTEGER, canonical, digest_of, parse_json, sha256_hex
from ..errors import need

SCHEMA: Final = "sceno.model.research-projection/v1"
SERVED: Final = frozenset({"cite", "index", "embed", "evaluate"})
"""Training and export are not served, whatever a projection says about them."""
LIMITS: Final = {"items": 5_000, "bytes": 4 * 1024 * 1024, "text": 32 * 1024}
CLASSES: Final = frozenset({"public", "internal", "confidential", "licensed", "safety-critical"})

_HEX64: Final = re.compile(r"[0-9a-f]{64}")
_ID: Final = re.compile(r"c_[0-9a-f]{32}")
_PROJECT: Final = re.compile(r"[A-Za-z0-9][A-Za-z0-9._:-]{0,127}")
_TOP: Final = frozenset({"schema", "fixture", "project", "use", "epoch", "issuedAt", "expiresAt", "items", "digest"})
_ITEM: Final = frozenset(
    {
        *("id", "subject", "kind", "canonicalId", "revision", "locator", "text", "textSha256", "sources", "corrections"),
        *("license", "classification", "conflictGroup", "verification", "expiresAt"),
    }
)
_LOCATOR: Final = frozenset({"source", "startLine", "endLine", "revision"})


@dataclass(frozen=True, slots=True)
class Locator:
    source: str
    start_line: int | None
    end_line: int | None
    revision: str


@dataclass(frozen=True, slots=True)
class Item:
    id: str
    subject: str
    kind: str
    canonical_id: str
    revision: str
    locator: Locator
    text: str
    text_sha256: str
    sources: tuple[str, ...]
    corrections: tuple[str, ...]
    license: str | None
    classification: tuple[str, ...]
    conflict_group: str | None
    verification: str
    expires_at: int


@dataclass(frozen=True, slots=True)
class Projection:
    fixture: bool
    project: str
    use: str
    epoch: int
    issued_at: int
    expires_at: int
    items: tuple[Item, ...]
    digest: str


def _closed(value: Any, keys: frozenset[str]) -> Mapping[str, Any]:
    need(isinstance(value, dict) and value.keys() == keys, "PROJECTION_SHAPE", "the fields are not those of the contract")
    result: Mapping[str, Any] = value
    return result


def _text(value: Any, most: int = 512) -> str:
    need(isinstance(value, str) and 0 < len(value) <= most, "PROJECTION_SHAPE", "a text is missing, empty or too long")
    return str(value)


def _optional(value: Any) -> str | None:
    return None if value is None else _text(value)


def _hex(value: Any) -> str:
    need(isinstance(value, str) and _HEX64.fullmatch(value), "PROJECTION_SHAPE", "a digest is not a SHA-256")
    return str(value)


def _count(value: Any, least: int = 0) -> int:
    need(type(value) is int and least <= value <= MAX_SAFE_INTEGER, "PROJECTION_SHAPE", "a number is not a whole number in range")
    return int(value)


def _list(value: Any, most: int = 5_000) -> list[Any]:
    need(isinstance(value, list) and len(value) <= most, "PROJECTION_SHAPE", "a list is missing or too long")
    result: list[Any] = value
    return result


def _locator(value: Any) -> Locator:
    v = _closed(value, _LOCATOR)
    start, end = v["startLine"], v["endLine"]
    if start is None:
        need(end is None, "PROJECTION_SHAPE", "a place has an end and no start")
    else:
        need(_count(end, 1) >= _count(start, 1), "PROJECTION_SHAPE", "a place ends before it starts")
    return Locator(_text(v["source"]), start, end, _text(v["revision"]))


def _item(value: Any) -> Item:
    v = _closed(value, _ITEM)
    text = _text(v["text"], LIMITS["text"])
    need(sha256_hex(text.encode("utf-8", "surrogatepass")) == v["textSha256"], "PROJECTION_DIGEST", "a text is not the one its digest names")
    need(isinstance(v["id"], str) and _ID.fullmatch(v["id"]), "PROJECTION_SHAPE", "an id is malformed")
    need(
        (v["kind"], v["verification"]) in (("claim", "unverified"), ("symbol", "source-text")),
        "PROJECTION_SHAPE",
        "a claim is never more than unverified here",
    )
    sources = tuple(_hex(s) for s in _list(v["sources"]))
    need(sources, "PROJECTION_SHAPE", "an item without a source could not be withdrawn")
    classes = tuple(_text(c) for c in _list(v["classification"], len(CLASSES)))
    need(classes and CLASSES.issuperset(classes), "PROJECTION_SHAPE", "an item has no known class")
    return Item(
        id=v["id"],
        subject=_hex(v["subject"]),
        kind=v["kind"],
        canonical_id=_text(v["canonicalId"]),
        revision=_text(v["revision"]),
        locator=_locator(v["locator"]),
        text=text,
        text_sha256=v["textSha256"],
        sources=sources,
        corrections=tuple(_text(c) for c in _list(v["corrections"])),
        license=_optional(v["license"]),
        classification=classes,
        conflict_group=_optional(v["conflictGroup"]),
        verification=v["verification"],
        expires_at=_count(v["expiresAt"], 1),
    )


def read_projection(raw: bytes, *, project: str, use: str, now_ms: int) -> Projection:
    """`project`, `use` and the time come from the caller, never from the data."""
    need(use in SERVED, "USE_NOT_SERVED", "this use is not served")
    value = _closed(parse_json(raw, LIMITS["bytes"]), _TOP)
    need(value["schema"] == SCHEMA and isinstance(value["fixture"], bool), "PROJECTION_SHAPE", "another contract")
    # Two texts that read the same would have two digests, so only the canonical one is taken.
    need(canonical(value).encode("utf-8", "surrogatepass") == raw, "PROJECTION_NOT_CANONICAL", "the text is not canonical JSON")
    need(digest_of({k: v for k, v in value.items() if k != "digest"}) == value["digest"], "PROJECTION_DIGEST", "the projection was altered")
    need(isinstance(value["project"], str) and _PROJECT.fullmatch(value["project"]), "PROJECTION_SHAPE", "the project is malformed")
    need(value["project"] == project and value["use"] == use, "PROJECTION_SCOPE", "it is for another project or use")
    items = tuple(_item(i) for i in _list(value["items"], LIMITS["items"]))
    ids = [i.id for i in items]
    need(ids == sorted(set(ids)), "PROJECTION_SHAPE", "items are not in order, or one is there twice")
    expires = _count(value["expiresAt"], 1)
    need(expires == min((i.expires_at for i in items), default=MAX_SAFE_INTEGER), "PROJECTION_SHAPE", "the end does not follow from the items")
    issued = _count(value["issuedAt"])
    need(issued <= now_ms < expires, "RIGHTS_EXPIRED", "it is not valid at this time")
    return Projection(value["fixture"], project, use, _count(value["epoch"]), issued, expires, items, value["digest"])
