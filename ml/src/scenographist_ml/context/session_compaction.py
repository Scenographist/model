"""What one new question gets to know of the earlier turns of a design session (#328).

    projection of the product ─► withdrawn, other branches ─► corrections ─► expired facts ─► merge ─► budget ─► text, loss

The product owns the session. This reads one projection of it, answers with a text
and a loss report, and keeps nothing: the same bytes in give the same bytes out.
Compression only leaves things out or names them by id. No model writes a sentence
here, and a summary that a model wrote earlier is never passed on.

The shape of the projection is for offline tests. The product has none yet.
"""

import json
import re
from collections.abc import Iterable, Mapping
from dataclasses import dataclass, field
from typing import Any, Final, Protocol

from ..canonical import MAX_SAFE_INTEGER, Json, canonical, digest_of, parse_json, sha256_hex
from ..errors import need

SCHEMA: Final = "sceno.model.session-projection/offline-1"
OUTPUT: Final = "sceno.model.session-context/offline-1"
LIMITS: Final = {
    "bytes": 2 * 1024 * 1024,
    "turns": 2_000,
    "text": 4_000,
    "value": 512,
    "references": 64,
    "about": 16,
    "lifetime_ms": 60_000,
    # Whatever the budget says, no more than this leaves.
    "tokens": 64_000,
    "items": 512,
    "output_bytes": 256 * 1024,
}
RECENT: Final = 4
"""Turns at the end of the session whose small talk stays, because the question may point at it ("and the other one?")."""

INTENT: Final = frozenset({"statement", "correction", "decision", "lock", "answer"})
KINDS: Final = INTENT | {"take-back", "question", "computed", "citation", "summary"}
AUTHORITY: Final[Mapping[str, str]] = {**dict.fromkeys(INTENT | {"question"}, "user"), "computed": "scene", "citation": "source"}
"""It follows from the kind, so no text can claim it. A summary has none."""
_TARGETS: Final[Mapping[str, frozenset[str]]] = {
    "correction": INTENT,
    "answer": frozenset({"question"}),
    "take-back": INTENT | {"question", "take-back"},
}

_HEX64: Final = re.compile(r"[0-9a-f]{64}")
_HALF: Final = re.compile("[\ud800-\udfff]")
_ID: Final = re.compile(r"[A-Za-z0-9][A-Za-z0-9._:-]{0,127}")
_SUBJECT: Final = re.compile(r"[\w.:#/@%-]{1,200}")
_WORD: Final = re.compile(r"[^\W_]{4,}")
_TOP: Final = frozenset({"schema", "project", "session", "branch", "head", "epoch", "issuedAt", "expiresAt", "turns", "digest"})
_TURN: Final = frozenset(
    {
        *("id", "parent", "kind", "revision", "sceneSha256", "subject", "value", "unit", "text"),
        *("target", "rests", "source", "permission", "witness"),
    }
)
_WITNESS: Final = frozenset({"query", "ids", "sha256"})


class TokenCounter(Protocol):
    """The tokenizer of the model that will read the text. `digest` is that of its files, so a count can be repeated."""

    @property
    def name(self) -> str: ...
    @property
    def digest(self) -> str: ...
    def count(self, text: str) -> int: ...


@dataclass(frozen=True, slots=True)
class Utf8Bytes:
    """Stands in while no tokenizer is admitted. A tokenizer over bytes never makes more tokens of a text than it has
    bytes. This isn't an estimate: it is several times too high for most text. It doesn't count what a chat template
    adds, and it is no bound for a tokenizer that can write one byte as several tokens."""

    name: str = "utf-8-bytes"
    digest: str = sha256_hex("utf-8-bytes/1")

    def count(self, text: str) -> int:
        return len(text.encode())


@dataclass(frozen=True, slots=True)
class State:
    """What holds now, from the caller and never from the projection."""

    project: str
    session: str
    branch: str
    revision: int
    scene_sha256: str
    epoch: int
    now_ms: int
    withdrawn: frozenset[str] = frozenset()
    """Digests of sources and witnesses, and permission references."""

    def binding(self) -> str:
        """Everything but the time."""
        return digest_of([self.project, self.session, self.branch, self.revision, self.scene_sha256, self.epoch, sorted(self.withdrawn)])


@dataclass(frozen=True, slots=True)
class Ask:
    text: str
    about: tuple[str, ...] = ()
    """Subjects that the caller knows the question is about. `gallery.door` includes `gallery.door.width`."""


@dataclass(frozen=True, slots=True)
class Budget:
    total: int
    answer: int
    tools: int


@dataclass(frozen=True, slots=True)
class Turn:
    id: str
    parent: str | None
    kind: str
    revision: int
    scene_sha256: str
    subject: str | None
    value: None | bool | int | float | str
    unit: str | None
    text: str
    target: str | None
    rests: tuple[str, ...]
    source: str | None
    permission: str | None
    witness: Mapping[str, Json] | None

    @property
    def amount(self) -> tuple[str, str | None]:
        return canonical(self.value), self.unit


@dataclass(frozen=True, slots=True)
class SessionContext:
    text: str
    """What a model may read: a line with the request and the state, then one line of JSON for each entry, oldest first."""
    kept: tuple[str, ...]
    loss: Mapping[str, Mapping[str, Mapping[str, Json]]]
    """reason → kind → ids and tokens. Never a text."""
    complete: bool
    """False when something that bears on the question was cut, has expired, or was withdrawn."""
    withheld: bool
    """Something was withdrawn. Neither what nor how much."""
    tokens: int
    counter: tuple[str, str]
    projection: str
    binding: str
    expires_at: int
    digest: str

    def require_current(self, state: State) -> None:
        """Before the text goes to a model, and before the answer leaves. After any change it has to be built again."""
        need(state.now_ms < self.expires_at, "SESSION_EXPIRED", "the session context ran out")
        need(state.binding() == self.binding, "SESSION_STALE", "the scene or the rights changed under the context")


@dataclass(slots=True)
class _Entry:
    turn: Turn
    must: bool = False
    locked: bool = False
    answers: str | None = None
    replaced: list[str] = field(default_factory=list)
    also: list[str] = field(default_factory=list)
    rests: set[str] = field(default_factory=set)
    dispute: str | None = None


def _shape(condition: object, text: str) -> None:
    need(condition, "SESSION_SHAPE", text)


def _match(value: Any, pattern: re.Pattern[str]) -> str:
    _shape(isinstance(value, str) and pattern.fullmatch(value), "an id, a subject or a digest is malformed")
    return str(value)


def _optional(value: Any, pattern: re.Pattern[str]) -> str | None:
    return None if value is None else _match(value, pattern)


def _count(value: Any) -> int:
    _shape(type(value) is int and 0 <= value <= MAX_SAFE_INTEGER, "a number is not a whole number in range")
    return int(value)


def _ids(value: Any, pattern: re.Pattern[str]) -> tuple[str, ...]:
    _shape(isinstance(value, list) and len(value) <= LIMITS["references"], "a list is missing or too long")
    found = [_match(v, pattern) for v in value]
    _shape(found == sorted(set(found)), "references are not in order, or one is there twice")
    return tuple(found)


def _closed(value: Any, keys: frozenset[str]) -> Mapping[str, Any]:
    _shape(isinstance(value, dict) and value.keys() == keys, "the fields are not those of the contract")
    result: Mapping[str, Any] = value
    return result


def _turn(raw: Any) -> Turn:
    v = _closed(raw, _TURN)
    kind, value, text = v["kind"], v["value"], v["text"]
    _shape(isinstance(kind, str) and kind in KINDS, "an unknown kind of turn")
    _shape(
        value is None or isinstance(value, bool | int | float) or (isinstance(value, str) and len(value) <= LIMITS["value"]), "a value is no scalar"
    )
    _shape(isinstance(text, str) and len(text) <= LIMITS["text"] and (text or kind == "computed"), "a text is missing or too long")
    witness = None
    if v["witness"] is not None:
        w = _closed(v["witness"], _WITNESS)
        witness = {"query": _match(w["query"], _SUBJECT), "ids": _ids(w["ids"], _SUBJECT), "sha256": _match(w["sha256"], _HEX64)}
        _shape(witness["ids"], "a witness names no object")
    turn = Turn(
        id=_match(v["id"], _ID),
        parent=_optional(v["parent"], _ID),
        kind=kind,
        revision=_count(v["revision"]),
        scene_sha256=_match(v["sceneSha256"], _HEX64),
        subject=_optional(v["subject"], _SUBJECT),
        value=value,
        unit=_optional(v["unit"], _SUBJECT),
        text=text,
        target=_optional(v["target"], _ID),
        rests=_ids(v["rests"], _ID),
        source=_optional(v["source"], _HEX64),
        permission=_optional(v["permission"], _ID),
        witness=witness,
    )
    number = isinstance(value, int | float) and not isinstance(value, bool)
    _shape(turn.unit is None or number, "a unit without a number")
    _shape((turn.target is not None) == (kind in _TARGETS), "only a correction, an answer and a take-back point at a turn")
    _shape((turn.source is not None) == (turn.permission is not None) == (kind == "citation"), "a citation needs a source and a permission")
    _shape((witness is not None) == (kind == "computed") and (value is not None or kind != "computed"), "a computed fact needs a value and a witness")
    if kind in {"take-back", "summary"}:
        _shape(turn.subject is None and value is None, "a take-back or a summary states nothing")
        _shape(kind == "summary" or not turn.rests, "a take-back rests on nothing")
    else:
        _shape(turn.subject is not None or (kind == "statement" and value is None), "a turn that states something needs a subject")
        _shape(value is None or kind != "question", "a question has no value")
    return turn


def _read(raw: bytes, state: State) -> tuple[dict[str, Turn], list[Turn], int, str]:
    """All turns, those that lead to the present one in order, the end of the projection and its digest. Or a refusal."""
    need(len(raw) <= LIMITS["bytes"], "SESSION_TOO_LARGE", "the projection is too large")
    top = _closed(parse_json(raw), _TOP)
    _shape(top["schema"] == SCHEMA and isinstance(top["turns"], list), "another contract")
    need(len(top["turns"]) <= LIMITS["turns"], "SESSION_TOO_LARGE", "the session has too many turns")
    _shape(not _HALF.search(json.dumps(top, ensure_ascii=False)), "a text is not well-formed")
    turns = {t.id: t for t in map(_turn, top["turns"])}
    _shape(len(turns) == len(top["turns"]), "a turn is there twice")
    body = {k: v for k, v in top.items() if k != "digest"} | {"turns": sorted(top["turns"], key=lambda t: str(t["id"]))}
    need(digest_of(body) == top["digest"], "SESSION_DIGEST", "the projection is not the one its digest names")
    # The project comes first, so that nobody learns the rest about a session that isn't theirs.
    need((top["project"], top["session"]) == (state.project, state.session), "SESSION_SCOPE", "the projection belongs to another project or session")
    need(top["branch"] == state.branch, "SESSION_SCOPE", "the projection is of another branch")
    need(_count(top["epoch"]) == state.epoch, "STALE_EPOCH", "the projection was made under other rights")
    issued, expires = _count(top["issuedAt"]), _count(top["expiresAt"])
    _shape(issued < expires <= issued + LIMITS["lifetime_ms"] and issued <= state.now_ms, "the projection lives too long, or comes from the future")
    need(state.now_ms < expires, "SESSION_EXPIRED", "the projection has run out")
    for t in turns.values():
        _shape(all(r in turns for r in (*t.rests, *(x for x in (t.parent, t.target) if x is not None))), "a turn points at one that is not here")
        need(t.kind == "summary" or all(turns[r].kind != "summary" for r in t.rests), "SUMMARY_AS_SOURCE", "a generated summary proves nothing")
    lineage: list[Turn] = []
    at, seen = _optional(top["head"], _ID), set[str]()
    _shape(at is None or at in turns, "the branch ends nowhere")
    _shape(at is not None or not turns, "a session with turns needs a head")
    while at is not None:
        _shape(at not in seen, "the turns run in a circle")
        seen.add(at)
        lineage.append(turns[at])
        at = turns[at].parent
    lineage.reverse()
    seen.clear()
    for t in lineage:
        _shape(seen.issuperset(t.rests) and (t.target is None or t.target in seen), "a turn points at a later one or at another branch")
        if t.target is not None:
            aim = turns[t.target]
            _shape(aim.kind in _TARGETS[t.kind] and (t.kind == "take-back" or aim.subject == t.subject), "a turn points at one that it cannot change")
        seen.add(t.id)
    return turns, lineage, expires, str(top["digest"])


def _withdrawn(turns: Mapping[str, Turn], withdrawn: frozenset[str]) -> set[str]:
    """Every turn that rests on something withdrawn, however far away."""
    above: dict[str, list[str]] = {}
    for t in turns.values():
        for r in t.rests:
            above.setdefault(r, []).append(t.id)
    todo = [t.id for t in turns.values() if withdrawn & {t.source, t.permission, t.witness and t.witness["sha256"]}]
    gone: set[str] = set()
    while todo:
        if (at := todo.pop()) not in gone:
            gone.add(at)
            todo += above.get(at, ())
    return gone


def _merge(entries: Iterable[_Entry], lost: dict[str, str]) -> list[_Entry]:
    """One entry for what was said or measured several times. What may never be cut only merges with the same wording."""
    kept: dict[tuple[object, ...], _Entry] = {}
    spoken: dict[tuple[object, ...], _Entry] = {}
    for e in sorted(entries, key=lambda e: (e.must, e.turn.kind != "statement"), reverse=True):
        t = e.turn
        same = (t.kind == "question", AUTHORITY[t.kind], t.subject, *t.amount)
        key = (*same, canonical(t.witness) if t.witness else (t.text, t.source, t.permission))
        into = kept.get(key) or (spoken.get(same) if t.kind in INTENT and not e.must and t.value is not None else None)
        if into is None:
            kept[key] = e
            spoken.setdefault(same, e)
            continue
        into.also += [t.id, *e.replaced]
        into.locked |= e.locked
        into.rests |= e.rests
        lost[t.id] = "merged"
    return list(kept.values())


def _line(e: _Entry) -> str:
    t = e.turn
    row: dict[str, Json] = {
        "id": t.id,
        "kind": t.kind,
        "authority": AUTHORITY.get(t.kind),
        "subject": t.subject,
        "value": t.value,
        "unit": t.unit,
        "text": None if t.kind == "computed" else t.text,
        # Of a wish: the state of the scene it was said about. Of a fact: the state it is true for.
        "revision" if t.kind == "computed" else "saidAtRevision": t.revision,
        "locked": e.locked or None,
        "answers": e.answers,
        "replaced": e.replaced,
        "also": sorted(e.also),
        "dispute": e.dispute,
        "rests": sorted(e.rests),
        "source": t.source,
        "permission": t.permission,
        "witness": t.witness,
    }
    return _escape({k: v for k, v in row.items() if v is not None and v != []})


def _escape(value: Json) -> str:
    """As `as_data` does it: a quoted order stays a string, and no text can end the line."""
    line = canonical(value).replace("<", "\\u003c").replace(">", "\\u003e")
    return line.replace("\u2028", "\\u2028").replace("\u2029", "\\u2029") + "\n"


def compact(raw: bytes, state: State, ask: Ask, budget: Budget, counter: TokenCounter | None = None) -> SessionContext:
    """The turns that `ask` needs, within `budget`. Refuses when what may never be cut doesn't fit."""
    counter = counter or Utf8Bytes()
    need(
        0 < len(ask.text) <= LIMITS["text"] and not _HALF.search(ask.text) and len(ask.about) <= LIMITS["about"],
        "SESSION_REQUEST",
        "a malformed request",
    )
    need(min(budget.answer, budget.tools) >= 0 and budget.total <= LIMITS["tokens"], "SESSION_BUDGET", "a budget outside the limits")
    room = budget.total - budget.answer - budget.tools
    turns, lineage, expires, projection = _read(raw, state)
    gone = _withdrawn(turns, state.withdrawn)
    place = {t.id: n for n, t in enumerate(lineage)}
    lost = {i: "other-branch" for i in turns if i not in place}

    # A take-back can be taken back itself, so the last word is read first.
    undone: set[str] = set()
    for t in reversed(lineage):
        if t.kind == "take-back" and t.id not in undone:
            undone.add(str(t.target))

    # A statement and its corrections are a pile. The last one that nobody took back holds, whichever of them it was aimed at.
    root: dict[str, str] = {}
    piles: dict[str, list[Turn]] = {}
    for t in lineage:
        if t.kind in INTENT:
            root[t.id] = root[str(t.target)] if t.kind == "correction" else t.id
            piles.setdefault(root[t.id], []).append(t)
    entries: list[_Entry] = []
    unsettled: set[str] = set()
    answered: set[str] = set()
    for first, pile in piles.items():
        held = next((t for t in reversed(pile) if t.id not in undone), None)
        hidden = held is not None and held.id in gone
        others = [t.id for t in pile if t is not held and t.id not in gone]
        lost |= {i: "taken-back" if i in undone else "unsettled" if hidden else "replaced" for i in others}
        if hidden and others:
            # The user had left the older value behind. It doesn't come back because the newer one may not be shown.
            unsettled.add(str(pile[0].subject))
        if held is None or hidden:
            continue
        locked = any(t.kind == "lock" for t in pile)
        entries.append(_Entry(held, must=locked or held.kind == "correction", locked=locked, replaced=[i for i in others if lost[i] == "replaced"]))
        if turns[first].kind == "answer":
            answered.add(str(turns[first].target))

    # A fact holds for one state of the scene, and as long as everything holds that it was worked out from.
    old = {i for i, why in lost.items() if why != "other-branch"}
    for t in lineage:
        if (t.kind == "computed" and (t.revision, t.scene_sha256) != (state.revision, state.scene_sha256)) or not old.isdisjoint(t.rests):
            old.add(t.id)
        if t.kind == "question" and t.id not in undone and t.id not in answered:
            entries.append(_Entry(t, must=True))
        elif t.kind == "citation" or (t.kind == "computed" and t.id not in old):
            entries.append(_Entry(t))
        elif t.kind not in INTENT:
            reasons = {"computed": "expired", "summary": "generated", "take-back": "applied"}
            lost[t.id] = reasons.get(t.kind, "taken-back" if t.id in undone else "answered")

    words = set(_WORD.findall(ask.text.casefold()))

    def bears_on(t: Turn) -> bool:
        subject = t.subject or ""
        named = any(subject == a or subject.startswith(a + ".") for a in ask.about)
        return named or not words.isdisjoint(_WORD.findall(f"{subject} {t.text}".casefold()))

    bears = {t.id for t in lineage if bears_on(t)}
    entries = [e for e in entries if e.turn.id not in gone]
    entries.sort(key=lambda e: -place[e.turn.id])
    chatter = {e.turn.id for e in entries if e.turn.subject is None and place[e.turn.id] < len(lineage) - RECENT} - bears
    lost |= dict.fromkeys(chatter, "chatter")
    for e in entries:
        e.rests = set(e.turn.rests)
        # The question may be withdrawn while its answer isn't.
        e.answers = e.turn.target if e.turn.kind == "answer" and e.turn.target not in gone else None
    entries = _merge((e for e in entries if e.turn.id not in chatter), lost)
    entries.sort(key=lambda e: place[e.turn.id])

    # Two values for one subject from the same authority: both, or neither. A wish and a measurement may differ.
    sides: dict[tuple[str, str], list[_Entry]] = {}
    for e in entries:
        if e.turn.value is not None:
            sides.setdefault((AUTHORITY[e.turn.kind], str(e.turn.subject)), []).append(e)
    disputes = [s for s in sides.values() if len({e.turn.amount for e in s}) > 1]
    for n, side in enumerate(disputes, 1):
        for e in side:
            e.dispute = f"D{n}"
            e.must = e.must or any(x.must for x in side)
    groups = [*disputes, *([e] for e in entries if e.dispute is None)]

    withheld = not gone.isdisjoint(place)
    fresh = {e.turn.subject for e in entries if e.turn.kind == "computed"}
    expired = any(lost.get(i) == "expired" and i not in gone and turns[i].subject not in fresh for i in bears)
    whole = not (withheld or unsettled or expired)
    lines = {e.turn.id: _line(e) for e in entries}

    def text_of(chosen: list[list[_Entry]]) -> tuple[str, bool]:
        inside = {e.turn.id for g in chosen for e in g}
        complete = whole and bears.isdisjoint(lines.keys() - inside)
        head: dict[str, Json] = {"request": ask.text, "revision": state.revision, "complete": complete, "withheld": withheld}
        if unsettled:
            head["unsettled"] = sorted(unsettled)
        return _escape(head) + "".join(lines[i] for i in sorted(inside, key=place.__getitem__)), complete

    rank = {"user": 0, "scene": 1, "source": 2}
    chosen = [g for g in groups if g[0].must]
    fixed = len(chosen)
    optional = sorted(
        (g for g in groups if not g[0].must),
        key=lambda g: (bears.isdisjoint(e.turn.id for e in g), g[-1].turn.subject is None, rank[AUTHORITY[g[0].turn.kind]], -place[g[-1].turn.id]),
    )
    used, items = counter.count(text_of(chosen)[0]), sum(map(len, chosen))
    for g in optional:
        cost = sum(counter.count(lines[e.turn.id]) for e in g)
        if used + cost <= room and items + len(g) <= LIMITS["items"]:
            chosen.append(g)
            used, items = used + cost, items + len(g)
    # Tokens of two lines need not add up to those of both together, so the whole text decides.
    text, complete = text_of(chosen)
    while (tokens := counter.count(text)) > room or len(text.encode()) > LIMITS["output_bytes"]:
        need(tokens <= room or len(chosen) > fixed, "SESSION_BUDGET", f"what may not be cut is {tokens - room} tokens over: {tokens} for {room}")
        need(len(chosen) > fixed, "SESSION_BUDGET", f"what may not be cut has over {LIMITS['output_bytes']} bytes")
        chosen.pop()
        text, complete = text_of(chosen)
    need(sum(map(len, chosen)) <= LIMITS["items"], "SESSION_BUDGET", f"more than {LIMITS['items']} entries may not be cut")

    kept = {e.turn.id for g in chosen for e in g}
    lost |= {e.turn.id: "over-budget" for e in entries if e.turn.id not in kept}
    loss: dict[str, dict[str, dict[str, Any]]] = {}
    for i in sorted(lost.keys() - gone):
        row = loss.setdefault(lost[i], {}).setdefault(turns[i].kind, {"ids": [], "tokens": 0})
        row["ids"].append(i)
        row["tokens"] += counter.count(_line(_Entry(turns[i])))
    ordered = tuple(sorted(kept, key=place.__getitem__))
    body: dict[str, Json] = {
        "schema": OUTPUT,
        "binding": state.binding(),
        "projection": projection,
        "expiresAt": expires,
        "counter": [counter.name, counter.digest],
        "budget": [budget.total, budget.answer, budget.tools],
        "text": text,
        "kept": ordered,
        "loss": loss,
        "complete": complete,
        "withheld": withheld,
    }
    return SessionContext(
        text, ordered, loss, complete, withheld, tokens, (counter.name, counter.digest), projection, state.binding(), expires, digest_of(body)
    )
