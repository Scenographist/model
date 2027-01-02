"""What a planner is given of a long conversation (#328).

In come the product's documents for one turn, `scenographist.session-context/v1`,
and out come the same documents with fewer earlier messages. No line is reworded.
There is no summary, and nothing is kept here from one turn to the next.

The product keeps a manifest with every answer: the ids and digests of all that
the answer was given. An earlier answer comes back only when all of that still
holds. So a source that was withdrawn, a fact that was corrected and an old state
of the scene can't live on inside a paraphrase.

What a person kept, a pin or an accepted memory, is stronger. A change of the scene
doesn't touch it. It goes only when it was taken from an answer that saw a source
that may no longer be used.
"""

import json
import re
from collections import defaultdict, deque
from collections.abc import Callable, Collection, Mapping, Sequence
from dataclasses import dataclass
from typing import Any, Final

from ..canonical import parse_json, sha256_hex
from ..errors import need

FORMAT: Final = "scenographist.session-context/v1"
PARTS: Final = ("rules", "memory", "pins", "ledger", "summary", "turns", "references", "evidence", "budget")
MAX_BYTES: Final = 2 * 1024 * 1024
MAX_LINES: Final = 2_000

_WORD: Final = re.compile(r"\w+")
_DOCUMENT: Final = frozenset({"ref", "part", "kind", "mediaType", "text"})
_ITEM: Final = frozenset({"part", "kind", "id", "trust", "tokens", "sha256"})
_NO_NEWS: Final = frozenset({"rules", "budget", "summary"})
"""Parts that an answer may have seen in another form without having become wrong. A summary is never passed on."""
_GONE: Final = "no-longer-holds"

type Manifest = Mapping[str, Any]


@dataclass(frozen=True, slots=True)
class Scope:
    """From the signed-in request, never from the documents."""

    project: str
    session: str
    generation: int


type Kept = tuple[str, str]
"""`memory` or `pins`, and the id."""

type Source = tuple[str, str]
"""The id of a text from Knowledge, and the digest of its line as a manifest has it."""


@dataclass(frozen=True, slots=True)
class SpecialistFocus:
    """Optional history priorities from a specialist's authorized scene projection."""

    scope: Scope
    scene_line_sha256: str
    object_ids: frozenset[str]


@dataclass(frozen=True, slots=True)
class RenderedBudget:
    """Limits for a trusted local renderer and the tokenizer used by its runtime.

    The counter receives candidate session documents and measures the complete prompt,
    including the current instruction, tool definitions and results, and template tokens.
    Tool tokens reserved here are for future results, beyond those already rendered.
    """

    context_tokens: int
    reserved_output_tokens: int
    count_rendered: Callable[[Sequence[Mapping[str, str]]], int]
    reserved_tool_tokens: int = 0

    def __post_init__(self) -> None:
        need(
            type(self.context_tokens) is int
            and type(self.reserved_output_tokens) is int
            and type(self.reserved_tool_tokens) is int
            and self.reserved_output_tokens > 0
            and self.reserved_tool_tokens >= 0
            and self.reserved_output_tokens + self.reserved_tool_tokens < self.context_tokens,
            "SESSION_BUDGET",
            "the runtime has no room for input and its reserves",
        )


@dataclass(frozen=True, slots=True)
class Compacted:
    documents: tuple[Mapping[str, str], ...]
    manifest: Manifest
    """To be kept with the new answer in place of the first one. It holds no text."""
    tokens: int
    prompt_tokens: int | None = None


@dataclass(frozen=True, slots=True)
class _Line:
    part: str
    kind: str
    id: str
    trust: str
    text: str
    value: Mapping[str, Any]
    """Empty for the rules, which are plain text."""

    @property
    def key(self) -> tuple[str, str, str, str]:
        return self.part, self.kind, self.id, sha256_hex(self.text)


def estimate(text: str) -> int:
    """As the product does without a tokenizer: three bytes for a token."""
    return -(-len(text.encode("utf-8")) // 3)


def _shape(ok: object, why: str) -> None:
    need(ok, "SESSION_SHAPE", why)


def _read(documents: Sequence[Mapping[str, Any]], manifest: Manifest, scope: Scope) -> list[_Line]:
    """Every line, or a refusal. Documents and manifest have to be one and the same."""
    _shape(manifest.get("format") == FORMAT, "another contract")
    need(
        type(manifest.get("generation")) is int
        and (manifest.get("projectId"), manifest.get("sessionId"), manifest.get("generation")) == (scope.project, scope.session, scope.generation),
        "SESSION_SCOPE",
        "the documents belong to another scope",
    )
    _shape(
        all(isinstance(d, Mapping) and d.keys() == _DOCUMENT and all(isinstance(v, str) for v in d.values()) for d in documents),
        "a document is malformed",
    )
    need(sum(len(d["text"]) for d in documents) <= MAX_BYTES, "SESSION_TOO_LARGE", "the documents are too large")
    places = [PARTS.index(d["part"]) if d["part"] in PARTS else -1 for d in documents]
    _shape(-1 not in places and places == sorted(set(places)), "the parts are unknown or out of order")
    items = manifest.get("items")
    _shape(
        isinstance(items, list) and len(items) <= MAX_LINES and all(isinstance(i, dict) and i.keys() == _ITEM for i in items),
        "a manifest without items",
    )
    assert isinstance(items, list)  # noqa: S101 - for the type checker
    lines, at = list[_Line](), 0
    for d in documents:
        _shape(d["text"].endswith("\n"), "a document ends in the middle of a line")
        texts = [d["text"][:-1]] if d["part"] == "rules" else d["text"][:-1].split("\n")
        for text in texts:
            _shape(at < len(items) and items[at]["part"] == d["part"], "the manifest names other lines")
            item = items[at]
            at += 1
            need(sha256_hex(text.encode("utf-8", "surrogatepass")) == item["sha256"], "SESSION_DIGEST", "a line is not the one its digest names")
            value = {} if d["part"] == "rules" else parse_json(text)
            _shape(isinstance(value, dict) and (d["part"] == "rules" or value.get("id") == item["id"]), "a line without its id")
            lines.append(_Line(d["part"], item["kind"], item["id"], item["trust"], text, value))
    _shape(at == len(items), "the manifest names more lines")
    turns = [x for x in lines if x.part == "turns"]
    _shape(all(type(t.value.get("seq")) is int and isinstance(t.value.get("text"), str) for t in turns), "a message is malformed")
    _shape(all(a.value["seq"] < b.value["seq"] for a, b in zip(turns, turns[1:], strict=False)), "the messages are not in order")
    _shape(len(turns) == len({t.id for t in turns}), "a turn id appears twice")
    _shape(turns and turns[-1].value.get("role") == "user", "there is no question")
    return lines


def _items(gave: Manifest, scopes: Collection[Scope]) -> list[Mapping[str, Any]]:
    """What an earlier answer was given. Nothing, if nobody can tell; then the answer falls."""
    items = gave.get("items")
    generation = gave.get("generation")
    if gave.get("format") != FORMAT or not isinstance(items, list) or type(generation) is not int:
        return []
    if not any((gave.get("projectId"), gave.get("sessionId"), generation) == (s.project, s.session, s.generation) for s in scopes):
        return []
    return items if all(isinstance(i, dict) and i.keys() == _ITEM for i in items) else []


def _words(text: str) -> frozenset[str]:
    return frozenset(w for w in _WORD.findall(text.casefold()) if len(w) > 2)


def _refs(line: _Line) -> frozenset[str]:
    refs = line.value.get("refs")
    return frozenset(str(r.get("id")) for r in refs if isinstance(r, dict)) if isinstance(refs, list) else frozenset()


def _instead(line: _Line, **more: Any) -> _Line:
    """Says that something was here and has to be asked about again, and not what it was."""
    value = {"id": line.id, "trust": "computed", **more, "state": _GONE}
    return _Line(line.part, _GONE, line.id, "computed", json.dumps(value, ensure_ascii=False, separators=(",", ":")), value)


def compact(
    documents: Sequence[Mapping[str, Any]],
    manifest: Manifest,
    earlier: Mapping[str, Manifest | None],
    *,
    scope: Scope,
    history: int,
    allowed: Callable[[frozenset[Source]], Collection[Source]],
    origin: Mapping[Kept, str | None],
    corrected: Collection[str] = (),
    inherited: Collection[Scope] = (),
    count: Callable[[str], int] | None = None,
    rendered_budget: RenderedBudget | None = None,
    focus: SpecialistFocus | None = None,
) -> Compacted:
    """Leaves out earlier messages that no longer hold, and then those that don't fit into `history` tokens.

    `earlier` has every message of this session that something here may name: the manifest of an answer, or None for
    the words of a person. A message that isn't in it counts as gone. `origin` names the message that a memory or a
    pin was taken from, or None when the person typed it. It needs the deleted ones too, because an answer may have
    seen one: a text of a source can travel through a memory. `corrected` are the messages whose memory was replaced or taken back since.
    `inherited` names exact ancestor scopes verified by the caller for a fork. Older generations of this session
    and scopes from another project are disregarded.

    `allowed` gets every source that is given now or was seen by an earlier answer, and returns those that may still
    be used. A source that isn't among today's documents may only have been of no use for this question, so it has to
    be asked. It is asked before the work and again before the documents leave.

    `rendered_budget` can further trim optional history against the complete runtime prompt.
    The existing document budget and the authority rules still apply. The selected documents
    are counted again by the runtime before dispatch. A specialist `focus` can
    prioritize eligible turns about its authorized objects in the current scene.

    Memory, pins, ledger and the question stay word for word, but for the case above. Then a line says that something
    was there, and not what.
    """
    need(history >= 0, "SESSION_BUDGET", "a budget is negative")
    size = count or estimate
    lines = _read(documents, manifest, scope)
    if focus is not None:
        need(focus.scope == scope, "SESSION_SCOPE", "the specialist projection belongs to another scope")
        scenes = [x for x in lines if x.part == "references" and x.kind == "scene" and x.id == manifest.get("sceneId")]
        need(
            len(scenes) == 1 and scenes[0].value.get("state") == "current" and scenes[0].key[-1] == focus.scene_line_sha256,
            "SESSION_STALE",
            "the specialist projection belongs to another scene revision",
        )
    scopes = frozenset((scope, *(s for s in inherited if s.project == scope.project and s.session != scope.session)))
    items_of = {m: _items(gave, scopes) for m, gave in earlier.items() if gave is not None}
    given_now = {(x.id, sha256_hex(x.text)) for x in lines if x.part == "evidence"}
    named = frozenset(given_now | {(i["id"], i["sha256"]) for items in items_of.values() for i in items if i["part"] == "evidence"})
    usable = frozenset(allowed(named)) & named
    need(given_now <= usable, "ACCESS_WITHDRAWN", "a source may no longer be used")

    now = {x.key for x in lines if x.part not in _NO_NEWS}
    visible_turns = {x.id for x in lines if x.part == "turns"}

    def as_given(i: Mapping[str, Any]) -> bool:
        if i["part"] == "evidence":
            return (i["id"], i["sha256"]) in usable
        if i["kind"] in ("contradiction", _GONE):
            return True
        key = (i["part"], i["kind"], i["id"], i["sha256"])
        if i["part"] == "turns":
            # A turn omitted by today's projection can still be known by lineage.
            return i["id"] not in visible_turns or key in now
        return i["part"] in _NO_NEWS or key in now

    def came_from(i: Mapping[str, Any]) -> tuple[str, ...]:
        """The message behind a line. One that nobody knows is named by an id that no message has."""
        if i["kind"] in ("contradiction", _GONE) or i["part"] not in ("turns", "memory", "pins"):
            return ()
        message = i["id"] if i["part"] == "turns" else origin.get((i["part"], i["id"]), "")
        return () if message is None else (message,)

    def standing(fits: Callable[[Mapping[str, Any]], bool], out: Collection[str] = ()) -> Collection[str]:
        """The messages that saw nothing but what fits. An answer that saw another may repeat it, so it falls with it."""
        waiting: dict[str, int] = {}
        followers: dict[str, list[str]] = defaultdict(list)
        ready: deque[str] = deque()
        for message, gave in earlier.items():
            items = items_of.get(message, ())
            if message in out or (gave is not None and (not items or not all(map(fits, items)))):
                continue
            dependencies = {prior for item in items for prior in came_from(item)}
            waiting[message] = len(dependencies)
            if not dependencies:
                ready.append(message)
            for prior in dependencies:
                followers[prior].append(message)
        # Start from evidence with no dependencies. Missing messages and cycles
        # never establish a receipt, including after a partially restored history.
        verified: set[str] = set()
        while ready:
            message = ready.popleft()
            verified.add(message)
            for later in followers[message]:
                waiting[later] -= 1
                if waiting[later] == 0:
                    ready.append(later)
        return verified

    good = standing(as_given, corrected)
    clean = standing(lambda i: i["part"] != "evidence" or as_given(i))

    turns = [x for x in lines if x.part == "turns"]
    *before, question = turns
    stands = [t for t in before if t.id in good]
    fixed = list[_Line]()
    for x in lines:
        if x.part in ("summary", "turns"):
            continue
        behind = came_from({"part": x.part, "kind": x.kind, "id": x.id})
        fixed.append(x if all(m in clean for m in behind) else _instead(x))
    # The person may be answering a question of the assistant. It stays, or its place says that it is gone.
    asked = (
        before[-1]
        if before and before[-1].value.get("role") == "assistant" and (before[-1].value.get("event") or {}).get("kind") == "question"
        else None
    )
    kept = [question] if asked is None else [asked if asked in stands else _instead(asked, seq=asked.value["seq"]), question]

    wanted, about, last = _words(question.value["text"]), _refs(question), question.value["seq"]

    def near(t: _Line) -> tuple[bool, float, int]:
        refs = _refs(t)
        raw_refs = t.value.get("refs")
        specialist_match = (
            focus is not None
            and isinstance(raw_refs, list)
            and any(
                isinstance(ref, dict)
                and ref.get("kind") == "object"
                and ref.get("sceneId") == manifest.get("sceneId")
                and isinstance(ref.get("id"), str)
                and ref["id"] in focus.object_ids
                for ref in raw_refs
            )
        )
        relevance = 3 * bool(about & refs) + 2 * len(wanted & _words(t.value["text"])) / max(1, len(wanted)) + float(t.value["seq"] / last)
        return specialist_match, relevance, t.value["seq"]

    optional: list[_Line] = []
    used = 0
    for t in sorted((t for t in stands if t is not asked), key=near, reverse=True):
        if used + (cost := size(f"{t.text}\n")) <= history:
            used += cost
            optional.append(t)

    given = manifest.get("budget")
    limit = given.get("maxInputTokens") if isinstance(given, Mapping) else None
    _shape(type(limit) is int, "a manifest without a budget")
    document_limit = int(limit or 0)
    same = {d["part"]: d for d in documents}
    parts = {p: [x for x in fixed if x.part == p] for p in PARTS if p != "turns"}

    def present(length: int) -> tuple[dict[str, list[_Line]], tuple[Mapping[str, str], ...]]:
        turns_for_prompt = sorted([*kept, *optional[:length]], key=lambda t: t.value["seq"])
        selected = {**parts, "turns": turns_for_prompt}
        out = tuple({**same[p], "text": "".join(f"{x.text}\n" for x in selected[p])} for p in PARTS if selected[p])
        return selected, out

    selected, out = present(len(optional))
    prompt_tokens = None
    if rendered_budget is not None:
        input_limit = min(
            document_limit, rendered_budget.context_tokens - rendered_budget.reserved_output_tokens - rendered_budget.reserved_tool_tokens
        )

        def measure(candidate: Sequence[Mapping[str, str]]) -> int:
            tokens = rendered_budget.count_rendered(candidate)
            need(type(tokens) is int and tokens > 0, "SESSION_BUDGET", "the runtime did not count the rendered prompt")
            return tokens

        prompt_tokens = measure(out)
        if prompt_tokens > input_limit:
            # Always keep a measured, fitting prefix. Token counts across merged strings
            # are not necessarily monotonic, so this need not find the largest fitting prefix.
            low, high = 0, len(optional)
            selected, out = present(low)
            prompt_tokens = measure(out) if high else prompt_tokens
            need(prompt_tokens <= input_limit, "SESSION_BUDGET", "the protected rendered prompt does not fit with its reserves")
            while high - low > 1:
                middle = (low + high) // 2
                attempt, docs = present(middle)
                cost = measure(docs)
                if cost <= input_limit:
                    low, selected, out, prompt_tokens = middle, attempt, docs, cost
                else:
                    high = middle

    kept = selected["turns"]
    sums, items, tokens = list[dict[str, Any]](), list[dict[str, Any]](), 0
    for d in out:
        text, part = d["text"], d["part"]
        sums.append({"part": part, "tokens": size(text), "sha256": sha256_hex(text)})
        tokens += sums[-1]["tokens"]
        items += [
            {"part": x.part, "kind": x.kind, "id": x.id, "trust": x.trust, "tokens": size(f"{x.text}\n"), "sha256": sha256_hex(x.text)}
            for x in selected[part]
        ]
    need(tokens <= document_limit, "SESSION_BUDGET", "what has to be there does not fit")
    left = manifest.get("leftOut")
    gone = [
        *({"part": x.part, "kind": x.kind, "id": x.id, "reason": _GONE} for x in lines if x.part == "summary"),
        *({"part": "turns", "kind": t.kind, "id": t.id, "reason": "budget" if t in stands else _GONE} for t in before if t not in kept),
    ]
    result = Compacted(
        out,
        {**manifest, "tokens": tokens, "documents": sums, "items": items, "leftOut": [*(left if isinstance(left, list) else []), *gone]},
        tokens,
        prompt_tokens,
    )
    need(usable <= set(allowed(named)), "ACCESS_WITHDRAWN", "a source was withdrawn meanwhile")
    return result
