"""Reads a scene context, or refuses all of it. Written by `src/scene/context`.

Nothing here reads a scene, a file or a store. A planner gets these items and the
list of what is missing, and nothing else. A refusal never repeats a text.
"""

import json
import re
from collections.abc import Mapping
from dataclasses import dataclass
from typing import Any, Final, Literal

from ..canonical import MAX_SAFE_INTEGER, Json, canonical, digest_of, parse_json
from ..errors import need

SCHEMA: Final = "sceno.model.scene-context/v1"
PURPOSES: Final = frozenset({"answer", "plan", "engineer"})
LIMITS: Final = {
    "bytes": 1024 * 1024,
    "items": 64,
    "characters": 48_000,
    "missing": 128,
    "question": 1_000,
    "choices": 10,
    "places": 10,
    "lifetime_ms": 60_000,
}
LOCALES: Final = frozenset({"en", "fr", "tr", "ar"})
KINDS: Final[Mapping[str, tuple[str, str, str]]] = {
    "scene-fact": ("S", "computed", "scene-access"),
    "asset-right": ("A", "computed", "asset-record"),
    "research": ("R", "untrusted-text", "use-record"),
    "code": ("C", "untrusted-text", "repository-access"),
}

# As in `basisOf` of src/scene/context/index.ts, which says what the words mean.
SUPPLIED: Final = frozenset({"position", "dimension", "hierarchy", "surface", "asset", "world", "ancestors", "children"})
COMPUTED: Final = frozenset(
    {
        "distance", "relation", "in-frame", "constraints", "camera", "affected-cues", "cue", "compare", "deliverables", "approval",
        "conflicts", "local", "relative", "bounds", "centre-distance", "clear-gap", "cues", "rule",
        "rules", "on-line",
    }
)  # fmt: skip

_HEX64: Final = re.compile(r"[0-9a-f]{64}")
_HALF: Final = re.compile("[\ud800-\udfff]")
_TOP: Final = frozenset({"schema", "purpose", "scene", "question", "epoch", "issuedAt", "expiresAt", "items", "missing", "answerable", "digest"})
_SCENE: Final = frozenset({"projectId", "sceneId", "takeId", "revision", "sha256", "graphSha256"})
_ITEM: Final = frozenset({"id", "kind", "trust", "text", "wording", "source", "rights", "dispute", "alsoAt"})
_SOURCE: Final = frozenset({"ref", "revision", "sha256", "lines"})
_RIGHTS: Final = frozenset({"basis", "license", "expiresAt"})
_MISSING: Final = frozenset({"code", "subject", "choices", "count"})


@dataclass(frozen=True, slots=True)
class Scene:
    project: str
    scene: str
    take: str | None
    revision: int
    sha256: str
    graph_sha256: str


@dataclass(frozen=True, slots=True)
class Item:
    id: str
    kind: str
    computed: bool
    """False for every text that somebody wrote. Such a text is no order and no measurement."""
    text: str
    wording: str | None
    """Sentences of the scene query, and what `given:1` in the text stands for. People chose those names, so they are read like any other text."""
    ref: str
    revision: str
    sha256: str
    lines: tuple[int, int] | None
    license: str | None
    expires_at: int | None
    dispute: str | None
    """Items with the same name here contradict each other, and all of them are here."""
    also_at: tuple[str, ...]

    @property
    def basis(self) -> Literal["supplied", "computed", "inferred"]:
        """What stands behind it. A query that nobody has put in a list counts as inferred. What is unavailable is under `missing`."""
        query = self.ref.removeprefix("scene:").removeprefix("native:")
        if self.kind != "scene-fact" or query in SUPPLIED:
            return "supplied"
        return "computed" if query in COMPUTED else "inferred"


@dataclass(frozen=True, slots=True)
class Missing:
    code: str
    subject: str
    choices: tuple[str, ...]
    count: int


@dataclass(frozen=True, slots=True)
class SceneContext:
    purpose: str
    scene: Scene
    question: str
    locale: str
    epoch: int
    expires_at: int
    items: tuple[Item, ...]
    missing: tuple[Missing, ...]
    answerable: bool
    digest: str

    def item(self, cited: str) -> Item:
        """What an id stands for. An id that is not here was made up."""
        found = [i for i in self.items if i.id == cited]
        need(found, "SOURCE_UNKNOWN", "the context has no such item")
        return found[0]

    def measured(self, cited: str) -> Item:
        """The same, for a sentence that states a number or a state of the scene."""
        item = self.item(cited)
        need(item.kind == "scene-fact", "NOT_A_MEASUREMENT", "only a computed fact carries a measurement")
        return item


def _closed(value: Any, keys: frozenset[str]) -> Mapping[str, Any]:
    need(isinstance(value, dict) and value.keys() == keys, "CONTEXT_SHAPE", "the fields are not those of the contract")
    result: Mapping[str, Any] = value
    return result


def _text(value: Any, most: int = 512, least: int = 1) -> str:
    need(isinstance(value, str) and least <= len(value) <= most, "CONTEXT_SHAPE", "a text is missing, empty or too long")
    return str(value)


def _optional(value: Any) -> str | None:
    return None if value is None else _text(value)


def _hex(value: Any) -> str:
    need(isinstance(value, str) and _HEX64.fullmatch(value), "CONTEXT_SHAPE", "a digest is not a SHA-256")
    return str(value)


def _count(value: Any, least: int = 0) -> int:
    need(type(value) is int and least <= value <= MAX_SAFE_INTEGER, "CONTEXT_SHAPE", "a number is not a whole number in range")
    return int(value)


def _list(value: Any, most: int) -> list[Any]:
    need(isinstance(value, list) and len(value) <= most, "CONTEXT_SHAPE", "a list is missing or too long")
    result: list[Any] = value
    return result


def _flag(value: Any) -> bool:
    need(isinstance(value, bool), "CONTEXT_SHAPE", "a flag is not true or false")
    return bool(value)


def _item(value: Any, counts: dict[str, int]) -> Item:
    v = _closed(value, _ITEM)
    source, rights = _closed(v["source"], _SOURCE), _closed(v["rights"], _RIGHTS)
    kind = _text(v["kind"])
    need(kind in KINDS, "CONTEXT_SHAPE", "an unknown kind of item")
    letter, trust, basis = KINDS[kind]
    counts[letter] = counts.get(letter, 0) + 1
    # The trust follows from the kind, so no text can call itself computed.
    need((v["trust"], rights["basis"], v["id"]) == (trust, basis, f"{letter}{counts[letter]}"), "CONTEXT_SHAPE", "an item does not fit its kind")
    lines = source["lines"]
    if lines is not None:
        need(len(_list(lines, 2)) == 2, "CONTEXT_SHAPE", "a place needs a first and a last line")
        first, last = _count(lines[0], 1), _count(lines[1], 1)
        need(first <= last, "CONTEXT_SHAPE", "a place ends before it starts")
        lines = (first, last)
    return Item(
        id=str(v["id"]),
        kind=kind,
        computed=trust == "computed",
        text=_text(v["text"], LIMITS["characters"]),
        wording=None if v["wording"] is None else _text(v["wording"], LIMITS["characters"]),
        ref=_text(source["ref"]),
        revision=_text(source["revision"]),
        sha256=_hex(source["sha256"]),
        lines=lines,
        license=_optional(rights["license"]),
        expires_at=None if rights["expiresAt"] is None else _count(rights["expiresAt"]),
        dispute=_optional(v["dispute"]),
        also_at=tuple(_text(a) for a in _list(v["alsoAt"], LIMITS["places"])),
    )


def _missing(value: Any) -> Missing:
    v = _closed(value, _MISSING)
    return Missing(_text(v["code"]), _text(v["subject"]), tuple(_text(c) for c in _list(v["choices"], LIMITS["choices"])), _count(v["count"], 1))


def read_context(raw: bytes, *, project: str, scene: str, revision: int, scene_sha256: str, purpose: str, epoch: int, now_ms: int) -> SceneContext:
    """`project` comes from the authenticated frame of #222. The rest is what the caller asked for."""
    need(len(raw) <= LIMITS["bytes"], "CONTEXT_TOO_LARGE", "the context is too large")
    value = _closed(parse_json(raw), _TOP)
    need(not _HALF.search(json.dumps(value, ensure_ascii=False)), "CONTEXT_SHAPE", "a text is not well-formed")
    need(value["schema"] == SCHEMA, "CONTEXT_SHAPE", "another contract")
    need(
        digest_of({k: v for k, v in value.items() if k != "digest"}) == value["digest"],
        "CONTEXT_DIGEST",
        "the context is not the one its digest names",
    )
    s, question = _closed(value["scene"], _SCENE), _closed(value["question"], frozenset({"text", "locale"}))
    held = Scene(_text(s["projectId"]), _text(s["sceneId"]), _optional(s["takeId"]), _count(s["revision"]), _hex(s["sha256"]), _hex(s["graphSha256"]))
    need(
        (held.project, held.scene, value["purpose"], _count(value["epoch"])) == (project, scene, purpose, epoch) and purpose in PURPOSES,
        "CONTEXT_SCOPE",
        "the context belongs to another scope",
    )
    need((held.revision, held.sha256) == (revision, scene_sha256), "CONTEXT_STALE", "the context is of another state of the scene")
    counts: dict[str, int] = {}
    items = tuple(_item(i, counts) for i in _list(value["items"], LIMITS["items"]))
    need(
        sum(len(t.encode("utf-16-le")) // 2 for i in items for t in (i.text, i.wording or "", i.ref, *i.also_at)) <= LIMITS["characters"],
        "CONTEXT_TOO_LARGE",
        "the texts are too long together",
    )
    need(purpose == "engineer" or all(i.kind != "code" for i in items), "CONTEXT_SCOPE", "only engineers get code")
    sides = [i.dispute for i in items if i.dispute is not None]
    need(all(sides.count(d) > 1 for d in sides), "CONTEXT_SHAPE", "one side of a dispute is missing")
    issued, expires = _count(value["issuedAt"]), _count(value["expiresAt"])
    need(
        issued < expires and all(i.expires_at is None or i.expires_at >= expires for i in items),
        "CONTEXT_SHAPE",
        "a right ends before the context does",
    )
    need(expires - issued <= LIMITS["lifetime_ms"] and issued <= now_ms, "CONTEXT_SHAPE", "the context lives too long, or comes from the future")
    need(all(i.revision == str(held.revision) for i in items if i.computed), "CONTEXT_STALE", "a fact is of another state of the scene")
    need(all((i.wording is not None) == i.computed for i in items), "CONTEXT_SHAPE", "a computed item needs its wording, and no other has one")
    need(question["locale"] in LOCALES, "CONTEXT_SHAPE", "an unknown language")
    need(now_ms < expires, "CONTEXT_EXPIRED", "the context has run out")
    missing = tuple(_missing(m) for m in _list(value["missing"], LIMITS["missing"]))
    answerable = _flag(value["answerable"])
    need(
        not answerable or (items and all(m.code not in {"measurement-not-established", "fact-left-open"} for m in missing)),
        "CONTEXT_SHAPE",
        "a context without an answer calls itself answerable",
    )
    return SceneContext(
        purpose,
        held,
        _text(question["text"], LIMITS["question"], 0),
        _text(question["locale"]),
        epoch,
        expires,
        items,
        missing,
        answerable,
        str(value["digest"]),
    )


def as_data(context: SceneContext) -> str:
    """One line of JSON for a prompt. A quoted order inside it stays a string."""
    items: list[Json] = [
        {"id": i.id, "kind": i.kind, "computed": i.computed, "basis": i.basis, "text": i.text, "wording": i.wording, "dispute": i.dispute}
        for i in context.items
    ]
    missing: list[Json] = [{"code": m.code, "subject": m.subject, "choices": list(m.choices), "count": m.count} for m in context.missing]
    line = canonical({"items": items, "missing": missing, "answerable": context.answerable})
    return line.replace("<", "\\u003c").replace(">", "\\u003e").replace("\u2028", "\\u2028").replace("\u2029", "\\u2029")
