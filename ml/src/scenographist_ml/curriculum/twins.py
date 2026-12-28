"""One room, its question, and twins that change one thing. All of them offer the same edits.

A twin is kept only when the change makes another answer right, by a clear distance. So a ranker that looks at the
edits and not at what changed is wrong on one of the two.
"""

import math
from collections.abc import Sequence
from dataclasses import dataclass, replace
from typing import Literal

from ..canonical import Json, digest_of, sha256_hex
from ..data.candidates import Candidate, make
from ..data.generate import Dice
from ..data.labels import HALF_LOST, utility
from ..data.scene import TICKS_PER_SECOND, Op, Scene, scene_violations
from ..data.schema import Sample, Task, judge, open_questions, sample_digest
from ..errors import Refusal, need
from .domains import DOMAINS, SCALES, STORE, Room, store
from .witness import CLEAR, allowed

GENERATOR = "domain-curriculum/1"
SEED = "domain-curriculum-2026-12-28"
type Change = Literal["none", "constraint", "position", "relationship", "viewpoint", "timing", "material", "unknown", "impossible"]
CHANGES: tuple[Change, ...] = ("none", "constraint", "position", "relationship", "viewpoint", "timing", "material", "unknown", "impossible")
#: Two worlds in a row use the same made-up things, so they are related and stay in one split.
KIT = 2
#: The least distance in the written preference between the right edit and the one that was right before the change.
CLEARLY = 0.04
#: Metres between the places that the search for a good edit looks at.
GRID = 0.25


@dataclass(frozen=True, slots=True)
class Decision:
    """Which answer is right. `expected` and `allowed` are measured. `best` follows from a written formula."""

    expected: Literal["rank", "abstain"]
    reason: str | None
    allowed: tuple[str, ...]
    #: Edits that the formula puts first.
    best: tuple[str, ...]
    #: How far the next allowed edit is behind. None when there is none.
    margin: float | None

    def to_json(self) -> dict[str, Json]:
        return {
            "facts": {"expected": self.expected, "reason": self.reason, "allowed": list(self.allowed)},
            "preference": {"basis": "synthetic-formula/1", "best": list(self.best), "margin": None if self.margin is None else round(self.margin, 6)},
        }  # fmt: skip


@dataclass(frozen=True, slots=True)
class Case:
    domain: str
    world: int
    change: Change
    scale: str
    sample: Sample
    decision: Decision
    #: Allowed by the rules of `data/scene.py`, which take glass for a wall.
    by_rules: tuple[str, ...]


def decide(task: Task) -> Decision:
    """From the second way to measure, and the same formula that labels the other synthetic data."""
    fine = [c for c in task.candidates if allowed(task, c)]
    asks = [c for c in fine if open_questions(task, c)]
    usable = [c for c in fine if c not in asks]
    if not usable:
        return Decision("abstain", "unknown-requirement" if asks else "no-feasible-candidate", (), (), None)
    worth = {c.id: utility(task, c, replace(judge(task, c), feasible=True)) for c in usable}
    top = max(worth.values())
    best = tuple(sorted(i for i, v in worth.items() if top - v < 1e-9))
    rest = [v for i, v in worth.items() if i not in best]
    return Decision("rank", None, tuple(sorted(worth)), best, top - max(rest) if rest else None)


def _task(room: Room, scene_id: str, revision: int) -> Task:
    s = room.draft
    return Task(Scene(scene_id, revision, s.discipline, s.bounds, tuple(s.objects)), s.brief, tuple(s.constraints), tuple(s.objectives), s.timing, ())


def _with(task: Task, i: str, **changes: object) -> Task:
    objects = tuple(replace(o, **changes) if o.id == i else o for o in task.scene.objects)  # type: ignore[arg-type]
    return replace(task, scene=replace(task.scene, objects=objects))


def _moved(task: Task, i: str, dx: float, dz: float) -> Task:
    x, y, z = task.scene.by_id()[i].position
    return _with(task, i, position=(round(x + dx, 2), y, round(z + dz, 2)))


def twin(room: Room, task: Task, change: Change, d: Dice) -> Task:
    """The same question with one thing different."""
    rule, wish, wait = task.constraints[0], task.objectives[0], task.constraints[2]
    assert rule.metres is not None and wait.ticks is not None  # noqa: S101 - `domains` always sets them

    def ruled(metres: float | None, said: str) -> Task:
        brief = task.brief.replace(f"never within {rule.metres} m of", said, 1)
        return replace(task, constraints=(replace(rule, metres=metres), *task.constraints[1:]), brief=brief)

    match change:
        case "none":
            return task
        case "constraint":
            metres = round(rule.metres + d.between(0.7, 1.4), 2)
            return ruled(metres, f"never within {metres} m of")
        case "unknown":
            return ruled(None, "and needs enough room to")
        case "impossible":
            metres = round(sum(task.scene.bounds[:2]) + d.between(0.5, 2), 2)
            return ruled(metres, f"never within {metres} m of")
        case "position":
            return _moved(task, room.near, d.one_of((-1.0, 1.0)) * d.between(0.2, 0.8), d.between(1.2, 2.4))
        case "relationship":
            names = {o.id: o.name for o in task.scene.objects}
            brief = task.brief.replace(f"m from {names[room.near]}", f"m from {names[room.other]}", 1)
            return replace(task, objectives=(replace(wish, refs=(room.target, room.other)), *task.objectives[1:]), brief=brief)
        case "viewpoint":
            return _moved(task, room.viewer, d.one_of((-1.0, 1.0)) * d.between(1.6, 3.4), 0.0)
        case "timing":
            later = {**task.timing.cues, room.first: task.timing.cues[room.first] + d.whole(3, 6) * TICKS_PER_SECOND}
            return replace(task, timing=replace(task.timing, cues=later))
        case "material":
            return _with(task, room.target, material="clear glass")
    raise Refusal("CHANGE_UNKNOWN", f"{change} is no change")


def _places(task: Task, target: str) -> list[Op]:
    w, d, _ = task.scene.bounds
    o = task.scene.by_id()[target]
    # What it could reach anywhere on the floor, without the strip of stored things.
    ex, ez = o.size[0] / 2, o.size[1] / 2
    across, deep = int((w - 2 * ex) / GRID), int((d - STORE - 2 * ez) / GRID)
    return [
        Op("move", target, (round(-w / 2 + ex + GRID * i, 2), o.position[1], round(-d / 2 + STORE + ez + GRID * j, 2)))
        for i in range(across + 1) for j in range(deep + 1)
    ]  # fmt: skip


def _best_edit(task: Task, target: str, second: str) -> Candidate | None:
    """The best place on the grid with the best time. Places go in the order of the formula, so the first allowed one is it."""
    near, deep, due, wait, rule = *task.objectives, task.constraints[2], task.constraints[0]
    if rule.metres is not None and rule.metres > sum(task.scene.bounds[:2]):
        return None
    when = max(int(due.value), task.timing.cues[wait.objects[0]] + (wait.ticks or 0))
    by_id = task.scene.by_id()
    was = by_id[target].position
    wishes = [(by_id[o.refs[1]].position, o.value) for o in (near, deep)]
    found: list[tuple[float, Op]] = []
    for op in _places(task, target):
        assert isinstance(op.value, tuple)  # noqa: S101 - for the type checker
        x, _, z = op.value
        errors = [abs(math.hypot(x - to[0], z - to[2]) - value) for to, value in wishes]
        # The order of `labels.utility`: all of them have the same time and touch the same things.
        found.append((sum(e / (e + HALF_LOST["distance"]) for e in errors) / 3 + 0.06 * math.log1p(math.dist(op.value, was)), op))
    found.sort(key=lambda f: f[0])
    clear = by_id[target].material in CLEAR
    for _, op in found:
        c = make([op], {second: when})
        # The quick way first. It is stricter, but for things that are clear.
        if (clear or judge(task, c).feasible) and allowed(task, c):
            return c
    return None


def _offered(room: Room, base: Task, answers: Sequence[Candidate], d: Dice) -> tuple[Candidate, ...]:
    """The best edit of each twin, halves of the first one, and near misses. The same list for all of them."""
    first = answers[0]
    place, when = first.ops[0], first.cues[room.second]
    assert isinstance(place.value, tuple)  # noqa: S101 - for the type checker, every answer is a move
    x, y, z = place.value
    later = {room.second: when + d.whole(8, 14) * TICKS_PER_SECOND}
    found = [
        *answers,
        # Each half of an edit that needs both.
        make([place]), make([], first.cues),
        make([place], {room.second: base.timing.cues[room.first]}), make([place], later),
        make([Op("move", room.target, (round(x + d.between(0.5, 0.9), 2), y, round(z + d.between(0.4, 0.8), 2)))], first.cues),
        make([Op("move", room.target, (round(base.scene.bounds[0] / 2 + 1, 2), y, z))], first.cues),
        make([Op("move", room.subject, (x, base.scene.by_id()[room.subject].position[1], z))], first.cues),
        make([Op("rotate", room.target, (0.0, 90.0, 0.0))], first.cues),
    ]  # fmt: skip
    return tuple({c.id: c for c in found}.values())


def _flips(base: Decision, other: Decision, task: Task) -> bool:
    if other.expected == "abstain" or base.expected == "abstain":
        return other.expected != base.expected
    if set(base.best) & set(other.best):
        return False
    # What was right before is not allowed any more, or is clearly worse.
    by = {c.id: c for c in task.candidates}
    worth = {i: utility(task, by[i], judge(task, by[i])) for i in (*base.best, *other.best) if i in other.allowed}
    return all(i not in worth or worth[other.best[0]] - worth[i] >= CLEARLY for i in base.best)


def cases(domain: str, world: int, seed: str = SEED) -> tuple[Case, ...]:
    """A room and all its twins. Rooms in which one change makes no difference are thrown again, up to 60 times."""
    need(domain in DOMAINS and world >= 0, "TASK_UNKNOWN", "no such room")
    own = f"{seed}:{domain}:{world}"
    scale = tuple(SCALES)[world % len(SCALES)]
    for attempt in range(60):
        d = Dice(f"{own}:{attempt}")
        room = DOMAINS[domain](d)
        kit = f"kit-{sha256_hex(f'{seed}:{domain}:{world // KIT}')[:10]}"
        # Things of one kit are one piece of authorship, whoever uses them.
        room.draft.objects = [replace(o, asset=f"{kit}/{o.id}") if o.id in (room.target, room.near) else o for o in room.draft.objects]
        if found := _try(room, own, SCALES[scale], d):
            return tuple(Case(domain, world, change, scale, s, decision, _by_rules(s.task)) for change, (s, decision) in found.items())
    raise Refusal("GENERATOR_BROKEN", f"no room of {domain} {world} has a twin for every change")


def _by_rules(task: Task) -> tuple[str, ...]:
    return tuple(sorted(c.id for c in task.candidates if judge(task, c).feasible and not open_questions(task, c)))


def _try(room: Room, own: str, stored: int, d: Dice) -> dict[Change, tuple[Sample, Decision]] | None:
    family = f"w{sha256_hex(own)[:12]}"
    base = _task(room, family, d.whole(0, 6))
    tasks: dict[Change, Task] = {change: twin(room, base, change, d) for change in CHANGES}
    if any(scene_violations(t.scene) for t in tasks.values()) or not (first_edit := _best_edit(base, room.target, room.second)):
        return None
    answers = [first_edit]
    # Those that fail most often come first, so that a room without use is given up early.
    for change in ("relationship", "position", "constraint", "material", "viewpoint", "timing"):
        own_edit = _best_edit(tasks[change], room.target, room.second)
        if own_edit is None or own_edit.id == first_edit.id:
            return None
        answers.append(own_edit)
    options = _offered(room, base, answers, d)
    # Ordered by a digest of the room, so that a place in the list says nothing about the edit.
    options = tuple(sorted(options, key=lambda c: sha256_hex(f"{own}:{c.id}")))
    store(room, stored)
    more = tuple(room.draft.objects[len(base.scene.objects) :])
    out: dict[Change, tuple[Sample, Decision]] = {}
    for change, t in tasks.items():
        whole = replace(t, scene=replace(t.scene, objects=(*t.scene.objects, *more)), candidates=options)
        # The kind of change is in the manifest only. The name of a sample must not tell it.
        name = f"{family}.{sha256_hex(f'{own}:{change}')[:8]}"
        sample = Sample(name, family, None, GENERATOR, own.partition(":")[0], whole)
        out[change] = sample, decide(whole)
        first = out["none"][1]
        if change == "none":
            # The formula does not see everything, such as a turn. Two best edits would be a tie by oversight.
            if len(first.best) != 1 or first.margin is None or first.margin < CLEARLY or scene_violations(whole.scene):
                return None
        elif not _flips(first, out[change][1], whole):
            return None
    return out


def changed(a: Task, b: Task) -> list[str]:
    """What differs between two tasks, for a check that a twin changed one thing. The brief may name the changed number."""
    out = [f"object {o.id}" for o, p in zip(a.scene.objects, b.scene.objects, strict=True) if o != p]
    out += [f"rule {n}" for n, (x, y) in enumerate(zip(a.constraints, b.constraints, strict=True)) if x != y]
    out += [f"wish {n}" for n, (x, y) in enumerate(zip(a.objectives, b.objectives, strict=True)) if x != y]
    out += [f"cue {k}" for k in a.timing.cues if a.timing.cues[k] != b.timing.cues[k]]
    return out + (["edits"] if a.candidates != b.candidates else [])


def entry(c: Case, split: str, group: str) -> dict[str, Json]:
    """One line of the manifest. The right answer of a held-out room is only there as a digest."""
    body = c.decision.to_json()
    out: dict[str, Json] = {
        "id": c.sample.id, "family": c.sample.family, "group": group, "domain": c.domain, "world": c.world, "change": c.change, "scale": c.scale,
        "objects": len(c.sample.task.scene.objects), "split": split, "sampleSha256": sample_digest(c.sample), "decisionSha256": digest_of(body),
    }  # fmt: skip
    return out if split == "test" else {**out, "expected": c.decision.expected, "reason": c.decision.reason}
