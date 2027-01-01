"""Offline editable concept drafts built from authored clauses and the incumbent reader."""

from __future__ import annotations

import re
from collections.abc import Callable, Collection, Sequence
from dataclasses import dataclass, replace
from typing import Final, Literal

from ...brief.reader import ground
from ...brief.request import request as read_request
from ...brief.words import Locale, fold
from ...brief.world import World
from ...canonical import digest_of
from ...data.candidates import Candidate, make
from ...data.scene import Op
from ...data.schema import Task, judge
from ...errors import Refusal, need

type Field = Literal["audience", "purpose", "affect", "venue", "dimensions", "references", "budget", "deliverables", "exclusions", "design"]
type Status = Literal["preview", "ask", "manual", "refused"]
_FIELDS: Final[dict[str, Field]] = {
    "audience": "audience",
    "public": "audience",
    "purpose": "purpose",
    "objectif": "purpose",
    "affect": "affect",
    "arc": "affect",
    "venue": "venue",
    "lieu": "venue",
    "dimensions": "dimensions",
    "references": "references",
    "budget": "budget",
    "deliverables": "deliverables",
    "livrables": "deliverables",
    "exclusions": "exclusions",
    "design": "design",
}
_WHITE_WALLS = frozenset({"keep the walls white", "garde les murs blancs", "gardez les murs blancs"})
_MAX_CLAUSES = 24
_MAX_TEXT = 4000


@dataclass(frozen=True, slots=True)
class Clause:
    """One exact original occurrence. An unlabelled line stays a design clause."""

    id: str
    field: Field
    text: str
    state: Literal["supplied", "unresolved"]
    span: tuple[int, int]


@dataclass(frozen=True, slots=True)
class Scope:
    project: str
    actor: str
    world: str
    evidence: frozenset[str]
    operation_limit: int


@dataclass(frozen=True, slots=True)
class Draft:
    id: str
    locale: Locale
    text: str
    scope: Scope
    clauses: tuple[Clause, ...]

    def digest(self) -> str:
        scope = self.scope
        return digest_of([
            self.id, self.locale, self.text, [scope.project, scope.actor, scope.world, sorted(scope.evidence), scope.operation_limit],
            [[c.id, c.field, c.text, c.state, list(c.span)] for c in self.clauses],
        ])  # fmt: skip


@dataclass(frozen=True, slots=True)
class Alternative:
    """An authored variant of one design occurrence."""

    label: str
    occurrence: str
    wording: str


@dataclass(frozen=True, slots=True)
class Preview:
    label: str
    candidate: Candidate
    inverse: tuple[Op, ...]
    before: str
    after: str


@dataclass(frozen=True, slots=True)
class Decision:
    status: Status
    reason: str | None
    clauses: tuple[Clause, ...] = ()
    focus: str | None = None
    previews: tuple[Preview, ...] = ()


def _line(text: str, offset: int, id_: str) -> Clause:
    label, separator, value = text.partition(":")
    field = _FIELDS.get(fold(label.strip()), "design") if separator else "design"
    use_value = separator and fold(label.strip()) in _FIELDS
    words = value if use_value else text
    start = offset + (len(label) + 1 if use_value else 0) + len(words) - len(words.lstrip())
    content = words.strip()
    return Clause(id_, field, content, "supplied" if content else "unresolved", (start, start + len(content)))


def draft(id_: str, text: str, locale: Locale, scope: Scope) -> Draft:
    need(bool(id_) and 0 < len(text) <= _MAX_TEXT, "DRAFT_LENGTH", "the draft is missing or too long")
    lines = [m for m in re.finditer(r"[^\r\n]+", text) if m[0].strip()]
    need(0 < len(lines) <= _MAX_CLAUSES, "DRAFT_LENGTH", "the draft has too many clauses")
    clauses = tuple(_line(m[0], m.start(), digest_of([id_, i])) for i, m in enumerate(lines))
    return Draft(id_, locale, text, scope, clauses)


def clarify(previous: Draft, digest: str, occurrence: str, wording: str, current: Scope) -> Draft:
    """Update the exact authored clause and rebase following spans."""
    need(digest == previous.digest() and current == previous.scope, "STALE_DRAFT", "this answer refers to another draft")
    clause = next((c for c in previous.clauses if c.id == occurrence), None)
    need(clause is not None and bool(wording.strip()) and re.search(r"[\r\n]", wording) is None, "UNKNOWN_OCCURRENCE", "identify one authored clause")
    assert clause is not None  # noqa: S101 - narrowed by the check
    a, b = clause.span
    text = previous.text[:a] + wording.strip() + previous.text[b:]
    changed = draft(previous.id, text, previous.locale, previous.scope)
    need(len(changed.clauses) == len(previous.clauses), "CLAUSE_CHANGED", "the reply changes the shape of the brief")
    need(
        all(a.field == b.field for a, b in zip(previous.clauses, changed.clauses, strict=True)), "CLAUSE_CHANGED", "the reply changes the clause type"
    )
    return changed


def _preview(
    world: World, text: str, operations: Sequence[Op], *, protected_walls: Collection[str], protected: Collection[str], label: str
) -> Preview:
    candidate = make(operations)
    task = Task(world.scene, text, (), (), world.timing, (candidate,))
    need(bool(operations), "NO_EDIT", "state a scene edit for this alternative")
    need(len({(op.type, op.target) for op in operations}) == len(operations), "OVERLAPPING_EDIT", "an alternative edits a field twice")
    forward = judge(task, candidate)
    need(forward.feasible and forward.after is not None, "UNVERIFIED_EDIT", "the proposed edit failed hard checks")
    assert forward.after is not None  # noqa: S101 - narrowed by the check
    before, after = world.scene.by_id(), forward.after.by_id()
    need(all(after[name].material == "white" for name in protected_walls), "WALLS_NOT_WHITE", "the wall finish would violate the exclusion")
    need(all(before[name] == after[name] for name in protected if name in before), "PROTECTED", "an alternative changes a protected object")
    inverse = tuple(
        Op(op.type, op.target, before[op.target].position if op.type == "move" else before[op.target].rotation) for op in reversed(operations)
    )
    back = judge(replace(task, scene=forward.after), make(inverse))
    need(back.feasible and back.after == world.scene, "INVERSE_UNVERIFIED", "the inverse did not restore equivalent content")
    return Preview(label, candidate, inverse, world.scene.digest(), forward.after.digest())


def propose(
    authored: Draft,
    world: World,
    current: Callable[[], Scope],
    allowed: Callable[[Scope, frozenset[str]], bool],
    alternatives: Sequence[Alternative] = (),
) -> Decision:
    """Produce verified clone previews for explicitly offered alternatives or a full handoff."""
    scope = authored.scope

    def check() -> None:
        need(scope == current() and scope.world == world.digest(), "STALE_DRAFT", "the project or frozen scene changed")
        need(allowed(scope, scope.evidence), "RIGHTS_CHANGED", "an authored reference is no longer available")
        need(1 <= scope.operation_limit <= 64, "DRAFT_BUDGET", "the edit budget is outside the fixture limit")

    try:
        check()
        if opening := next((c for c in authored.clauses if c.state == "unresolved"), None):
            return Decision("ask", "missing-" + opening.field, authored.clauses, opening.id)
        designs = tuple(c for c in authored.clauses if c.field == "design")
        if not designs:
            external = next((c for c in authored.clauses if c.field == "deliverables"), None)
            if external:
                return Decision("manual", "unsupported-deliverables", authored.clauses, external.id)
            return Decision("ask", "missing-design", authored.clauses)
        need(len(alternatives) <= 4 and len({a.label for a in alternatives}) == len(alternatives), "ALTERNATIVES_REFUSED", "invalid alternatives")
        options = [("authored", None), *((a.label, a) for a in alternatives)]
        previews: dict[str, Preview] = {}
        for label, other in options:
            need(other is None or any(c.id == other.occurrence for c in designs), "UNKNOWN_OCCURRENCE", "the variant has no design clause")
            operations: list[Op] = []
            walls: set[str] = set()
            protected: set[str] = set()
            for c in authored.clauses:
                check()
                text = other.wording if other is not None and c.id == other.occurrence else c.text
                if fold(text.rstrip(".")) in _WHITE_WALLS:
                    walls.update(o.id for o in world.scene.objects if o.kind == "wall")
                    if not walls:
                        return Decision("ask", "which-walls", authored.clauses, c.id)
                    continue
                if c.field in {"deliverables", "exclusions", "dimensions", "references", "budget"}:
                    return Decision("manual", "unsupported-" + c.field, authored.clauses, c.id)
                if c.field != "design":
                    continue
                reading = ground(text, authored.locale, world)
                if reading.status != "proceed":
                    if reading.refused in {"locked", "not-permitted", "cue-muted"}:
                        return Decision("refused", reading.refused, authored.clauses, c.id)
                    status: Status = (
                        "ask"
                        if reading.question and reading.question.about in {"whose-side", "missing-unit", "which-object", "missing-amount"}
                        else "manual"
                    )
                    return Decision(status, reading.question.about if reading.question else reading.refused, authored.clauses, c.id)
                if any(w.kind not in {"move", "turn", "protect"} for w in reading.wants):
                    return Decision("manual", "unsupported-step", authored.clauses, c.id)
                protected.update(name for w in reading.wants if w.kind == "protect" for name in w.ids)
                changes = tuple(w for w in reading.wants if w.kind != "protect")
                if not changes:
                    continue
                request = read_request(replace(reading, wants=changes), world, scope.project, scope.world, 0)
                operations.extend(op for candidate in request.task.candidates for op in candidate.ops)
            need(len(operations) <= scope.operation_limit, "DRAFT_BUDGET", "this alternative exceeds the authorized operation count")
            preview = _preview(world, authored.text, operations, protected_walls=walls, protected=protected, label=label)
            previews.setdefault(preview.candidate.id, preview)
        check()
        return Decision("preview", None, authored.clauses, previews=tuple(previews.values()))
    except Refusal as fault:
        return Decision("refused", fault.code)
