"""The prototype against what must not matter, what must matter, slopes measured by hand, and limits fixed before."""

import json
import math
import os
import subprocess
import sys
from collections.abc import Callable
from dataclasses import replace
from pathlib import Path
from random import Random
from typing import Any

import numpy as np
import pytest
import torch
from torch import Tensor

from scenographist_ml.curriculum.twins import cases
from scenographist_ml.data.candidates import Candidate
from scenographist_ml.data.scene import KINDS, Constraint, Scene, SceneObject, footprint_gap
from scenographist_ml.data.schema import Task, Verdict, judge
from scenographist_ml.errors import Refusal
from scenographist_ml.planner.baseline import gate
from scenographist_ml.ranker.checkpoint import load_optimizer, optimizer_tensors
from scenographist_ml.ranker.config import Recipe, read_recipe
from scenographist_ml.ranker.loop import Progress, fit, make_optimizer
from scenographist_ml.ranker.model import build as other
from scenographist_ml.ranker.model import parameters
from scenographist_ml.relational.graph import (
    EDGE_FEATURES,
    LIMIT,
    MAX_NODES,
    NEAR,
    NEIGHBOURS,
    NODE_FEATURES,
    RELATIONS,
    Edge,
    Graph,
    GraphBatch,
    _closest,
    _off,
    cast,
    edge_numbers,
    graph,
    graphs,
)  # fmt: skip
from scenographist_ml.relational.model import NAME, build, spread_mean
from scenographist_ml.relational.study import blind, refined, saved_bytes, verdict

ROOT = Path(__file__).resolve().parents[3]
LIMITS: Any = json.loads((ROOT / "contracts/ml/relational/gate.v1.json").read_text())
ROOMS: list[Task] = []


type Array = np.ndarray[Any, np.dtype[np.float64]]


def rooms() -> list[Task]:
    if not ROOMS:
        ROOMS.extend(c.sample.task for d, w in (("games", 0), ("architecture", 2)) for c in cases(d, w))
    return ROOMS


def each() -> list[tuple[Task, Candidate, Verdict]]:
    return [(t, c, judge(t, c)) for t in rooms() for c in gate(t).passed]


def numbers(g: Graph) -> tuple[list[Any], list[Any]]:
    """Without names and order, because neither may matter."""
    looks = dict(zip(g.nodes, g.numbers, strict=True))
    keep = [(e.relation, looks[e.a], looks[e.b], e.after, e.before, e.wanted, e.spare, e.broken) for e in g.edges]
    return sorted(g.numbers), sorted(keep, key=repr)


def close(a: object, b: object) -> bool:
    if isinstance(a, list | tuple) and isinstance(b, list | tuple):
        return len(a) == len(b) and all(close(x, y) for x, y in zip(a, b, strict=True))
    return math.isclose(a, b, abs_tol=1e-9) if isinstance(a, float) and isinstance(b, float) else a == b


# What must not matter


def test_the_order_of_things_rules_and_edits_does_not_matter() -> None:
    task, r = rooms()[0], Random(3)  # noqa: S311 - not a secret
    model = build(1).eval()

    def shuffled[T](xs: tuple[T, ...]) -> tuple[T, ...]:
        return tuple(r.sample(xs, len(xs)))

    turned = replace(
        task,
        scene=replace(task.scene, objects=shuffled(task.scene.objects)),
        constraints=shuffled(task.constraints),
        candidates=shuffled(task.candidates),
    )
    with torch.inference_mode():
        a, b = model(graphs([task]))[0], model(graphs([turned]))[0]
    at = {c.id: float(x) for c, x in zip(task.candidates, a, strict=True)}
    for c, x in zip(turned.candidates, b, strict=True):
        assert float(x) == pytest.approx(at[c.id], abs=1e-6)


def flipped(scene: Scene) -> Scene:
    """The other way round from front to back. No rule tells the two apart."""

    def turn(o: SceneObject) -> SceneObject:
        (x, y, z), (a, b, c) = o.position, o.rotation
        return replace(o, position=(x, y, -z), rotation=(-a, -b, c))

    return replace(scene, objects=tuple(turn(o) for o in scene.objects))


def shifted(scene: Scene) -> Scene:
    return replace(scene, objects=tuple(replace(o, position=(o.position[0] + 2, o.position[1], o.position[2] - 1)) for o in scene.objects))


@pytest.mark.parametrize("change", [flipped, shifted])
def test_where_a_room_is_and_which_way_it_faces_does_not_matter(change: Callable[[Scene], Scene]) -> None:
    for task, c, v in each():
        assert v.after is not None
        other_way = graph(replace(task, scene=change(task.scene)), c, replace(v, after=change(v.after)))
        assert close(numbers(graph(task, c, v)), numbers(other_way))


def test_everything_twice_as_large_measures_twice_as_much() -> None:
    """So no length was mixed with a time, a share or another unit. Eyes are left out: they are always 10 cm below the top."""

    def double(scene: Scene) -> Scene:
        twice = tuple(
            replace(o, position=(o.position[0] * 2, o.position[1] * 2, o.position[2] * 2), size=(o.size[0] * 2, o.size[1] * 2, o.size[2] * 2))
            for o in scene.objects
        )
        return replace(scene, objects=twice)

    seen = set()
    for task, c, v in each():
        assert v.after is not None
        rules = tuple(replace(k, metres=k.metres * 2) if k.metres is not None else k for k in task.constraints)
        wishes = tuple(o if o.kind == "cue" else replace(o, value=o.value * 2) for o in task.objectives)
        large = replace(task, scene=double(task.scene), constraints=rules, objectives=wishes)
        without = ("near", "parent", "sight", "hides", "hidden")
        a, b = graph(task, c, v, without), graph(large, c, replace(v, after=double(v.after)), without)
        for x, y in zip(a.edges, b.edges, strict=True):
            time = x.a.startswith("cue:")
            by = 1 if time else 2
            seen.add(time)
            assert (x.relation, x.a, x.b, x.broken) == (y.relation, y.a, y.b, y.broken)
            wanted = by if x.relation != "zone" else 1  # inside or outside, which is no length
            assert close((x.after * by, x.before * by, (x.wanted or 0.0) * wanted, x.spare * by), (y.after, y.before, y.wanted or 0.0, y.spare))
    assert seen == {True, False}


def test_the_direction_of_a_route_does_matter() -> None:
    task, c, v = next(t for t in each() if any(k.kind == "route-order" for k in t[0].constraints))
    assert v.after is not None

    def mirrored(scene: Scene) -> Scene:
        return replace(scene, objects=tuple(replace(o, position=(-o.position[0], *o.position[1:])) for o in scene.objects))

    there = [e for e in graph(task, c, v).edges if e.relation == "route"]
    back = [e for e in graph(replace(task, scene=mirrored(task.scene)), c, replace(v, after=mirrored(v.after))).edges if e.relation == "route"]
    assert there and all(a.after == -b.after and a.broken is not b.broken for a, b in zip(there, back, strict=True))


def test_things_far_from_the_edit_do_not_matter() -> None:
    """Rooms with 64 stored things have graphs as small as rooms without them."""
    sizes = [len(graph(*x).nodes) for x in each()]
    assert max(len(t.scene.objects) for t in rooms()) > 64 and max(sizes) < 20


def test_a_forbidden_edit_changes_no_score_and_gets_none() -> None:
    model = build(1).eval()
    for task in rooms():
        passed = {c.id for c in gate(task).passed}
        if not passed or len(passed) == len(task.candidates):
            continue
        less = replace(task, candidates=tuple(c for c in task.candidates if c.id in passed))
        with torch.inference_mode():
            whole, alone = model(graphs([task]))[0], model(graphs([less]))[0]
        assert torch.equal(torch.isfinite(whole), torch.tensor([c.id in passed for c in task.candidates]))
        assert torch.allclose(whole[torch.isfinite(whole)], alone, atol=1e-6)


def test_a_list_does_not_hear_of_the_others() -> None:
    model = build(1).eval()
    with torch.inference_mode():
        together = model(graphs(rooms()))
        for i, t in enumerate(rooms()):
            alone = model(graphs([t]))[0]
            assert torch.allclose(together[i][: len(alone)], alone, atol=1e-6)
            assert bool((together[i][len(alone) :] == -torch.inf).all())


# What must matter


def test_a_requirement_that_nobody_gave_is_marked_and_not_guessed() -> None:
    task, c, v = next(t for t in each() if any(k.kind == "min-clearance" and k.metres is not None for k in t[0].constraints))
    unknown = replace(task, constraints=tuple(replace(k, metres=None) if k.kind == "min-clearance" else k for k in task.constraints))
    known, missing = ([e for e in graph(t, c, v).edges if e.relation == "clearance"] for t in (task, unknown))
    assert known and missing
    assert all(e.asks and e.wanted is not None for e in known) and all(e.asks and e.wanted is None and e.spare == 0 and not e.broken for e in missing)
    at = EDGE_FEATURES.index("known")
    assert edge_numbers(known[0], True)[at] == 1 and edge_numbers(missing[0], True)[at] == 0


def test_glass_and_a_wall_are_two_things() -> None:
    task, c, v = each()[0]
    assert v.after is not None
    solid = next(o.id for o in v.after.objects if o.id in graph(task, c, v).nodes)
    at = NODE_FEATURES.index("clear")
    seen = set()
    for material in (None, "oak", "clear glass"):
        after = replace(v.after, objects=tuple(replace(o, material=material) if o.id == solid else o for o in v.after.objects))
        g = graph(task, c, replace(v, after=after))
        row = g.numbers[g.nodes.index(solid)]
        seen.add((row[at], row[NODE_FEATURES.index("materialKnown")]))
    assert seen == {(0.0, 0.0), (0.0, 1.0), (1.0, 1.0)}


def test_every_kind_of_relation_occurs_and_can_be_left_out() -> None:
    found = {e.relation for x in each() for e in graph(*x).edges}
    assert found >= {"near", "clearance", "sight", "hides", "route", "gap", "wish"}
    task, c, v = each()[0]
    for r in RELATIONS:
        assert r not in {e.relation for e in graph(task, c, v, (r,)).edges}
    assert not graph(task, c, v, RELATIONS).edges
    with pytest.raises(Refusal, match="CONFIG_REFUSED"):
        graph(task, c, v, ("colour",))


def test_a_thing_that_only_a_relation_brings_in_goes_with_it() -> None:
    for task, c, v in each()[:20]:
        assert v.after is not None
        moved = {o.target for o in c.ops} | {f"cue:{i}" for i in c.cues}
        assert set(graph(task, c, v, RELATIONS).nodes) == moved & {*v.after.by_id(), *graph(task, c, v).nodes}
        for r in RELATIONS:
            g = graph(task, c, v, (r,))
            assert set(g.nodes) == moved | {i for e in g.edges for i in (e.a, e.b)}


CROWD = """
import hashlib
from dataclasses import replace
from scenographist_ml.curriculum.twins import cases
from scenographist_ml.data.scene import Constraint
from scenographist_ml.data.schema import judge
from scenographist_ml.planner.baseline import gate
from scenographist_ml.relational.graph import graph
task = cases("games", 0)[0].sample.task
base = task.scene.objects[0]
# Equal boxes, each at another distance, and more of them than a graph holds.
more = tuple(replace(base, id=f"x{n}", parent=None, position=(base.position[0] + n, *base.position[1:])) for n in range(50))
rules = tuple(Constraint("min-clearance", (base.id, o.id), 1.0) for o in more)
crowd = replace(task, scene=replace(task.scene, objects=(*task.scene.objects, *more)), constraints=rules)
said = hashlib.sha256()
for t in (task, crowd):
    for c in t.candidates:
        verdict = judge(t, c)
        if verdict.after:
            said.update(repr(graph(t, c, verdict)).encode())
print(said.hexdigest())
"""


def test_every_process_builds_the_same_graph() -> None:
    """The order of a set changes from process to process, and nothing may follow it."""
    runs = [
        subprocess.Popen([sys.executable, "-c", CROWD], env={**os.environ, "PYTHONHASHSEED": str(seed)}, stdout=subprocess.PIPE, text=True)
        for seed in (1, 2, 3)
    ]
    said = {run.communicate(timeout=120)[0] for run in runs}
    assert len(said) == 1 and len(next(iter(said)).strip()) == 64


def test_neighbours_are_the_nearest_ones_and_no_more_than_allowed() -> None:
    for task, c, v in each()[:20]:
        assert v.after is not None
        by, touched = v.after.by_id(), {o.target for o in c.ops}
        g = graph(task, c, v)
        for i in touched & set(by):
            got = sorted(e.after for e in g.edges if e.relation == "near" and e.a == i)
            gaps = sorted(footprint_gap(by[i], o) for o in v.after.objects if o.id != i and KINDS[o.kind][0])
            assert got == [x for x in gaps if x <= NEAR][:NEIGHBOURS]


def test_the_two_closest_to_a_line_are_found_without_asking_all() -> None:
    for _, _, v in each()[:20]:
        assert v.after is not None
        solid = [o for o in v.after.objects if KINDS[o.kind][0]]
        ends = (solid[0], solid[-1])
        rest = solid[1:-1]
        slow = sorted(_off(o, *ends) for o in rest)
        assert sorted(d for d, _ in _closest(rest, ends))[:2] == slow[:2]


def test_a_graph_never_outgrows_its_limit_and_says_what_it_left_out() -> None:
    task, c, v = each()[0]
    assert v.after is not None
    solid = [o.id for o in v.after.objects][:2]
    base = v.after.by_id()[solid[0]]
    more = tuple(replace(base, id=f"x{n}", parent=None) for n in range(60))
    rules = tuple(Constraint("min-clearance", (solid[0], f"x{n}"), 1.0) for n in range(60))
    grown = replace(task, scene=replace(task.scene, objects=(*task.scene.objects, *more)), constraints=rules)
    g = graph(grown, c, replace(v, after=replace(v.after, objects=(*v.after.objects, *more))))
    assert len(g.nodes) == MAX_NODES and g.left_out > 0
    assert {o.target for o in c.ops if o.target in base.id or o.target in v.after.by_id()} <= set(g.nodes)
    assert all({e.a, e.b} <= set(g.nodes) for e in g.edges)
    assert all(abs(x) <= LIMIT for row in g.numbers for x in row)


# The network


def made_up(seed: int = 1, dtype: torch.dtype = torch.float64) -> GraphBatch:
    """Two lists of three places, one place of them forbidden and one with a thing that has no relation. Only numbers."""
    r = torch.Generator().manual_seed(seed)

    def draw(*s: int) -> Tensor:
        return torch.randn(*s, generator=r, dtype=dtype)

    home = torch.tensor([0, 0, 0, 1, 1, 3, 4, 4, 5])
    source, target = torch.tensor([0, 1, 1, 2, 3, 4, 6, 7]), torch.tensor([1, 0, 2, 1, 4, 3, 7, 6])
    mask = torch.tensor([[True, True, False], [True, True, True]])
    return GraphBatch(draw(2, scene_width()), draw(9, len(NODE_FEATURES)), home, source, target, draw(8, len(EDGE_FEATURES)), mask)


def scene_width() -> int:
    return build(1).scene.in_features


def by_hand(model: torch.nn.Module, b: GraphBatch) -> dict[tuple[int, int], float]:
    """The same scores in NumPy with loops, from the formula and not from the code."""
    w = {k: v.detach().numpy() for k, v in model.state_dict().items()}

    def gelu(x: Array) -> Array:
        return np.array([0.5 * v * (1 + math.erf(v / math.sqrt(2))) for v in x])

    def line(name: str, x: Array) -> Array:
        out: Array = w[f"{name}.weight"] @ x + w[f"{name}.bias"]
        return out

    h = [gelu(line("thing", np.arcsinh(n))) for n in b.nodes.numpy()]
    edges = np.arcsinh(b.edges.numpy())
    for k in range(2):
        new = []
        for i, me in enumerate(h):
            said = [
                gelu(line(f"rounds.{k}.say", np.concatenate([h[int(s)], edges[e]])))
                for e, (s, t) in enumerate(zip(b.source, b.target, strict=True)) if int(t) == i
            ]  # fmt: skip
            heard = np.mean(said, axis=0) if said else np.zeros(len(me))
            new.append(me + gelu(line(f"rounds.{k}.hear", np.concatenate([me, heard]))))
        h = new
    lists, places = b.mask.shape
    out = {}
    for i in range(lists):
        each_ = {j: np.mean([h[n] for n, at in enumerate(b.home) if int(at) == i * places + j], axis=0) for j in range(places) if b.mask[i, j]}
        around, room = np.mean(list(each_.values()), axis=0), gelu(line("scene", np.arcsinh(b.scene.numpy()[i])))
        for j, own in each_.items():
            x = np.concatenate([own, around, room])
            x = (x - x.mean()) / math.sqrt(x.var() + 1e-5) * w["head.0.weight"] + w["head.0.bias"]
            out[i, j] = float(line("head.3", gelu(line("head.1", x)))[0])
    return out


def test_scores_by_hand() -> None:
    model, b = build(7, dtype=torch.float64), made_up()
    got, want = model(b).detach(), by_hand(model, b)
    assert len(want) == 5 and got[0, 2] == -torch.inf
    for (i, j), x in want.items():
        assert float(got[i, j]) == pytest.approx(x, abs=1e-10)


def test_slopes_by_hand() -> None:
    model, b = build(7, width=4, dtype=torch.float64), made_up()

    def loss() -> Tensor:
        out: Tensor = model(b)[b.mask].square().sum()
        return out

    torch.autograd.backward(loss())
    r = Random(1)  # noqa: S311 - not a secret
    for name, p in model.named_parameters():
        assert p.grad is not None, name
        for _ in range(3):
            at = tuple(r.randrange(n) for n in p.shape)
            held, step = float(p.detach()[at]), 1e-6
            with torch.no_grad():
                p[at] = held + step
                up = float(loss())
                p[at] = held - step
                down = float(loss())
                p[at] = held
            assert float(p.grad[at]) == pytest.approx((up - down) / (2 * step), rel=1e-5, abs=1e-7), name


def test_a_mean_of_nothing_is_nothing() -> None:
    got = spread_mean(torch.tensor([[1.0], [3.0], [5.0]]), torch.tensor([2, 2, 0]), 4)
    assert got.tolist() == [[5.0], [0.0], [2.0], [0.0]]


def test_a_list_in_which_all_is_forbidden() -> None:
    b = made_up()
    none = GraphBatch(b.scene, b.nodes[:0], b.home[:0], b.source[:0], b.target[:0], b.edges[:0], torch.zeros(2, 3, dtype=torch.bool))
    assert bool((build(1, dtype=torch.float64)(none) == -torch.inf).all())


def test_numbers_that_are_not_finite_are_refused() -> None:
    b = made_up()
    b.nodes[0, 0] = math.nan
    with pytest.raises(Refusal, match="NOT_FINITE"):
        build(1, dtype=torch.float64)(b)
    with pytest.raises(Refusal, match="SHAPE_REFUSED"):
        build(1)(replace(made_up(dtype=torch.float32), edges=torch.zeros(8, 3)))
    for width, rounds in ((2, 2), (20, 9)):
        with pytest.raises(Refusal, match="CONFIG_REFUSED"):
            build(1, width, rounds)


def test_the_same_seed_gives_the_same_bits_forward_and_backward() -> None:
    state = torch.random.get_rng_state()
    runs = []
    for _ in range(2):
        model, b = build(5), graphs(rooms()[:4])
        torch.autograd.backward(model(b)[b.mask].sum())
        runs.append([model(b)[b.mask].detach(), *(p.grad for p in model.parameters())])
    assert all(a is not None and c is not None and torch.equal(a, c) for a, c in zip(*runs, strict=True))
    assert torch.equal(torch.random.get_rng_state(), state)


def test_it_goes_through_the_loop_and_a_pause_on_arithmetic() -> None:
    """Whole numbers as targets, on made-up numbers. It shows that the same loop can stop and go on with the same bits."""
    recipe = Recipe("compact-set/1", "pairwise-logistic", 0.01, 0.0, 10.0, 6, 6, 0, 1000, 0.0, 10_000, 60, 0)
    b, want = made_up(dtype=torch.float32), torch.tensor([1.0, 2.0, 0.0, 1.0, 3.0])

    def go(model: torch.nn.Module, stop_after: int | None = None, **more: Any) -> tuple[Any, Any]:
        optimizer = more.pop("optimizer", None) or make_optimizer(model, recipe)
        ends: list[int] = []

        def loss() -> Tensor:
            out: Tensor = (model(b)[b.mask] - want).square().mean()
            return out

        def paused() -> bool:
            ends.append(1)
            return len(ends) == stop_after

        return fit(
            model, lambda _: [loss] * 3, lambda: float(loss()), recipe, steps_per_epoch=3, optimizer=optimizer, paused=paused, **more
        ), optimizer

    whole = build(1)
    done, _ = go(whole)
    first = build(1)
    half, optimizer = go(first, 2)
    assert half.stop == "paused" and done.history[-1][1] < done.history[0][1]
    second = build(99)
    second.load_state_dict(first.state_dict())
    fresh = make_optimizer(second, recipe)
    load_optimizer(fresh, optimizer_tensors(optimizer))
    rest, _ = go(second, optimizer=fresh, progress=replace(half.progress), best_state=half.state)
    assert rest.history == done.history[2:] and isinstance(half.progress, Progress)
    assert all(torch.equal(v, whole.state_dict()[k]) for k, v in second.state_dict().items())


def test_nobody_can_train_or_load_it_by_name() -> None:
    known = Recipe("compact-set/1", "pairwise-logistic", 0.01, 0.0, 10.0, 6, 6, 0, 10, 0.0, 10, 60, 0)
    assert read_recipe(known.to_json()) == known
    with pytest.raises(Refusal):
        read_recipe({**known.to_json(), "architecture": NAME})
    with pytest.raises((Refusal, KeyError)):
        other(NAME, 1)


# The comparison


def test_it_has_about_as_many_parameters_as_the_other_one() -> None:
    mine, reference = parameters(build(1)), parameters(other("compact-set/1", 1))
    assert (mine, reference) == (5521, 5857)
    assert abs(mine / reference - 1) <= LIMITS["budget"]["parametersWithin"]


def rows(p95: float, memory: float = 100, size: int = 100) -> dict[str, Any]:
    reference = {"parameters": 100, "p95Ms": 2.0, "activationBytes": 100}
    return {"small": {"rankers": {"compact-set/1": reference, NAME: {"parameters": size, "p95Ms": p95, "activationBytes": memory}}}}


@pytest.mark.parametrize(
    ("found", "against"),
    [
        (rows(2.5), []),
        (rows(2.6), ["small: too slow beside the reference"]),
        (rows(51), ["small: over 50 ms", "small: too slow beside the reference"]),
        (rows(2, memory=801), ["small: too much memory beside the reference"]),
        (rows(2, size=111), ["small: another number of parameters"]),
    ],
)
def test_the_limits_that_were_fixed_before(found: dict[str, Any], against: list[str]) -> None:
    got = verdict(LIMITS, found)
    assert got["against"] == against and got["costPasses"] is (not against)
    # Whatever it costs, nothing says that it ranks better.
    assert got["keep"] == "compact-set/1" and str(got["quality"]).startswith("blocked")


def test_what_looks_the_same_is_counted() -> None:
    task = rooms()[0]
    a, b, *_ = (c.id for c in gate(task).passed)
    grade = {a: 1, b: 0}
    alike = blind([(task, grade)], lambda t: {c.id: "same" for c in t.candidates}, lambda _: 0)
    apart = blind([(task, grade)], lambda t: {c.id: c.id for c in t.candidates}, lambda _: 0)
    assert (alike["pairs"], alike["samePairs"], alike["listsTouched"]) == (1, 1, 1) and apart["samePairs"] == 0
    two = blind([(task, grade), (task, {a: 0, b: 1})], lambda t: {c.id: c.id for c in t.candidates}, lambda _: 0)
    assert two["choicesWithTwoAnswers"] == 1


def test_what_two_rounds_can_know() -> None:
    """A chain of four and two pairs differ in who has two neighbours. Without messages all things look alike."""
    names, row = ("a", "b", "c", "d"), ((0.0,),) * 4
    ab, cb, cd = (Edge("near", x, y, 1.0, 1.0) for x, y in (("a", "b"), ("c", "b"), ("c", "d")))
    chain, pairs = Graph(names, row, (ab, cb, cd), 0), Graph(names, row, (ab, cd), 0)
    assert refined(chain, 0) == refined(pairs, 0) and refined(chain, 1) != refined(pairs, 1)


def test_memory_for_the_way_back() -> None:
    x = torch.ones(10, requires_grad=True)
    assert saved_bytes(lambda: x.square().sum() + (x * x).sum()) == 40  # one piece of memory, used twice
    with pytest.raises(Refusal, match="CONFIG_REFUSED"):
        saved_bytes(lambda: torch.ones(1))


def test_half_precision_can_be_asked_for() -> None:
    b = cast(made_up(), torch.float32)
    assert b.nodes.dtype == b.edges.dtype == b.scene.dtype == torch.float32 and b.bytes() > 0
