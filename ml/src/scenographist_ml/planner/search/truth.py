"""What is possible at all, by trying everything. It shares the hard checks with the search, and none of the search.

For small problems only: every allowed edit, in every order that the needs permit.
"""

import json
from collections.abc import Mapping, Sequence
from dataclasses import dataclass, replace
from typing import Any

from ...canonical import digest_of
from ...data.candidates import Candidate, make
from ...data.features import wish_misses
from ...data.scene import Scene
from ...data.schema import judge
from ..score import wishes
from ..tools import FrozenScene, call_tool
from .problem import Problem

MAX_STATES = 60_000


@dataclass(frozen=True, slots=True)
class Room:
    scene: Scene
    cues: Mapping[str, int]


def options(p: Problem, step: str, room: Room) -> list[Candidate]:
    s = next(x for x in p.steps if x.id == step)
    if s.generator is None:
        return [c for c in p.task.candidates if c.id in s.allowed]
    shown: Any = room.scene.to_json()
    frozen = FrozenScene(shown["bounds"], tuple(shown["objects"]))
    return list(p.generators[s.generator](lambda tool, given: json.loads(call_tool(frozen, tool, given))))


def after(p: Problem, room: Room, done: frozenset[str], step: str, c: Candidate) -> Room | None:
    held = (*p.task.constraints, *(r for s in p.steps if s.id in done or s.id == step for r in s.rules))
    v = judge(replace(p.task, scene=room.scene, constraints=held, timing=replace(p.task.timing, cues=room.cues)), c)
    return Room(v.after, v.cues) if v.feasible and v.after else None


@dataclass(frozen=True, slots=True)
class Truth:
    #: Different finished scenes that break no rule at any step.
    finished: int
    #: Least sum of missed wishes among them.
    best: float | None
    #: Whether the first edit with the best score leads to none of them.
    trap: bool
    #: Whether no finished scene is best at every wish.
    conflict: bool
    states: int

    @property
    def kind(self) -> str:
        return "impossible" if not self.finished else "trap" if self.trap else "conflict" if self.conflict else "plain"


def explore(p: Problem) -> Truth:
    needs = {s.id: {*s.needs} for s in p.steps}
    known: dict[str, bool] = {}
    misses: dict[str, list[float]] = {}

    def moves(room: Room, done: frozenset[str]) -> list[tuple[Candidate, Room, frozenset[str]]]:
        free = [s for s in sorted(needs) if s not in done and needs[s] <= done]
        found = [(c, after(p, room, done, s, c), done | {s}) for s in free for c in options(p, s, room)]
        return [(c, r, d) for c, r, d in found if r]

    def leads(room: Room, done: frozenset[str]) -> bool:
        key = digest_of([sorted(done), room.scene.digest(), dict(room.cues)])
        if key not in known:
            assert len(known) < MAX_STATES  # noqa: S101 - a fixture that is too large
            if len(done) == len(needs):
                left = replace(p.task, scene=room.scene, timing=replace(p.task.timing, cues=room.cues))
                misses[key], known[key] = [round(m, 6) for m in wish_misses(left, None)], True
            else:
                # A list, so that every way is followed.
                known[key] = any([leads(r, d) for _, r, d in moves(room, done)])  # noqa: C419
        return known[key]

    root = root_of(p)
    leads(root, frozenset())
    first = moves(root, frozenset())
    scores = wishes(p.task, [c for c, _, _ in first])
    order = sorted(zip(scores, first, strict=True), key=lambda x: (-x[0], x[1][0].id))
    rows = list(misses.values())
    ideal = [min(column) for column in zip(*rows, strict=True)]
    trap = bool(rows) and not leads(order[0][1][1], order[0][1][2])
    return Truth(len(rows), min(map(sum, rows), default=None), trap, bool(rows) and ideal not in rows, len(known))


def wrong_with(p: Problem, chosen: Sequence[tuple[str, Mapping[str, Any]]]) -> str | None:
    """Why a finished plan, read back from its JSON, is not allowed. None if it is."""
    room, done = root_of(p), frozenset[str]()
    for step, edit in chosen:
        s = next((x for x in p.steps if x.id == step), None)
        if s is None or step in done or not {*s.needs} <= done:
            return f"{step} is not a step that may come now"
        c = next((c for c in options(p, step, room) if c.id == edit["id"] and c.to_json() == edit), None)
        if c is None:
            return f"{step} uses an edit that is not on its list"
        now = after(p, room, done, step, c)
        if now is None:
            return f"{step} breaks a hard rule"
        room, done = now, done | {step}
    return None if len(done) == len(p.steps) else "not every step is done"


def root_of(p: Problem) -> Room:
    return Room(p.task.scene, p.task.timing.cues)


def missed(p: Problem, edits: Sequence[Candidate]) -> float:
    """Sum of the missed wishes, in metres and seconds."""
    return sum(wish_misses(p.task, make([o for c in edits for o in c.ops], {k: t for c in edits for k, t in c.cues.items()})))
