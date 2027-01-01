"""Resolve a short, explicitly linked draft against an authorized Product projection."""

import re
from collections.abc import Callable, Collection, Mapping, Sequence
from dataclasses import dataclass
from typing import Any, Literal

from ..canonical import parse_json
from ..context.product_session import Compacted, Kept, Manifest, Scope, Source, compact
from ..errors import Refusal, need
from .reader import Reading, Token, ground, tokens
from .words import Locale, fold
from .world import World

type Mode = Literal["full", "compressed", "last"]
type Action = Literal["brief", "answer", "quantity", "object", "followup", "undo"]
type Span = tuple[int, int]

_LIGHT = re.compile(r"(?:keep (.+?) as it was|garde (.+?) comme avant)", re.IGNORECASE)
_OTHER = re.compile(r"(?:the other|l'autre|le second|la seconde) (.+)", re.IGNORECASE)
_AMOUNT = re.compile(r"(?:(?:actually|make it|finalement)\s+)?(.+?)(?:\s+(?:instead|plutôt))?", re.IGNORECASE)
_UNDO = frozenset({"undo the last correction", "annule la derniere correction"})
_AXES = frozenset({"along +x", "along -x", "along +y", "along -y", "along +z", "along -z"})


@dataclass(frozen=True, slots=True)
class Binding:
    """Trusted request facts, supplied by the Product adapter and read again before release."""

    scope: Scope
    actor: str
    world: str
    locale: Locale
    selection: frozenset[str] = frozenset()
    protected: frozenset[str] = frozenset()
    evidence: frozenset[Source] = frozenset()


@dataclass(frozen=True, slots=True)
class Link:
    """Authorized metadata keyed by projected user message ID. The digest covers the complete Product line."""

    sha256: str
    binding: Binding
    action: Action
    previous: str | None = None
    question: str | None = None


@dataclass(frozen=True, slots=True)
class Projection:
    documents: Sequence[Mapping[str, Any]]
    manifest: Manifest
    earlier: Mapping[str, Manifest | None]
    origin: Mapping[Kept, str | None]
    corrected: Collection[str] = ()


@dataclass(frozen=True, slots=True)
class Edit:
    """Offsets in the preceding draft and in the original user line, respectively."""

    replaced: Span
    source: Span
    insertion: str


@dataclass(frozen=True, slots=True)
class Step:
    turn: str
    sha256: str
    edits: tuple[Edit, ...] = ()


@dataclass(frozen=True, slots=True)
class Result:
    status: Literal["proceed", "ask", "refuse", "undo-draft"]
    reason: str | None = None
    reading: Reading | None = None
    binding: Binding | None = None
    steps: tuple[Step, ...] = ()
    tokens: int = 0
    restored_text: str | None = None


def _user_lines(view: Compacted) -> tuple[str, dict[str, tuple[str, str, int]]]:
    tape = next(doc["text"] for doc in view.documents if doc["part"] == "turns")
    digests = {item["id"]: item["sha256"] for item in view.manifest["items"] if item["part"] == "turns" and item["trust"] == "person"}
    rows = [parse_json(line) for line in tape.split("\n")[:-1]]
    assert all(isinstance(row, dict) for row in rows)  # noqa: S101 - validated by compact
    users = {
        row["id"]: (row["text"], digests[row["id"]], row["seq"])
        for row in rows
        if isinstance(row, dict) and row.get("role") == "user" and row.get("trust") == "person" and row["id"] in digests
    }
    need(len({row["id"] for row in rows if isinstance(row, dict)}) == len(rows), "UNVERIFIED_TURN", "duplicate message IDs")
    last = rows[-1]
    assert isinstance(last, dict)  # noqa: S101 - validated by compact
    return str(last["id"]), users


def _lex(text: str, reading: Reading, world: World) -> list[Token]:
    return tokens(text, reading.locale, world.called(reading.locale))


def _named(text: str, reading: Reading, world: World) -> frozenset[str]:
    parts = _lex(text, reading, world)
    if len(parts) == 1 and parts[0].sign == "NAME":
        return parts[0].ids
    return frozenset()


def _quantity(text: str, reading: Reading, world: World) -> bool:
    parts = _lex(text, reading, world)
    return len(parts) == 1 and parts[0].amount is not None and parts[0].amount.problem is None


def _answer(reading: Reading, text: str, digest: str | None, world: World) -> Edit | None:
    q = reading.question
    if q is None or digest != reading.digest():
        return None
    words = text.strip().rstrip(".").rstrip()
    # Permit the question's exact offered choices or one typed slot value. Re-read all original constraints.
    offered = fold(words) in {fold(option) for option in q.options}
    valid = (
        offered
        or (q.about in {"which-object", "unknown-object"} and len(_named(words, reading, world)) == 1)
        or (q.about in {"missing-amount", "missing-unit", "ambiguous-number"} and _quantity(words, reading, world))
        or (q.about == "whose-side" and words.casefold() in _AXES)
    )
    if valid:
        # Offered punctuation can be part of a viewpoint phrase.
        if not offered:
            words = words.rstrip(",")
        return Edit(q.span, (len(text) - len(text.lstrip()), len(text.rstrip()) - (len(text.strip()) - len(words))), f" {words} ")
    return None


def _amount(reading: Reading, span: Span, world: World) -> Token | None:
    amounts = [t for t in _lex(reading.text, reading, world) if t.amount is not None and span[0] <= t.start and t.end <= span[1]]
    return amounts[0] if len(amounts) == 1 else None


def _target(text: str, old: str, binding: Binding, reading: Reading, world: World) -> str | None:
    prefix = _OTHER.fullmatch(text.replace("\u2019", "'"))
    if prefix:
        if old not in binding.selection:
            return None
        candidates = (_named(prefix[1], reading, world) & binding.selection) - {old}
    else:
        candidates = _named(text, reading, world)
    candidates &= world.scene.by_id().keys()
    return next(iter(candidates)) if len(candidates) == 1 else None


def _corrections(reading: Reading, text: str, link: Link, world: World) -> tuple[Edit, ...]:
    editable = [w for w in reading.wants if w.kind in {"move", "turn", "cue"}]
    if reading.status != "proceed" or len(editable) != 1:
        return ()
    want = editable[0]
    if link.action == "quantity":
        match = _AMOUNT.fullmatch(text.strip().rstrip("."))
        previous = _amount(reading, want.span, world)
        if match and previous and _quantity(match[1], reading, world):
            left = len(text) - len(text.lstrip())
            a, b = match.span(1)
            return (Edit((previous.start, previous.end), (left + a, left + b), match[1]),)
        return ()
    # A target replacement can change what a relative/face/gap condition refers to.
    # Require the supported single-operation draft before replacing it.
    if want.kind != "move" or len(reading.wants) != 1:
        return ()
    match = re.fullmatch(r"\s*([^,.]+?)\s*(?:,(.*?))?\s*\.?\s*", text)
    if match is None or (match[2] is None) != (link.action == "object"):
        return ()
    old = want.ids[0]
    target = _target(match[1], old, link.binding, reading, world)
    names = [t for t in _lex(reading.text, reading, world) if t.ids == {old} and want.span[0] <= t.start < t.end <= want.span[1]]
    if target is None or len(names) != 1 or _named(f"#{target}", reading, world) != {target}:
        return ()
    edits = [Edit((names[0].start, names[0].end), match.span(1), f"#{target}")]
    if match[2] is not None:
        # Split from the right so a French decimal comma remains part of the amount.
        fields = re.fullmatch(r"\s*(.+)\s*,\s*(.+?)\s*", match[2])
        previous = _amount(reading, want.span, world)
        if not fields or not previous or not _quantity(fields[1], reading, world):
            return ()
        light = _LIGHT.fullmatch(fields[2])
        kept = _named((light[1] or light[2]), reading, world) & world.scene.by_id().keys() if light else frozenset()
        if len(kept) != 1:
            return ()
        ref = next(iter(kept))
        if _named(f"#{ref}", reading, world) != {ref}:
            return ()
        offset = match.start(2)
        edits.append(Edit((previous.start, previous.end), (offset + fields.start(1), offset + fields.end(1)), fields[1]))
        end = len(reading.text.rstrip().rstrip("."))
        keep = "without moving" if reading.locale == "en" else "sans déplacer"
        edits.append(Edit((end, len(reading.text)), (offset + fields.start(2), offset + fields.end(2)), f", {keep} #{ref}."))
    return tuple(edits)


def _splice(text: str, edits: tuple[Edit, ...]) -> str:
    end, out = 0, list[str]()
    for edit in sorted(edits, key=lambda e: e.replaced):
        a, b = edit.replaced
        out.extend((text[end:a], edit.insertion))
        end = b
    return "".join((*out, text[end:]))


def _linked_turns(view: Compacted, links: Mapping[str, Link], binding: Binding, mode: Mode) -> list[tuple[str, Link, str]]:
    """Read the exact authorized user chain for either offline reader, starting with the original brief."""
    last, users = _user_lines(view)
    chain: list[tuple[str, Link, str]] = []
    previous, seq = last, 2**63
    while True:
        need(len(chain) < 5, "CHAIN_TOO_LONG", "restate the current draft")
        link, row = links.get(previous), users.get(previous)
        if link is None or row is None:
            need(chain, "UNVERIFIED_TURN", "the current user line is missing")
            if mode == "compressed" and any(
                item.get("id") == previous and item.get("part") == "turns" and item.get("reason") == "budget"
                for item in view.manifest["leftOut"]
                if isinstance(item, dict)
            ):
                raise Refusal("SESSION_BUDGET", "the earlier user line did not fit")
            raise Refusal("MISSING_ANCHOR", "restate the draft this follow-up refers to")
        text, sha, number = row
        need(sha == link.sha256 and number < seq, "UNVERIFIED_TURN", "the link does not name this user line")
        need(link.binding == binding, "STALE_BINDING", "the current authority differs from the original draft")
        chain.append((previous, link, text))
        if link.action == "brief":
            need(link.previous is None, "UNVERIFIED_TURN", "a new brief has no predecessor")
            return list(reversed(chain))
        if link.previous is None:
            raise Refusal("MISSING_ANCHOR", "restate the draft this follow-up refers to")
        previous, seq = link.previous, number


def resolve(
    projection: Projection,
    links: Mapping[str, Link],
    world: World,
    current: Callable[[], Binding],
    allowed: Callable[[frozenset[Source]], Collection[Source]],
    *,
    history: int,
    mode: Mode = "compressed",
) -> Result:
    """Resolve at most five user turns. No draft is applied and no context is written.

    The caller supplies authoritative links (never inferred from a summary or an assistant message).
    Requiring every ancestor to be retained makes budget loss observable. A missing target asks for
    the draft again. A replay with a different receipt, actor, scene, or permission scope refuses.
    """
    used = 0
    try:
        binding = current()

        def fresh() -> None:
            need(binding == current() and world.digest() == binding.world, "STALE_BINDING", "authority changed during replay")
            need(binding.evidence <= set(allowed(binding.evidence)), "ACCESS_WITHDRAWN", "draft evidence was withdrawn during replay")

        need(projection.manifest.get("sceneId") == world.scene.id, "SESSION_SCOPE", "the projection names a different scene")
        need(binding.world == world.digest(), "STALE_REVISION", "the supplied scene is stale")
        need(binding.evidence <= set(allowed(binding.evidence)), "ACCESS_WITHDRAWN", "draft evidence was withdrawn")
        limit = {"full": 2**31 - 1, "compressed": history, "last": 0}[mode]
        view = compact(
            projection.documents, projection.manifest, projection.earlier, scope=binding.scope, history=limit,
            allowed=allowed, origin=projection.origin, corrected=projection.corrected,
        )  # fmt: skip
        used = view.tokens
        (start, first, text), *chain = _linked_turns(view, links, binding, mode)
        last = chain[-1][0] if chain else start
        reading = ground(text, binding.locale, world)
        steps = [Step(start, first.sha256)]
        restored: Reading | None = None
        for turn, link, words in chain:
            if link.action == "undo":
                if fold(words.strip().rstrip(".")) not in _UNDO or restored is None or turn != last:
                    return Result("ask", "UNDO_ANCHOR", tokens=used)
                fresh()
                return Result("undo-draft", steps=(*steps, Step(turn, link.sha256)), tokens=used, restored_text=restored.text)
            edits: tuple[Edit, ...]
            if link.action == "answer":
                answer = _answer(reading, words, link.question, world)
                if answer is None:
                    fresh()
                    return Result(
                        "ask", "UNRESOLVED_SLOT", reading if reading.status == "ask" else None, binding=binding, steps=tuple(steps), tokens=used
                    )
                edits = (answer,)
            else:
                edits = _corrections(reading, words, link, world)
                if not edits:
                    return Result("ask", "UNRESOLVED_CORRECTION", tokens=used)
            restored = reading
            reading = ground(_splice(reading.text, edits), binding.locale, world)
            steps.append(Step(turn, link.sha256, edits))

        changed = {i for want in reading.wants if want.kind in {"move", "turn", "cue"} for i in want.ids}
        need(not changed & binding.protected, "PROTECTED", "an authoritative constraint protects the target")
        fresh()
        return Result(reading.status, reading=reading, binding=binding, steps=tuple(steps), tokens=used)
    except Refusal as exc:
        return Result("ask" if exc.code == "MISSING_ANCHOR" else "refuse", exc.code, tokens=used)
