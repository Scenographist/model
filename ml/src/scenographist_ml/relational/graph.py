"""A task and one edit as things, cues and what is between them. Only what matters to the edit, and at most so much.

It is read from the frozen scene and holds no second copy of its meaning: every distance comes from `data/scene.py`.
A number that nobody has given is a zero with a flag beside it that says so.
"""

import math
from collections.abc import Collection, Mapping, Sequence
from dataclasses import dataclass, replace
from typing import Final

import torch
from torch import Tensor

from ..curriculum.witness import CLEAR
from ..data.candidates import Candidate
from ..data.features import SCENE_FEATURES, scene_features
from ..data.scene import KINDS, TICKS_PER_SECOND, Constraint, Scene, SceneObject, box, eye, footprint_gap, in_the_way
from ..data.schema import MAX_CANDIDATES, Task, Verdict
from ..errors import need
from ..planner.baseline import gate

VERSION: Final = "relations/1"
#: Things and cues in one graph, solid neighbours of each thing that an edit touches, and how far away a neighbour may be.
MAX_NODES, NEIGHBOURS, NEAR = 32, 4, 3.0
RELATIONS: Final = ("parent", "near", "clearance", "sight", "hides", "hidden", "zone", "route", "gap", "wish")
_KINDS: Final = (*KINDS, "cue")
_GROUPS: Final = ("set", "props", "people", "lights", "cameras", "world")
NODE_FEATURES: Final = (
    *(f"kind:{k}" for k in _KINDS), *(f"group:{g}" for g in _GROUPS),
    "short", "long", "height", "level", "solid", "locked", "touched", "moved", "clear", "materialKnown", "beam", "beamKnown", "seconds", "muted",
)  # fmt: skip
#: `forward` is 1 from the first named to the second. `after` and `before` are what is measured, `wanted` is what is asked.
EDGE_FEATURES: Final = (*RELATIONS, "forward", "after", "before", "wanted", "known", "spare", "broken")
#: Numbers beyond this are cut, as in the other rankers.
LIMIT: Final = 50.0


@dataclass(frozen=True, slots=True)
class Edge:
    relation: str
    a: str
    b: str
    after: float
    before: float
    #: Asked for, or None where nobody said how much.
    wanted: float | None = None
    asks: bool = False
    #: By how much more than asked. Negative when it is less.
    spare: float = 0.0
    broken: bool = False


@dataclass(frozen=True, slots=True)
class Graph:
    nodes: tuple[str, ...]
    numbers: tuple[tuple[float, ...], ...]
    edges: tuple[Edge, ...]
    #: Things that were left out because the graph was full.
    left_out: int


def _apart(a: SceneObject, b: SceneObject) -> float:
    return math.hypot(a.position[0] - b.position[0], a.position[2] - b.position[2])


def _rule(c: Constraint, after: Scene, was: Scene) -> list[Edge]:
    """One hard rule as edges, with what is measured before and after."""
    new, old = after.by_id(), was.by_id()
    if c.kind == "camera-inside" or any(i not in new for i in c.objects):
        return []
    if c.kind == "route-order":

        def along(by: Mapping[str, SceneObject], a: str, b: str) -> float:
            return by[b].position[0] - by[a].position[0]

        steps = [(a, b, along(new, a, b), along(old, a, b)) for a, b in zip(c.objects, c.objects[1:], strict=False)]
        return [Edge("route", a, b, x, y, 0.0, True, x, not x > 0) for a, b, x, y in steps]
    a, b = c.objects
    if c.kind == "min-clearance":
        gap = footprint_gap(new[a], new[b])
        spare = 0.0 if c.metres is None else gap - c.metres
        return [Edge("clearance", a, b, gap, footprint_gap(old[a], old[b]), c.metres, True, spare, spare < -1e-9)]
    if c.kind in ("inside-zone", "outside-zone"):
        sign = 1.0 if c.kind == "inside-zone" else -1.0
        now, then = (_depth(s[a], s[b]) for s in (new, old))
        return [Edge("zone", a, b, now, then, sign, True, sign * now)]
    blockers = in_the_way(after, new[a], new[b])
    wrong = bool(blockers) is (c.kind == "sightline")
    out = [Edge("sight" if c.kind == "sightline" else "hidden", a, b, _apart(new[a], new[b]), _apart(old[a], old[b]), None, False, 0.0, wrong)]
    # What stands closest to the line, whether it hides anything or not.
    # Two that are equally close are told apart by what they were before and by how they look, and never by their name.
    ends, others = (new[a], new[b]), [o for o in after.objects if o.id not in (a, b) and KINDS[o.kind][0]]
    near = sorted(((off, _off(old[i], old[a], old[b]), i) for off, i in _closest(others, ends)), key=lambda t: (t[0], t[1], _looks(new[t[2]])))[:2]
    for off, before_, i in near:
        out += [Edge("hides", i, end, off, before_, 0.0, True, off, i in blockers) for end in (a, b)]
    return out


def _depth(zone: SceneObject, o: SceneObject) -> float:
    """How deep a thing is inside of a zone, in metres. Negative by how far it sticks out."""
    (zl, zh), (ol, oh) = box(zone), box(o)
    return min(min(ol[k] - zl[k], zh[k] - oh[k]) for k in range(3))


def _closest(things: Sequence[SceneObject], ends: tuple[SceneObject, SceneObject]) -> list[tuple[float, str]]:
    """The two nearest to a line and all that are just as near, without walking along the line for each thing."""
    span = [(min(v), max(v)) for v in zip(eye(ends[0]), eye(ends[1]), strict=True)]
    bounds = []
    for o in things:
        low, high = box(o)
        bounds.append((math.sqrt(sum(max(low[k] - span[k][1], span[k][0] - high[k], 0.0) ** 2 for k in range(3))), o))
    found: list[tuple[float, str]] = []
    second = math.inf
    for bound, o in sorted(bounds, key=lambda t: t[0]):
        if bound > second + 1e-9:
            break
        found.append((_off(o, *ends), o.id))
        second = sorted(f for f, _ in found)[1] if len(found) > 1 else math.inf
    return [f for f in found if f[0] <= second]


def _off(o: SceneObject, a: SceneObject, b: SceneObject) -> float:
    """From a box to the line between two eyes, at 17 points of it."""
    (start, end), (low, high) = (eye(a), eye(b)), box(o)
    least = math.inf
    for i in range(17):
        at = [s + (e - s) * i / 16 for s, e in zip(start, end, strict=True)]
        least = min(least, sum(max(lo - v, 0.0, v - hi) ** 2 for lo, v, hi in zip(low, at, high, strict=True)))
    return math.sqrt(least)


def graph(task: Task, candidate: Candidate, verdict: Verdict, without: Collection[str] = ()) -> Graph:
    """For an edit that can be made. `without` leaves kinds of relations out, to see what each is worth."""
    after = verdict.after
    assert after is not None  # noqa: S101 - whoever asks has checked it
    need(set(without) <= set(RELATIONS), "CONFIG_REFUSED", "no such relation")
    was, new, old = task.scene, after.by_id(), task.scene.by_id()
    edges: list[Edge] = []
    for c in task.constraints:
        if c.kind == "cue-gap":
            a, b = c.objects
            now, then = ((x[b] - x[a]) / TICKS_PER_SECOND for x in (verdict.cues, task.timing.cues))
            wanted = None if c.ticks is None else c.ticks / TICKS_PER_SECOND
            edges.append(Edge("gap", f"cue:{a}", f"cue:{b}", now, then, wanted, True, 0.0 if wanted is None else now - wanted))
        else:
            edges += _rule(c, after, was)
    for o in task.objectives:
        if o.kind == "distance":
            a, b = o.refs
            now, then = _apart(new[a], new[b]), _apart(old[a], old[b])
        elif o.kind == "height":
            a = b = o.refs[0]
            now, then = new[a].position[1], old[a].position[1]
        else:
            a = b = f"cue:{o.refs[0]}"
            now, then = (x[o.refs[0]] / TICKS_PER_SECOND for x in (verdict.cues, task.timing.cues))
        value = o.value / TICKS_PER_SECOND if o.kind == "cue" else o.value
        edges.append(Edge("wish", a, b, now, then, value, True, -abs(now - value)))
    touched = {o.target for o in candidate.ops if o.target in new}
    for i in sorted(touched):
        me = new[i]
        # No gap is smaller than what is left between two circles around both.
        reach = NEAR + math.hypot(*me.size) / 2
        around = [o for o in after.objects if o.id != i and KINDS[o.kind][0] and _apart(me, o) <= reach + math.hypot(*o.size) / 2]
        others = [(footprint_gap(me, o), footprint_gap(old[i], old[o.id]), o.id) for o in around]
        close = sorted((t for t in others if t[0] <= NEAR), key=lambda t: (t[0], t[1], _looks(new[t[2]])))
        edges += [Edge("near", i, j, gap, then) for gap, then, j in close[:NEIGHBOURS]]
    # Left out before anything is collected, so that a thing which only that relation brought in goes with it.
    edges = [e for e in edges if e.relation not in without]
    names = {i for e in edges for i in (e.a, e.b)} | touched | {f"cue:{i}" for i in candidate.cues}
    for i in sorted(names):
        parent = new[i].parent if i in new and "parent" not in without else None
        if parent and parent in new:
            edges.append(Edge("parent", parent, i, _apart(new[parent], new[i]), _apart(old[parent], old[i])))
            names.add(parent)
    # Those that a rule, a wish or the edit names come first.
    weight: dict[str, int] = {i: 3 if i in touched else 0 for i in names}
    for e in edges:
        for i in (e.a, e.b):
            weight[i] = max(weight[i], 1 if e.relation in ("near", "parent") else 2)
    looks = {i: _node(i, task, verdict, (new, old), touched) for i in names}
    # Where things have to be left out, two that look alike are told apart by what is measured between them and others.
    # The name comes last, only so that every process has the same order.
    beside: dict[str, list[tuple[float, ...]]] = {i: [] for i in names}
    if len(names) > MAX_NODES:
        for e in edges:
            beside[e.a].append(edge_numbers(e, True))
            beside[e.b].append(edge_numbers(e, False))
    kept = sorted(names, key=lambda i: (-weight[i], looks[i], sorted(beside[i]), i))[:MAX_NODES]
    inside = set(kept)
    return Graph(tuple(kept), tuple(looks[i] for i in kept), tuple(e for e in edges if {e.a, e.b} <= inside), len(names) - len(kept))


def _looks(o: SceneObject) -> tuple[object, ...]:
    return (o.kind, o.group, o.size, o.position[1])


type _By = Mapping[str, SceneObject]


def _node(i: str, task: Task, verdict: Verdict, scenes: tuple[_By, _By], touched: Collection[str]) -> tuple[float, ...]:
    """Numbers of one thing or cue. Where it stands in the room is not among them: that is in its relations."""
    new, old = scenes
    kinds, groups = [0.0] * len(_KINDS), [0.0] * len(_GROUPS)
    if i not in new:
        cue = i.removeprefix("cue:")
        kinds[-1] = 1.0
        now, then = verdict.cues[cue], task.timing.cues[cue]
        moved, at = abs(now - then) / TICKS_PER_SECOND, now / TICKS_PER_SECOND
        rest = (0.0, 0.0, 0.0, 0.0, 0.0, 0.0, float(now != then), moved, 0.0, 0.0, 0.0, 0.0, at, float(cue in task.timing.muted))
        return (*kinds, *groups, *(max(-LIMIT, min(LIMIT, v)) for v in rest))
    o = new[i]
    kinds[_KINDS.index(o.kind)] = groups[_GROUPS.index(o.group)] = 1.0
    short, long = sorted(o.size[:2])
    beam = o.params.get("beamAngle")
    lit = isinstance(beam, int | float) and not isinstance(beam, bool)
    rest = (
        short, long, o.size[2], o.position[1], float(KINDS[o.kind][0]), float(o.locked), float(i in touched), math.dist(o.position, old[i].position),
        float(o.material in CLEAR), float(o.material is not None), float(beam) / 90 if lit else 0.0, float(lit), 0.0, 0.0,  # type: ignore[arg-type]
    )  # fmt: skip
    return (*kinds, *groups, *(max(-LIMIT, min(LIMIT, v)) for v in rest))


def edge_numbers(e: Edge, forward: bool) -> tuple[float, ...]:
    kinds = [0.0] * len(RELATIONS)
    kinds[RELATIONS.index(e.relation)] = 1.0
    # A length that turns its sign with the direction exists only along a route and between two cues, and has it already.
    rest = (float(forward), e.after, e.before, e.wanted or 0.0, float(not e.asks or e.wanted is not None), e.spare, float(e.broken))
    return (*kinds, *(max(-LIMIT, min(LIMIT, v)) for v in rest))


@dataclass(frozen=True, slots=True)
class GraphBatch:
    """All graphs of some lists one after the other. No padding: a longer graph costs what it holds and no more."""

    scene: Tensor  # [lists, scene features]
    nodes: Tensor  # [nodes, node features]
    home: Tensor  # [nodes]: which place of the flat [lists x places] a node belongs to
    source: Tensor  # [edges]
    target: Tensor  # [edges]
    edges: Tensor  # [edges, edge features]
    mask: Tensor  # [lists, places]: passed every hard check and has a graph

    def bytes(self) -> int:
        return sum(t.numel() * t.element_size() for t in (self.scene, self.nodes, self.home, self.source, self.target, self.edges, self.mask))


def graphs(tasks: Sequence[Task], without: Collection[str] = ()) -> GraphBatch:
    """A candidate that a hard rule forbids gets no graph. So nothing about it can reach a score."""
    need(0 < len(tasks) <= 256 and all(len(t.candidates) <= MAX_CANDIDATES for t in tasks), "BATCH_REFUSED", "too many tasks or candidates")
    places = max(1, *(len(t.candidates) for t in tasks))
    mask = torch.zeros((len(tasks), places), dtype=torch.bool)
    nodes: list[tuple[float, ...]] = []
    home: list[int] = []
    ends: list[tuple[int, int]] = []
    about: list[tuple[float, ...]] = []
    for i, task in enumerate(tasks):
        checked = gate(task)
        allowed = {c.id for c in checked.passed}
        for j, c in enumerate(task.candidates):
            if c.id not in allowed:
                continue
            g = graph(task, c, checked.verdicts[c.id], without)
            at = {name: len(nodes) + n for n, name in enumerate(g.nodes)}
            nodes += g.numbers
            home += [i * places + j] * len(g.nodes)
            for e in g.edges:
                ends += [(at[e.a], at[e.b]), (at[e.b], at[e.a])]
                about += [edge_numbers(e, True), edge_numbers(e, False)]
            mask[i, j] = True
    scene = torch.tensor([scene_features(t) for t in tasks], dtype=torch.float32)
    pairs = torch.tensor(ends, dtype=torch.int64).reshape(-1, 2)
    return GraphBatch(
        scene.reshape(-1, len(SCENE_FEATURES)), torch.tensor(nodes, dtype=torch.float32).reshape(-1, len(NODE_FEATURES)),
        torch.tensor(home, dtype=torch.int64), pairs[:, 0], pairs[:, 1],
        torch.tensor(about, dtype=torch.float32).reshape(-1, len(EDGE_FEATURES)), mask,
    )  # fmt: skip


def cast(b: GraphBatch, dtype: torch.dtype) -> GraphBatch:
    return replace(b, scene=b.scene.to(dtype), nodes=b.nodes.to(dtype), edges=b.edges.to(dtype))
