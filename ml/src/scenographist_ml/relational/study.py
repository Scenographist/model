"""What the prototype costs beside the other rankers, and what each of them can't tell apart. Nothing is trained.

Two edits that look the same to a ranker get the same score, whatever it learns. If people or a formula rank them
differently, no training can repair that. This can be counted without a single step, and it is a limit and no quality:
a ranker that can tell two edits apart may still order them wrongly.
"""

import time
from collections import Counter, defaultdict
from collections.abc import Callable, Hashable, Iterable, Mapping, Sequence
from itertools import combinations
from typing import Any

import torch
from torch import Tensor, nn

from ..canonical import Json
from ..data.features import product_features, table
from ..data.schema import Task
from ..errors import need
from ..evaluation.metrics import quantile
from ..planner.baseline import gate, plan, revision_of
from ..planner.score import BASELINES, WISHES
from ..ranker.batch import inputs
from ..ranker.model import build as other
from ..ranker.model import parameters
from ..runtime.tensors import environment
from .graph import RELATIONS, Graph, edge_numbers, graph, graphs
from .model import NAME, build

#: Two numbers that differ by less are the same here. It is far below what a float32 network can use.
DIGITS = 5
#: A task and the grade of each edit that may be shown.
type Choice = tuple[Task, Mapping[str, int]]
type Looks = Callable[[Task], dict[str, Hashable]]


def _round(values: Iterable[float]) -> tuple[float, ...]:
    return tuple(round(v, DIGITS) + 0.0 for v in values)


def refined(g: Graph, rounds: int = 2) -> Hashable:
    """What `rounds` of messages can know of a graph at most: colours of the things, refined by those of their neighbours."""
    colour: dict[str, Hashable] = {i: _round(n) for i, n in zip(g.nodes, g.numbers, strict=True)}
    around: dict[str, list[tuple[tuple[float, ...], str]]] = {i: [] for i in g.nodes}
    for e in g.edges:
        around[e.b].append((_round(edge_numbers(e, True)), e.a))
        around[e.a].append((_round(edge_numbers(e, False)), e.b))
    for _ in range(rounds):
        colour = {i: hash((c, tuple(sorted((about, hash(colour[j])) for about, j in around[i])))) for i, c in colour.items()}
    return tuple(sorted(hash(c) for c in colour.values()))


def _linear(task: Task) -> dict[str, Hashable]:
    return {c.id: _round(product_features(task, c).values()) for c in task.candidates}


def _compact(task: Task) -> dict[str, Hashable]:
    return {c.id: _round(r) for c, r in zip(task.candidates, table(task)[1], strict=True)}


def _relational(without: Sequence[str] = ()) -> Looks:
    def looks(task: Task) -> dict[str, Hashable]:
        checked = gate(task)
        return {c.id: refined(graph(task, c, checked.verdicts[c.id], without)) for c in checked.passed}

    return looks


def blind(lists: Sequence[Choice], looks: Looks, room: Callable[[Task], Hashable]) -> dict[str, Json]:
    """Pairs of one list that look the same and don't rank the same. And whole choices that look the same, with other
    answers. Only edits that may be shown count: the others never reach a ranker."""
    seen: Counter[str] = Counter({"pairs": 0, "samePairs": 0, "lists": 0, "listsTouched": 0})
    answers: defaultdict[Hashable, set[Hashable]] = defaultdict(set)
    for task, grade in lists:
        allowed = [c.id for c in gate(task).passed if c.id in grade]
        own = looks(task)
        told = [(a, b) for a, b in combinations(allowed, 2) if grade[a] != grade[b]]
        same = sum(own[a] == own[b] for a, b in told)
        seen.update(pairs=len(told), samePairs=same, lists=1, listsTouched=int(same > 0))
        best = max((grade[i] for i in allowed), default=0)
        whole = (room(task), tuple(sorted(hash(own[i]) for i in allowed)))
        answers[whole].add(tuple(sorted(hash(own[i]) for i in allowed if grade[i] == best)))
    return {**seen, "choicesWithTwoAnswers": sum(len(a) > 1 for a in answers.values())}


def ceilings(lists: Sequence[Choice]) -> dict[str, Json]:
    """For each ranker, and for the prototype without one relation after the other."""

    def room(task: Task) -> Hashable:
        return _round(table(task)[0])

    ways: dict[str, Looks] = {"pairwise-linear/1": _linear, "compact-set/1": _compact, NAME: _relational()}
    ways |= {f"{NAME} without {r}": _relational((r,)) for r in RELATIONS}
    ways[f"{NAME} without any"] = _relational(RELATIONS)
    # The linear one compares edits and never sees the room.
    return {name: blind(lists, looks, room if name != "pairwise-linear/1" else lambda _: 0) for name, looks in ways.items()}


def saved_bytes(run: Callable[[], Tensor]) -> int:
    """What a forward pass keeps for the way back, each piece of memory once."""
    held: dict[int, int] = {}

    def keep(t: Tensor) -> Tensor:
        held[t.untyped_storage().data_ptr()] = t.untyped_storage().nbytes()
        alive.append(t)
        return t

    alive: list[Tensor] = []
    with torch.autograd.graph.saved_tensors_hooks(keep, lambda t: t):
        out = run()
        need(out.requires_grad, "CONFIG_REFUSED", "nothing is kept without gradients")
    return sum(held.values())


def _ms(work: Callable[[], object], rounds: int) -> list[float]:
    out = []
    for _ in range(rounds):
        start = time.perf_counter()
        work()
        out.append((time.perf_counter() - start) * 1e3)
    return out


def costs(tasks: Mapping[str, Sequence[Task]], rounds: int = 3) -> dict[str, Json]:
    """One list at a time, from the scene to its scores. The gate is part of each, because no score exists without it."""
    linear, compact, mine = other("pairwise-linear/1", 1).eval(), other("compact-set/1", 1).eval(), build(1).eval()
    networks: dict[str, tuple[nn.Module, Callable[[Sequence[Task]], Any]]] = {
        "pairwise-linear/1": (linear, inputs), "compact-set/1": (compact, inputs), NAME: (mine, graphs),
    }  # fmt: skip
    out: dict[str, Json] = {}
    for name, some in tasks.items():
        rows: dict[str, Json] = {}
        for way, (model, read) in networks.items():
            whole: list[float] = []
            alone: list[float] = []
            with torch.inference_mode():
                model(read([some[0]]))
                for t in some:
                    batch = read([t])
                    whole += _ms(lambda t=t, r=read, m=model: m(r([t])), rounds)  # type: ignore[misc]
                    alone += _ms(lambda b=batch, m=model: m(b), rounds)  # type: ignore[misc]
            held = [saved_bytes(lambda m=model, b=b: m(b)) for b in [read([t]) for t in some] if bool(b.mask.any())]  # type: ignore[misc]
            rows[way] = {
                "parameters": parameters(model), "p50Ms": quantile(whole, 0.5), "p95Ms": quantile(whole, 0.95),
                "networkP50Ms": quantile(alone, 0.5), "networkP95Ms": quantile(alone, 0.95), "activationBytes": max(held),
            }  # fmt: skip
        solver = [x for t in some for x in _ms(lambda t=t: plan(t, revision_of(t), BASELINES[WISHES], WISHES), rounds)]  # type: ignore[misc]
        rows["rules and wishes, no network"] = {"parameters": 0, "p50Ms": quantile(solver, 0.5), "p95Ms": quantile(solver, 0.95)}
        sizes = [graph(t, c, g.verdicts[c.id]) for t in some for g in [gate(t)] for c in g.passed]
        out[name] = {
            "lists": len(some), "things": sum(len(t.scene.objects) for t in some) / len(some), "rankers": rows,
            "largestGraph": {
                "nodes": max(len(g.nodes) for g in sizes), "edges": max(len(g.edges) for g in sizes), "leftOut": max(g.left_out for g in sizes),
            },
        }  # fmt: skip
    return out


def verdict(limits: Mapping[str, Any], found: Mapping[str, Any]) -> dict[str, Json]:
    """The cost against the limits that were fixed before. Quality stays open: it needs training, and nobody permitted that."""
    budget, against = limits["budget"], []
    for name, by in found.items():
        mine, reference = by["rankers"][NAME], by["rankers"][limits["against"]]
        for bad, text in (
            (abs(mine["parameters"] / reference["parameters"] - 1) > budget["parametersWithin"], "another number of parameters"),
            (mine["p95Ms"] > budget["p95MsAtMost"], f"over {budget['p95MsAtMost']} ms"),
            (mine["p95Ms"] > reference["p95Ms"] * budget["p95OverReferenceAtMost"], "too slow beside the reference"),
            (
                mine["activationBytes"] > reference["activationBytes"] * budget["activationBytesOverReferenceAtMost"],
                "too much memory beside the reference",
            ),
        ):
            if bad:
                against.append(f"{name}: {text}")
    return {"costPasses": not against, "against": list(against), "quality": "blocked: needs a signed permission to train", "keep": limits["against"]}


def study(lists: Sequence[Choice], sizes: Mapping[str, Sequence[Task]], limits: Mapping[str, Any]) -> dict[str, Json]:
    found = costs(sizes)
    return {
        "trained": False, "gate": dict(limits), "cost": found, **verdict(limits, found), "cannotTellApart": ceilings(lists),
        "threads": torch.get_num_threads(), "environment": dict(environment()),
    }  # fmt: skip
