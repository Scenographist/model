"""What a planner is given of a long conversation (#328).

There is no summary, and nothing is kept here from one turn to the next. The
product sends what is true now, and the context is made anew from it. An earlier
answer comes back only when everything it rested on still holds. So a source that
was withdrawn, a fact that was corrected and an old state of the scene can't live
on inside a paraphrase.

`Compacted.rests` names what a new answer rests on. The product keeps these ids
with the answer, without a text, and sends them again with the next turn.
"""

import json
import re
from collections.abc import Callable, Mapping, Sequence
from dataclasses import dataclass
from typing import Any, Final, Literal

from ..canonical import MAX_SAFE_INTEGER, Json, canonical, digest_of, parse_json
from ..errors import need

SCHEMA: Final = "sceno.model.session-projection/v1"
LIMITS: Final = {
    "bytes": 2 * 1024 * 1024,
    "turns": 400,
    "holds": 200,
    "witnesses": 200,
    "objects": 200,
    "refs": 50,
    "rests": 1_000,
    "text": 10_000,
    "lifetime_ms": 60_000,
}
HOLDS: Final = frozenset({"lock", "refusal", "rights", "pin", "fact", "preference", "decision", "venue-constraint", "exclusion", "name", "safety"})
"""The ledger, the pins and the accepted memory of a session, under the product's own names."""
EVENTS: Final = frozenset({"question", "proposal", "applied", "undone", "scene-changed"})
OUTCOMES: Final = frozenset({"applied", "rejected", "set-aside"})
STATUS: Final = frozenset({"confirmed", "unconfirmed", "disputed"})
BASIS: Final = frozenset({"stated", "calibrated", "estimated"})

_HEX64: Final = re.compile(r"[0-9a-f]{64}")
_HALF: Final = re.compile("[\ud800-\udfff]")
_WORD: Final = re.compile(r"\w+")
_ID: Final = re.compile(r"[\w:.\-]{1,100}", re.ASCII)
_TOP: Final = frozenset(
    {
        "schema", "projectId", "sessionId", "generation", "clearedThrough", "epoch", "issuedAt", "expiresAt", "scene", "question", "refs",
        "turns", "holds", "witnesses", "objects", "digest",
    }
)  # fmt: skip
_SCENE: Final = frozenset({"id", "revision", "sha256"})
_TURN: Final = frozenset({"seq", "role", "text", "refs", "event", "revision", "rests"})
_EVENT: Final = frozenset({"kind", "id", "outcome"})
_HOLD: Final = frozenset({"id", "kind", "topic", "text", "objectId", "seq", "supersededBy", "rests"})
_WITNESS: Final = frozenset({"id", "source", "revision", "sha256", "text", "status", "measurement", "dispute", "expiresAt"})
_MEASUREMENT: Final = frozenset({"value", "unit", "basis"})
_OBJECT: Final = frozenset({"id", "name", "state", "replacedBy"})


@dataclass(frozen=True, slots=True)
class Scene:
    id: str
    revision: int
    sha256: str


@dataclass(frozen=True, slots=True)
class Turn:
    seq: int
    role: Literal["user", "assistant"]
    text: str
    refs: tuple[str, ...]
    event: tuple[str, str | None, str | None] | None
    """Kind, id and outcome."""
    revision: int | None
    """The state of the scene that an answer was about. None when it was about none."""
    rests: tuple[str, ...]
    """What it was made from: ids of holds and witnesses, and `turn:3` for a turn."""

    @property
    def id(self) -> str:
        return f"turn:{self.seq}"


@dataclass(frozen=True, slots=True)
class Hold:
    id: str
    kind: str
    topic: str | None
    text: str
    object_id: str | None
    seq: int | None
    """The message it was read from."""
    superseded_by: str | None
    rests: tuple[str, ...]


@dataclass(frozen=True, slots=True)
class Witness:
    id: str
    source: str
    revision: str
    sha256: str
    text: str
    status: str
    measurement: tuple[float, str, str] | None
    """Value, unit as written in the source, and basis."""
    dispute: str | None
    expires_at: int

    @property
    def verified(self) -> bool:
        """A number that a person confirmed, and that the source states or a calibration gave. An estimate never is one."""
        return self.measurement is not None and self.status == "confirmed" and self.measurement[2] != "estimated"


@dataclass(frozen=True, slots=True)
class Object:
    id: str
    name: str
    gone: bool
    replaced_by: str | None


@dataclass(frozen=True, slots=True)
class SessionProjection:
    project: str
    session: str
    epoch: int
    expires_at: int
    scene: Scene | None
    question: str
    refs: tuple[str, ...]
    turns: tuple[Turn, ...]
    holds: tuple[Hold, ...]
    witnesses: tuple[Witness, ...]
    objects: tuple[Object, ...]
    digest: str


@dataclass(frozen=True, slots=True)
class Budget:
    """In tokens. What is kept for the answer and the tools is never used for history."""

    total: int
    output: int
    tools: int
    history: int
    """The most that earlier turns may take, also when more would fit."""


@dataclass(frozen=True, slots=True)
class Compacted:
    data: str
    """One line of JSON for a prompt. An order that somebody quoted inside stays a string."""
    rests: tuple[str, ...]
    tokens: int
    counted: Literal["tokenizer", "estimate"]
    shown: tuple[int, ...]
    """The earlier turns that are in `data`."""
    left_out_for_space: int
    withheld: bool
    """Something no longer holds and was left out. How much is not said, because that would count what may not be seen."""
    projection: str


def estimate(text: str) -> int:
    """Without an admitted tokenizer: three bytes for a token. More than most have in English, so it rather leaves space."""
    return -(-len(text.encode("utf-8")) // 3)


def _shape(ok: object, why: str) -> None:
    need(ok, "SESSION_SHAPE", why)


def _closed(value: Any, keys: frozenset[str]) -> Mapping[str, Any]:
    _shape(isinstance(value, dict) and value.keys() == keys, "the fields are not those of the contract")
    result: Mapping[str, Any] = value
    return result


def _text(value: Any, most: int = 512, least: int = 1) -> str:
    _shape(isinstance(value, str) and least <= len(value) <= most, "a text is missing, empty or too long")
    return str(value)


def _id(value: Any) -> str:
    _shape(isinstance(value, str) and _ID.fullmatch(value), "an id is malformed")
    return str(value)


def _maybe_id(value: Any) -> str | None:
    return None if value is None else _id(value)


def _hex(value: Any) -> str:
    _shape(isinstance(value, str) and _HEX64.fullmatch(value), "a digest is not a SHA-256")
    return str(value)


def _count(value: Any, least: int = 0) -> int:
    _shape(type(value) is int and least <= value <= MAX_SAFE_INTEGER, "a number is not a whole number in range")
    return int(value)


def _list(value: Any, most: int) -> list[Any]:
    _shape(isinstance(value, list) and len(value) <= most, "a list is missing or too long")
    result: list[Any] = value
    return result


def _ids(value: Any, most: int) -> tuple[str, ...]:
    found = tuple(_id(v) for v in _list(value, most))
    _shape(len(set(found)) == len(found), "an id is there twice")
    return found


def _one_of(value: Any, known: frozenset[str]) -> str:
    _shape(isinstance(value, str) and value in known, "an unknown kind")
    return str(value)


def _event(value: Any) -> tuple[str, str | None, str | None]:
    v = _closed(value, _EVENT)
    kind = _one_of(v["kind"], EVENTS)
    outcome = None if v["outcome"] is None else _one_of(v["outcome"], OUTCOMES)
    _shape(outcome is None or kind == "proposal", "only a proposal has an outcome")
    return kind, _maybe_id(v["id"]), outcome


def _turn(value: Any) -> Turn:
    v = _closed(value, _TURN)
    role: Literal["user", "assistant"] = "user" if _one_of(v["role"], frozenset({"user", "assistant"})) == "user" else "assistant"
    return Turn(
        _count(v["seq"], 1),
        role,
        _text(v["text"], LIMITS["text"], 0),
        _ids(v["refs"], LIMITS["refs"]),
        None if v["event"] is None else _event(v["event"]),
        None if v["revision"] is None else _count(v["revision"]),
        _ids(v["rests"], LIMITS["rests"]),
    )


def _hold(value: Any) -> Hold:
    v = _closed(value, _HOLD)
    return Hold(
        _id(v["id"]),
        _one_of(v["kind"], HOLDS),
        None if v["topic"] is None else _text(v["topic"], 100),
        _text(v["text"], 2000),
        _maybe_id(v["objectId"]),
        None if v["seq"] is None else _count(v["seq"], 1),
        _maybe_id(v["supersededBy"]),
        _ids(v["rests"], LIMITS["rests"]),
    )


def _witness(value: Any) -> Witness:
    v = _closed(value, _WITNESS)
    measurement = None
    if v["measurement"] is not None:
        m = _closed(v["measurement"], _MEASUREMENT)
        number = m["value"]
        _shape(isinstance(number, int | float) and not isinstance(number, bool), "a measurement has no number")
        measurement = (number, _text(m["unit"], 20), _one_of(m["basis"], BASIS))
    dispute, status = _maybe_id(v["dispute"]), _one_of(v["status"], STATUS)
    _shape((dispute is not None) == (status == "disputed"), "a dispute and its state do not fit")
    return Witness(
        _id(v["id"]),
        _text(v["source"]),
        _text(v["revision"]),
        _hex(v["sha256"]),
        _text(v["text"], 2000),
        status,
        measurement,
        dispute,
        _count(v["expiresAt"]),
    )


def _object(value: Any) -> Object:
    v = _closed(value, _OBJECT)
    state, replaced = _one_of(v["state"], frozenset({"current", "deleted"})), _maybe_id(v["replacedBy"])
    _shape(replaced is None or state == "deleted", "an object that is there was replaced")
    return Object(_id(v["id"]), _text(v["name"], 200), state == "deleted", replaced)


def read_session(raw: bytes, *, project: str, session: str, epoch: int, scene: Scene | None, now_ms: int) -> SessionProjection:
    """All of it or a refusal. The scope comes from the authenticated caller and never from the document alone."""
    need(len(raw) <= LIMITS["bytes"], "SESSION_TOO_LARGE", "the projection is too large")
    value = _closed(parse_json(raw), _TOP)
    _shape(not _HALF.search(json.dumps(value, ensure_ascii=False)), "a text is not well-formed")
    _shape(value["schema"] == SCHEMA, "another contract")
    need(
        digest_of({k: v for k, v in value.items() if k != "digest"}) == value["digest"],
        "SESSION_DIGEST",
        "the projection is not the one its digest names",
    )
    need(
        (_id(value["projectId"]), _id(value["sessionId"]), _count(value["epoch"])) == (project, session, epoch),
        "SESSION_SCOPE",
        "the projection belongs to another scope",
    )
    s = None if value["scene"] is None else _closed(value["scene"], _SCENE)
    held = None if s is None else Scene(_id(s["id"]), _count(s["revision"]), _hex(s["sha256"]))
    need(held == scene, "SESSION_STALE", "the projection is of another state of the scene")
    issued, expires, cleared = _count(value["issuedAt"]), _count(value["expiresAt"]), _count(value["clearedThrough"])
    _count(value["generation"])
    _shape(issued <= now_ms and issued < expires <= issued + LIMITS["lifetime_ms"], "the projection lives too long, or comes from the future")
    need(now_ms < expires, "SESSION_EXPIRED", "the projection has run out")
    turns = tuple(_turn(t) for t in _list(value["turns"], LIMITS["turns"]))
    _shape(all(a.seq < b.seq for a, b in zip(turns, turns[1:], strict=False)), "the turns are not in order")
    _shape(all(t.seq > cleared for t in turns), "a turn was cleared")
    _shape(held is None or all(t.revision is None or t.revision <= held.revision for t in turns), "an answer is about a later scene")
    holds = tuple(_hold(h) for h in _list(value["holds"], LIMITS["holds"]))
    witnesses = tuple(_witness(w) for w in _list(value["witnesses"], LIMITS["witnesses"]))
    objects = tuple(_object(o) for o in _list(value["objects"], LIMITS["objects"]))
    named = [*(h.id for h in holds), *(w.id for w in witnesses)]
    _shape(len(set(named)) == len(named) and len({o.id for o in objects}) == len(objects), "an id is there twice")
    later = {h.id: h.superseded_by for h in holds}
    for h in holds:
        seen, at = {h.id}, h.superseded_by
        while at is not None:
            _shape(at in later and at not in seen, "a correction names nothing, or itself")
            seen.add(at)
            at = later[at]
    sides = [w.dispute for w in witnesses if w.dispute is not None]
    _shape(all(sides.count(d) > 1 for d in sides), "one side of a dispute is missing")
    need(all(w.expires_at >= expires for w in witnesses), "SESSION_SHAPE", "a right ends before the projection does")
    return SessionProjection(
        project,
        session,
        epoch,
        expires,
        held,
        _text(value["question"], LIMITS["text"]),
        _ids(value["refs"], LIMITS["refs"]),
        turns,
        holds,
        witnesses,
        objects,
        str(value["digest"]),
    )


def _words(text: str) -> frozenset[str]:
    return frozenset(w for w in _WORD.findall(text.casefold()) if len(w) > 2)


def _line(value: Json) -> str:
    return canonical(value).replace("<", "\\u003c").replace(">", "\\u003e").replace("\u2028", "\\u2028").replace("\u2029", "\\u2029")


def compact(
    p: SessionProjection,
    budget: Budget,
    *,
    now_ms: Callable[[], int],
    check: Callable[[Sequence[str]], None],
    count: Callable[[str], int] | None = None,
) -> Compacted:
    """Everything that binds the answer, and then as much of the conversation as fits.

    `check` gets the ids of the witnesses and raises when one may no longer be used. It is asked before the work and
    once more before the context leaves. When the binding part doesn't fit, this refuses. It never drops a constraint.
    """
    need(min(budget.total, budget.output, budget.tools, budget.history) >= 0, "SESSION_BUDGET", "a budget is negative")
    size = count or estimate
    sources = [w.id for w in p.witnesses]

    def still(ids: Sequence[str]) -> None:
        need(now_ms() < p.expires_at, "SESSION_EXPIRED", "the projection has run out")
        check(ids)

    still(sources)
    witness = {w.id: w for w in p.witnesses}
    # A hold stands when nothing replaced it and all that it rests on stands. What is unknown doesn't.
    active = {h.id: h for h in p.holds if h.superseded_by is None}
    standing = dict(active)
    while lost := [i for i, h in standing.items() if not all(r in standing or r in witness for r in h.rests)]:
        for i in lost:
            del standing[i]
    replaced = {h.seq for h in p.holds if h.id not in standing and h.seq is not None}

    # An answer that saw a turn may repeat it, so it falls with it. The turns are in order, so one pass is enough.
    usable: dict[str, Turn] = {}
    for t in p.turns:
        # An old answer about another state of the scene isn't repeated.
        now = t.role == "user" or t.revision is None or (p.scene is not None and t.revision == p.scene.revision)
        if now and t.seq not in replaced and all(r in standing or r in witness or r in usable for r in t.rests):
            usable[t.id] = t

    objects = {o.id: o for o in p.objects}
    good = [t for t in usable.values() if t.text]
    # A question of ours is open until the person has said something after it.
    said = max((t.seq for t in p.turns if t.role == "user"), default=0)
    asked = [t for t in p.turns if t.event and t.event[0] == "question" and t.seq > said]
    questions = [t for t in asked if t in good]
    lost_decisions = sorted({h.kind for i, h in active.items() if i not in standing})
    wanted, about = _words(p.question), set(p.refs)

    def card(i: str) -> Json:
        o = objects.get(i)
        if o is None:
            return {"id": i, "state": "unknown"}
        return {"id": i, "name": o.name, "state": "deleted" if o.gone else "current", "now": o.replaced_by}

    def shown_witness(w: Witness) -> Json:
        m = w.measurement
        return {
            "id": w.id,
            "text": w.text,
            "source": w.source,
            "revision": w.revision,
            "status": w.status,
            "dispute": w.dispute,
            "measurement": None if m is None else {"value": m[0], "unit": m[1], "basis": m[2], "verified": w.verified},
        }

    def build(turns: Sequence[Turn], extra: Sequence[Witness]) -> tuple[str, tuple[str, ...]]:
        """The ids that the texts rest on come with them, so none is shown without its source."""
        ids = {r for h in standing.values() for r in h.rests} | {r for t in (*turns, *questions) for r in t.rests} | {w.id for w in extra}
        groups = {witness[i].dispute for i in ids if i in witness} - {None}
        seen = [w for w in p.witnesses if w.id in ids or w.dispute in groups]
        named = {*p.refs, *(h.object_id for h in standing.values() if h.object_id), *(r for t in (*turns, *questions) for r in t.refs)}
        # A replaced object brings the one that is there now.
        named |= {n for i in list(named) if (o := objects.get(i)) and (n := o.replaced_by)}
        value: Json = {
            "question": p.question,
            "refs": list(p.refs),
            "holds": [{"id": h.id, "kind": h.kind, "topic": h.topic, "text": h.text, "object": h.object_id} for h in standing.values()],
            "evidence": [shown_witness(w) for w in seen],
            "objects": [card(i) for i in sorted(named)],
            "open": [
                # A question that may not be repeated is still open.
                *({"kind": "question", "text": t.text if t in questions else None} for t in asked),
                *({"kind": "decision-lost-its-source", "about": k} for k in lost_decisions),
                *({"kind": "sources-disagree", "about": g} for g in sorted({w.dispute for w in seen if w.dispute})),
            ],
            "turns": [
                {
                    "role": t.role,
                    "text": t.text,
                    "refs": list(t.refs),
                    "event": None if t.event is None else {"kind": t.event[0], "outcome": t.event[2]},
                }
                for t in turns
            ],
            "complete": len(turns) + len(questions) == len(p.turns) and not lost_decisions,
        }
        return _line(value), (*standing, *(w.id for w in seen), *sorted((t.id for t in (*turns, *questions)), key=lambda i: int(i[5:])))

    def near(text: str, refs: Sequence[str], at: float) -> float:
        shared = len(wanted & _words(text)) / max(1, len(wanted))
        return 3 * bool(about & set(refs)) + 2 * shared + at

    room = budget.total - budget.output - budget.tools
    bare, _ = build((), ())
    base = size(bare)
    need(base <= room, "SESSION_BUDGET", "what binds the answer does not fit")
    # The nearest first; at the same distance the later one. Sizes are of the parts, so the whole is measured once more below.
    extra: list[Witness] = []
    turns: list[Turn] = []
    used = 0
    pool: list[tuple[float, int, Turn | Witness]] = [
        *((near(t.text, t.refs, t.seq / max(1, p.turns[-1].seq)), t.seq, t) for t in good if t not in questions),
        *((s, 0, w) for w in p.witnesses if (s := near(w.text, (), 0.0)) > 0),
    ]
    for _, _, part in sorted(pool, key=lambda x: (-x[0], -x[1])):
        try_turns = sorted([*turns, part], key=lambda t: t.seq) if isinstance(part, Turn) else turns
        try_extra = [*extra, part] if isinstance(part, Witness) else extra
        whole = size(build(try_turns, try_extra)[0])
        if whole <= room and whole - base <= budget.history:
            turns, extra, used = try_turns, try_extra, whole - base
    data, rests = build(turns, extra)
    result = Compacted(
        data=data,
        rests=rests,
        tokens=base + used,
        counted="estimate" if count is None else "tokenizer",
        shown=tuple(t.seq for t in turns),
        left_out_for_space=len(good) - len(questions) - len(turns),
        withheld=len(good) < sum(bool(t.text) for t in p.turns) or bool(lost_decisions),
        projection=p.digest,
    )
    still(sources)
    return result
