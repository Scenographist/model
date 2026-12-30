"""From a grounded brief to a question for the layout planner, and a look at what comes back.

The planner (`planner.pipeline.run`) keeps its own checks, permissions and limits. This hands it one edit, worked out from
the words and the scene, and lets the layout solver and the hard checks judge the room that it leaves. Nothing is applied.
"""

from collections.abc import Mapping, Sequence
from dataclasses import dataclass, replace
from typing import Any

from ..canonical import Json
from ..data.candidates import Candidate, make
from ..data.scene import TICKS_PER_SECOND, Constraint, Op, SceneObject, apply_ops, box, read_op
from ..data.schema import Task, Timing
from ..errors import need
from ..planner.adapter import by_wishes
from ..planner.baseline import Response, Revision
from ..planner.layout import Slide
from ..planner.pipeline import FIELDS, Outside, Proposal, Ranking, Request, run
from .check import failures
from .geometry import TOLERANCE, nano
from .intent import Brief, Grounded, revision

#: The solver may shift an object by less than the tolerance of a length, and no further.
PLAY = TOLERANCE / 2


@dataclass(frozen=True, slots=True)
class Handoff:
    request: Request
    #: Everything that has to be true afterwards.
    post: tuple[Mapping[str, Json], ...]
    #: What was asked for and has no field in the planner or in the product. It is checked here and nowhere else.
    unsaid: tuple[str, ...]


def _edit(b: Brief, g: Grounded) -> Candidate:
    """One edit for the whole brief. Of two moves of one object only the last place counts."""
    last: dict[tuple[str, str], Op] = {}
    for i in g.intents:
        if i.op is not None:
            last[i.op.type, i.op.target] = i.op
    by, names = b.scene.by_id(), {c.id: c for c in b.cues}
    for op in last.values():
        need(op.target in by and op.target in b.allowed and op.type in FIELDS, "FOREIGN_ID", "an edit of something that may not change")
        need(not by[op.target].locked, "OBJECT_LOCKED", "an edit of a locked object")
    cues = {i.target.value: i.tick for i in g.intents if i.tick is not None}
    for c in cues:
        need(c in names and c in b.allowed and not names[c].muted, "FOREIGN_ID", "a cue that may not change")
    return make([*last.values()], cues)


def _slide(o: SceneObject, done: SceneObject, reach: float | None) -> Slide:
    """Room for the finished footprint and nothing else, unless a reach was given for a rule."""
    way = ((done.position[0] - o.position[0]) ** 2 + (done.position[2] - o.position[2]) ** 2) ** 0.5
    if reach is not None:
        return Slide(reach)
    low, high = box(done)
    return Slide(way + PLAY, (low[0] - PLAY, low[2] - PLAY, high[0] + PLAY, high[2] + PLAY))


def handoff(b: Brief, g: Grounded, *, project: str, document_sha256: str, epoch: int, reach: float | None = None) -> Handoff:
    """Only for a brief that goes ahead, and only for the scene that it was grounded in.

    `reach` says how far an object may slide to make a clear space. The words don't say it, so without it a clear space
    is only a rule and moves nothing.
    """
    need(g.decision == "PROCEED", "NOT_GROUNDED", "only a brief that goes ahead is handed on")
    need(g.scene == revision(b.scene), "STALE_REVISION", "the brief was grounded in another revision")
    edit = _edit(b, g)
    need(
        not edit.cues or (b.clock is not None and b.clock.ticks_per_second == TICKS_PER_SECOND),
        "CLOCK_UNSUPPORTED",
        f"the planner counts {TICKS_PER_SECOND} ticks a second",
    )
    by, after = b.scene.by_id(), apply_ops(b.scene, edit.ops).by_id()
    rules: list[Constraint] = []
    unsaid: list[str] = []
    free: dict[str, Slide] = {
        o.target: _slide(by[o.target], after[o.target], None) for o in edit.ops if o.type == "move" and _slid(by[o.target], after[o.target])
    }
    post = _still_meant([p for i in g.intents for p in i.post])
    for p in post:
        one: Any = p
        if one["kind"] not in ("gap", "clearance"):
            if one["kind"] in ("faces", "aimed-at", "centre-distance"):
                unsaid.append(f"{one['kind']}: no rule of the planner says it")
            continue
        pair = (one["objects"][0], one["objects"][1])
        straight = all(after[i].rotation[1] % 180 == 0 for i in pair)
        need(straight or one["kind"] == "gap", "RULE_UNSUPPORTED", "the product measures a clearance without the turn of an object")
        if one["kind"] == "gap":
            unsaid.append("gap: the product has a least clearance and no exact one")
        least = one["metres"] - TOLERANCE if one["kind"] == "gap" else one["atLeast"]
        if straight and least > 0:
            rules.append(Constraint("min-clearance", pair, nano(least)))
        if one["kind"] == "clearance" and reach is not None:
            movable = next((i for i in pair if i in b.allowed and not by[i].locked and i not in free), None)
            if movable is not None:
                free[movable] = _slide(by[movable], after[movable], reach)
    if edit.cues:
        unsaid.append("cue: the product's edit has no operation for a time, so it stands beside it")
    may: dict[str, set[str]] = {}
    for o in edit.ops:
        may.setdefault(o.target, set()).add(FIELDS[o.type])
    for i in free:
        may.setdefault(i, set()).add("position")
    clock = b.clock
    timing = Timing(
        clock.duration if clock else 1,
        {c.id: c.tick for c in b.cues} if clock else {},
        frozenset(c.id for c in b.cues if c.muted) if clock else frozenset(),
    )
    task = Task(b.scene, b.text, tuple(rules), (), timing, (edit,) if edit.ops or edit.cues else ())
    request = Request(
        project, task, document_sha256, epoch, {k: frozenset(v) for k, v in may.items()}, free, {i: (t, t) for i, t in edit.cues.items()}
    )
    return Handoff(request, post, tuple(dict.fromkeys(unsaid)))


def _slid(o: SceneObject, done: SceneObject) -> bool:
    return (o.position[0], o.position[2]) != (done.position[0], done.position[2])


def _still_meant(post: Sequence[Mapping[str, Json]]) -> tuple[Mapping[str, Json], ...]:
    """A later step may move the same object again. Then only its last place is meant; every other condition stays."""
    last = {str(p["object"]): n for n, p in enumerate(post) if p["kind"] == "position"}
    return tuple(p for n, p in enumerate(post) if p["kind"] != "position" or last[str(p["object"])] == n)


def _only(post: Sequence[Mapping[str, Json]], own: frozenset[str]) -> Ranking:
    """Ranks only edits after which everything holds that was asked for. Where an exact place was asked for, that is the one
    edit in `own`, and the solver's places beside it are not taken for it."""

    def does(task: Task, c: Candidate) -> bool:
        return not failures(apply_ops(task.scene, c.ops), {**task.timing.cues, **c.cues}, post)

    def rank(task: Task, now: Revision) -> Response:
        fit = [c for c in task.candidates if does(task, c) and (not own or c.id in own)]
        return by_wishes(replace(task, candidates=tuple(fit)), now)

    return Ranking(rank)


def replay(b: Brief, h: Handoff, outside: Outside) -> tuple[Proposal, list[dict[str, Json]]]:
    """Runs the planner, and measures its proposal once more on the frozen scene. A proposal with failures is not to be shown."""
    p = run(h.request, replace(outside, ranking=_only(h.post, frozenset(c.id for c in h.request.task.candidates))))
    return p, [] if p.status != "proposed" else measured(b, h, p)


def measured(b: Brief, h: Handoff, p: Proposal) -> list[dict[str, Json]]:
    """Reads the operations out of the proposal as somebody else would, applies them to a copy, and measures."""
    edit: Any = p.body["edit"]
    cues: Any = p.body["cues"]
    ops = [] if edit is None else [read_op(a["op"]) for a in edit["body"]["actions"]]
    after = apply_ops(b.scene, ops)
    return failures(after, {**{c.id: c.tick for c in b.cues}, **{c["cueId"]: c["toTick"] for c in cues}}, h.post)
