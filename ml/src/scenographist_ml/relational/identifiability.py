"""Measure exact representational collisions on authored development counterfactuals."""

import argparse
import math
import resource
import statistics
import time
from collections import Counter
from collections.abc import Mapping, Sequence
from dataclasses import dataclass, replace
from itertools import groupby, permutations, product
from pathlib import Path
from typing import Final

from ..canonical import Json, canonical, digest_of, sha256_hex
from ..data.candidates import Candidate, make
from ..data.features import CANDIDATE_FEATURES, PRODUCT_FEATURES, SCENE_FEATURES
from ..data.scene import TICKS_PER_SECOND, Constraint, Op, Scene, SceneObject, Vec
from ..data.schema import Task, Timing
from ..errors import need
from ..planner.baseline import gate
from ..ranker.batch import inputs
from .graph import EDGE_FEATURES, NODE_FEATURES, RELATIONS, GraphBatch, graph, graphs

SEED: Final = "relation-pairs.v1/2026-12-30"
MANIFEST: Final = Path(__file__).resolve().parents[4] / "contracts/evaluation/relation-pairs/manifest.v1.json"
STUDIES: Final = (
    ("stage", "occlusion", "hides"),
    ("film", "target-identity", "sight"),
    ("stage", "cue-dependency", "gap"),
    ("game", "route-connectivity", "route"),
    ("architecture", "parent-placement", "parent"),
)
VARIANTS: Final = ("baseline", "flip", "control")
LANES: Final = ("development-a", "development-b")


@dataclass(frozen=True, slots=True)
class Root:
    domain: str
    question: str
    edge: str
    family: str
    split: str
    lineage: tuple[str, str, str, str]
    span: float
    move: float
    start: int
    preferred: int


@dataclass(frozen=True, slots=True)
class Case:
    task: Task
    required_edge: tuple[str, str, str]
    witness: tuple[float, float]
    winner: int


def roots(seed: str = SEED) -> tuple[Root, ...]:
    """Assign original project, source, asset and author components before building variants."""
    out: list[Root] = []
    for domain, question, edge in STUDIES:
        for index in range(3):
            family = sha256_hex(f"{seed}/{question}/{index}")
            code = bytes.fromhex(family)
            lineage = tuple(sha256_hex(f"{field}/{family}") for field in ("project", "source", "asset", "author"))
            project, source, asset, author = lineage
            out.append(Root(
                domain, question, edge, family, LANES[index % 2], (project, source, asset, author),
                5.0 + code[0] / 128, 0.75 + code[1] / 512, 6 + code[2] % 19, (index + code[3]) % 2,
            ))  # fmt: skip
    validate_lineage(out)
    return tuple(out)


def validate_lineage(families: Sequence[Root]) -> None:
    seen: dict[str, tuple[str, str]] = {}
    for family in families:
        need(family.split in LANES, "STUDY_REFUSED", "only development splits are permitted")
        for identity in (family.family, *family.lineage):
            owner = family.family, family.split
            need(seen.setdefault(identity, owner) == owner, "STUDY_REFUSED", "family or lineage alias")
    need(len({r.family for r in families}) == len(families), "STUDY_REFUSED", "duplicate family")


def _object(name: str, kind: str, pos: Vec, *, size: Vec = (0.25, 0.25, 0.5), parent: str | None = None) -> SceneObject:
    group = {"camera": "cameras", "figure": "people"}.get(kind, "set")
    return SceneObject(name, parent, name, group, "study", kind, {}, pos, size, (0.0, 0.0, 0.0))


def _move(name: str, x: float, y: float, z: float) -> Candidate:
    return make([Op("move", name, (x, y, z))])


def _placement(root: Root, chosen: int, control: bool) -> tuple[tuple[SceneObject, ...], tuple[Constraint, ...], tuple[Candidate, ...]]:
    h = root.span
    anchors = (
        _object("left", "volume", (-h, 1.0, 0.0)),
        _object("right", "volume", (h, 1.0, 0.0)),
        _object("otherLeft", "volume", (-h - 0.5, 1.0, 0.0)),
        _object("otherRight", "volume", (h + 0.5, 1.0, 0.0)),
    )
    item = _object("piece", "box", (0.0, 1.0, 0.0), parent=anchors[chosen + 2 * control].id)
    return (*anchors, item), (), (_move(item.id, -root.move, 1.0, 0.0), _move(item.id, root.move, 1.0, 0.0))


def _view(root: Root, chosen: int, control: bool) -> tuple[tuple[SceneObject, ...], tuple[Constraint, ...], tuple[Candidate, ...]]:
    h = root.span
    view = _object("eye", "camera", (-h, 1.5, 0.0))
    left = _object("left", "figure", (h, 1.5, -2.0))
    right = _object("right", "figure", (h, 1.5, 2.0))
    if root.question == "target-identity":
        second = _object("otherEye", "camera", (-h - 0.5, 1.5, 0.0))
        sight = Constraint("sightline", ((second if control else view).id, (left, right)[chosen].id))
        return (view, second, left, right), (sight,), (_move(left.id, h, 1.5, -2.0 - root.move), _move(right.id, h, 1.5, 2.0 + root.move))
    # The screen stays outside either ray. The synthetic rule prefers larger clearance.
    second = _object("otherEye", "camera", (-h, 1.5, 0.25))
    screen = _object("screen", "wall", (0.0, 1.5, 0.0), size=(0.25, 0.25, 2.0))
    sight = Constraint("sightline", ((second if control else view).id, (left, right)[chosen].id))
    shift = root.move * 0.45
    return (view, second, left, right, screen), (sight,), (_move(screen.id, 0.0, 1.5, -shift), _move(screen.id, 0.0, 1.5, shift))


def _route(root: Root, chosen: int, control: bool) -> tuple[tuple[SceneObject, ...], tuple[Constraint, ...], tuple[Candidate, ...]]:
    h = root.span
    start = _object("start", "volume", (-h, 1.0, 0.0))
    other = _object("otherStart", "volume", (-h - 0.5, 1.0, 0.0))
    left = _object("left", "volume", (0.0, 1.0, -2.0))
    right = _object("right", "volume", (0.0, 1.0, 2.0))
    end = _object("end", "volume", (h, 1.0, 0.0))
    route = Constraint("route-order", ((other if control else start).id, (left, right)[chosen].id, end.id))
    return (start, other, left, right, end), (route,), (_move(left.id, root.move, 1.0, -2.0), _move(right.id, root.move, 1.0, 2.0))


def _cue(root: Root, chosen: int, control: bool) -> tuple[tuple[Constraint, ...], Timing, tuple[Candidate, ...]]:
    tick = TICKS_PER_SECOND
    first = ("left", "right")[chosen]
    second = "otherReveal" if control else "reveal"
    timing = Timing(
        60 * tick,
        {
            "left": root.start * tick,
            "right": root.start * tick,
            "reveal": (root.start + 4) * tick,
            "otherReveal": (root.start + 5) * tick,
            "guardStart": 2 * tick,
            "guardEnd": 3 * tick,
        },
    )
    rules = (Constraint("cue-gap", (first, second), ticks=2 * tick), Constraint("cue-gap", ("guardStart", "guardEnd"), ticks=tick))
    advance = int(tick * root.move)
    return rules, timing, tuple(make([], {name: timing.cues[name] - advance}) for name in ("left", "right"))


def _reachable(start: str, stops: Sequence[str]) -> set[str]:
    successors = dict(zip(stops, stops[1:], strict=False))
    seen = {start}
    while start in successors and successors[start] not in seen:
        start = successors[start]
        seen.add(start)
    return seen


def _witness(question: str, task: Task, candidate: Candidate) -> float:
    """Authored numeric witnesses, independent of judge, feature builders and graph encoding."""
    if question == "cue-dependency":
        prerequisite, reveal = task.constraints[0].objects
        # Independently calculate additional lead time along the declared dependency.
        cue_times = {**task.timing.cues, **candidate.cues}
        return (cue_times[reveal] - cue_times[prerequisite]) / TICKS_PER_SECOND
    op = candidate.ops[0]
    scene = task.scene.by_id()
    if question == "target-identity":
        return float(op.target == task.constraints[0].objects[1])
    if question == "route-connectivity":
        stops = task.constraints[0].objects
        return float(stops[-1] in _reachable(op.target, stops))
    position = op.value
    assert isinstance(position, tuple)  # noqa: S101 - these fixtures only author moves
    if question == "parent-placement":
        parent = scene[scene[op.target].parent or ""]
        return -math.dist(position, parent.position)
    a, b = (scene[name].position for name in task.constraints[0].objects)
    # Perpendicular floor clearance from screen centre to sight ray. All projections are interior,
    # and the same-sized opaque screen stays strictly outside the ray in all variants.
    x, _, z = position
    dx, dz = b[0] - a[0], b[2] - a[2]
    fraction = (dx * (x - a[0]) + dz * (z - a[2])) / (dx * dx + dz * dz)
    clearance = abs(dx * (z - a[2]) - dz * (x - a[0])) / math.hypot(dx, dz)
    need(
        0 < fraction < 1 and clearance > math.hypot(*scene[op.target].size[:2]) / 2,
        "STUDY_REFUSED",
        "occlusion control crossed the permitted clearance",
    )
    return clearance


def authored(root: Root, variant: str) -> Case:
    chosen = root.preferred ^ (variant == "flip")
    control = variant == "control"
    timing = Timing(60 * TICKS_PER_SECOND, {})
    if root.question == "cue-dependency":
        constraints, timing, candidates = _cue(root, chosen, control)
        objects: tuple[SceneObject, ...] = ()
        a, b = (f"cue:{name}" for name in constraints[0].objects)
    elif root.question == "parent-placement":
        objects, constraints, candidates = _placement(root, chosen, control)
        a, b = objects[-1].parent or "", objects[-1].id
    elif root.question == "route-connectivity":
        objects, constraints, candidates = _route(root, chosen, control)
        _, a, b = constraints[0].objects
    else:
        objects, constraints, candidates = _view(root, chosen, control)
        a, b = constraints[0].objects if root.question == "target-identity" else ("screen", constraints[0].objects[1])
    objects = tuple(replace(o, asset=f"asset-{root.lineage[2]}/{o.id}") for o in objects)
    task = Task(Scene(root.family, 0, root.domain, (20.0, 20.0, 6.0), objects), "Authored relation study", constraints, (), timing, candidates)
    values = tuple(_witness(root.question, task, c) for c in candidates)
    need(len(values) == 2 and values[0] != values[1], "STUDY_REFUSED", "ambiguous synthetic witness")
    witness = values[0], values[1]
    return Case(task, (root.edge, a, b), witness, int(values[1] > values[0]))


def blind(task: Task, salt: str, *, reverse: bool) -> Task:
    """Change all names and metadata. Reverse object and option slots independently of the answer."""

    def token(name: str) -> str:
        return "x" + sha256_hex(f"{salt}/{name}")[:20]

    objects = tuple(
        replace(o, id=token(o.id), name=token(o.name), role=token(o.role), asset=token(o.asset or ""), parent=token(o.parent) if o.parent else None)
        for o in task.scene.objects
    )
    constraints = tuple(replace(c, objects=tuple(token(i) for i in c.objects)) for c in task.constraints)
    timing = replace(task.timing, cues={token(i): t for i, t in task.timing.cues.items()})
    options = tuple(make([replace(o, target=token(o.target)) for o in c.ops], {token(i): t for i, t in c.cues.items()}) for c in task.candidates)
    return replace(
        task,
        scene=replace(task.scene, id=token(task.scene.id), objects=objects[::-1]),
        brief=token(task.brief),
        constraints=constraints,
        timing=timing,
        candidates=options[::-1] if reverse else options,
    )


type Node = tuple[float, ...]
type Link = tuple[int, int, tuple[float, ...]]


def canonical_graph(nodes: tuple[Node, ...], links: tuple[Link, ...]) -> tuple[tuple[Node, ...], tuple[Link, ...]]:
    """Canonical form under node permutation only, preserving multiplicity and directed incidence."""
    need(len(nodes) <= 8, "STUDY_REFUSED", "exact enumeration is bounded to eight nodes")
    ordered = sorted(range(len(nodes)), key=nodes.__getitem__)
    classes = [tuple(group) for _, group in groupby(ordered, key=nodes.__getitem__)]

    def relocated(order: tuple[tuple[int, ...], ...]) -> tuple[Link, ...]:
        identity = {old: new for new, old in enumerate(i for block in order for i in block)}
        return tuple(sorted((identity[a], identity[b], features) for a, b, features in links))

    return tuple(nodes[i] for i in ordered), min(relocated(order) for order in product(*(permutations(c) for c in classes)))


def _graph_slots(batch: GraphBatch) -> list[Json]:
    source, target = batch.source.tolist(), batch.target.tolist()
    edges = [tuple(row) for row in batch.edges.tolist()]
    numbers = [tuple(row) for row in batch.nodes.tolist()]
    home = batch.home.tolist()
    slots: list[Json] = []
    for slot, mask in enumerate(batch.mask[0].tolist()):
        positions = [i for i, owner in enumerate(home) if owner == slot]
        local = {i: j for j, i in enumerate(positions)}
        links = tuple((local[a], local[b], row) for a, b, row in zip(source, target, edges, strict=True) if a in local)
        nodes, links = canonical_graph(tuple(numbers[i] for i in positions), links)
        slots.append({"mask": mask, "nodes": nodes, "edges": links})
    return slots


@dataclass(frozen=True, slots=True)
class View:
    scene: tuple[float, ...]
    slots: tuple[Json, ...]

    def payload(self, *, aligned: bool = False) -> dict[str, Json]:
        return {"globals": self.scene, "set": self.slots if aligned else sorted(self.slots, key=canonical)}


def views(task: Task) -> dict[str, View]:
    batch = inputs([task])
    mask = batch.mask[0].tolist()
    need(mask == [True, True], "STUDY_REFUSED", "both options must pass the hard gate")
    rows = batch.candidates[0].tolist()
    out = {
        "linear": View((), tuple({"mask": keep, "row": row[: len(PRODUCT_FEATURES)]} for keep, row in zip(mask, rows, strict=True))),
        "compact": View(tuple(batch.scene[0].tolist()), tuple({"mask": keep, "row": row} for keep, row in zip(mask, rows, strict=True))),
    }
    for kind, removed in (("relational", ()), ("relation-ablated", RELATIONS)):
        graph_batch = graphs([task], removed)
        need(graph_batch.mask.tolist() == [mask], "STUDY_REFUSED", "graph and compact masks disagree")
        out[kind] = View(tuple(graph_batch.scene[0].tolist()), tuple(_graph_slots(graph_batch)))
    return out


def require_edge(expected: tuple[str, str, str], observed: Sequence[tuple[str, str, str]]) -> None:
    need(expected in observed, "STUDY_REFUSED", "required relation edge missing")


def validate_case(root: Root, case: Case) -> None:
    actual = tuple(_witness(root.question, case.task, c) for c in case.task.candidates)
    need(actual == case.witness and case.winner == int(actual[1] > actual[0]), "STUDY_REFUSED", "synthetic labels disagree with independent witness")
    allowed = gate(case.task)
    for candidate in allowed.passed:
        built = graph(case.task, candidate, allowed.verdicts[candidate.id])
        require_edge(case.required_edge, [(e.relation, e.a, e.b) for e in built.edges])


def validate_blind(original: Mapping[str, View], renamed: Mapping[str, View], reverse: bool) -> None:
    need(set(original) == set(renamed), "STUDY_REFUSED", "representation inventory changed after identifier blinding")
    for kind, view in original.items():
        other = renamed[kind]
        need(
            view == replace(other, slots=other.slots[::-1] if reverse else other.slots),
            "STUDY_REFUSED",
            f"{kind} changed after identifier blinding or slot permutation",
        )


def _differences(a: View, b: View, kind: str) -> list[str]:
    fields = PRODUCT_FEATURES if kind == "linear" else CANDIDATE_FEATURES
    out = {n for n, x, y in zip(SCENE_FEATURES, a.scene, b.scene, strict=False) if x != y}
    for left, right in zip(a.slots, b.slots, strict=True):
        assert isinstance(left, dict) and isinstance(right, dict)  # noqa: S101 - views use object slots
        if left["mask"] != right["mask"]:
            out.add("mask")
        if "row" in left:
            out.update(name for name, x, y in zip(fields, left["row"], right["row"], strict=True) if x != y)
        else:
            out.update(key for key in ("nodes", "edges") if left[key] != right[key])
    return sorted(out)


def comparison(kind: str, a: View, b: View, winner: int, other_winner: int) -> dict[str, Json]:
    same = a.payload() == b.payload()
    aligned = a.slots == b.slots and a.scene == b.scene
    fight = winner != other_winner
    tied = a.slots[0] == a.slots[1]
    near = False
    if not same and kind in ("linear", "compact"):
        # With two slots both permutations are checked. Every scalar, global and mask participates.
        for right in (b.slots, b.slots[::-1]):
            lvalue = (a.scene, a.slots)
            rvalue = (b.scene, right)
            if _maximum_delta(lvalue, rvalue) <= 1e-5:
                near = True
    return {
        "exact": same,
        "alignedExact": aligned,
        "nearOnly": near,
        "contradictory": fight and same and (tied or a.slots[winner] != b.slots[other_winner]),
        "distinguishingFields": _differences(a, b, kind),
    }


def _maximum_delta(a: Json, b: Json) -> float:
    if isinstance(a, bool) or isinstance(b, bool):
        return 0.0 if a == b else math.inf
    if isinstance(a, float | int) and isinstance(b, float | int):
        return abs(a - b)
    if isinstance(a, Mapping) and isinstance(b, Mapping) and a.keys() == b.keys():
        return max((_maximum_delta(a[k], b[k]) for k in a), default=0.0)
    if isinstance(a, tuple | list) and isinstance(b, tuple | list) and len(a) == len(b):
        return max((_maximum_delta(x, y) for x, y in zip(a, b, strict=True)), default=0.0)
    return math.inf


def study(seed: str = SEED) -> dict[str, Json]:
    inputs_seen: dict[str, Json] = {}
    families: list[Json] = []
    totals: dict[str, Counter[str]] = {}
    for family in roots(seed):
        cases = tuple(authored(family, v) for v in VARIANTS)
        winners = tuple(c.winner for c in cases)
        need(winners[0] != winners[1] and winners[0] == winners[2], "STUDY_REFUSED", "counterfactual does not match the predeclared flip/control")
        need(all(c.task.candidates == cases[0].task.candidates for c in cases), "STUDY_REFUSED", "variants changed the offered edits")
        observations = []
        rows: list[Json] = []
        for variant, case in zip(VARIANTS, cases, strict=True):
            validate_case(family, case)
            model_views = views(case.task)
            salt = sha256_hex(f"{family.family}/{variant}/blind")
            for reverse in (False, True):
                validate_blind(model_views, views(blind(case.task, salt, reverse=reverse)), reverse)
            observations.append(model_views)
            hashes = {}
            for name, view in model_views.items():
                body = view.payload(aligned=True)
                key = digest_of(body)
                inputs_seen[key] = body
                hashes[name] = key
            rows.append({"variant": variant, "witness": case.witness, "winner": case.winner, "inputs": hashes, "declaredEdge": case.required_edge})
        comparisons: dict[str, Json] = {}
        for variant, observed, winner in zip(VARIANTS[1:], observations[1:], winners[1:], strict=True):
            by_model: dict[str, Json] = {}
            for kind, initial in observations[0].items():
                result = comparison(kind, initial, observed[kind], winners[0], winner)
                by_model[kind] = result
                counts = totals.setdefault(f"{variant}/{kind}", Counter())
                counts["pairs"] += 1
                for field in ("exact", "alignedExact", "nearOnly", "contradictory"):
                    counts[field] += int(result[field] is True)
            comparisons[variant] = by_model
        families.append(
            {
                "family": family.family,
                "domain": family.domain,
                "question": family.question,
                "split": family.split,
                "lineage": dict(zip(("project", "source", "asset", "author"), family.lineage, strict=True)),
                "parameters": {"span": family.span, "move": family.move, "startSeconds": family.start, "side": family.preferred},
                "cases": rows,
                "comparisons": comparisons,
            }
        )
    return {
        "schema": "scenographist-model/relation-pairs/v1",
        "seed": seed,
        "evidence": "authored-synthetic/development-only",
        "training": "not-granted",
        "globals": SCENE_FEATURES,
        "linearFeatures": PRODUCT_FEATURES,
        "compactFeatures": CANDIDATE_FEATURES,
        "nodeFeatures": NODE_FEATURES,
        "edgeFeatures": EDGE_FEATURES,
        "families": families,
        "counts": {key: dict(count) for key, count in totals.items()},
        "inputs": inputs_seen,
    }


def frozen(seed: str = SEED) -> str:
    return canonical(study(seed)) + "\n"


def verify(path: Path) -> None:
    need(path.read_bytes() == frozen().encode(), "STUDY_REFUSED", "frozen manifest differs from independent replay")


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--offline", action="store_true", required=True)
    command = parser.add_mutually_exclusive_group(required=True)
    command.add_argument("--check", action="store_true")
    command.add_argument("--write", action="store_true")
    command.add_argument("--benchmark", type=int, metavar="REPETITIONS")
    args = parser.parse_args()
    if args.check:
        verify(MANIFEST)
        print(f"verified {MANIFEST.name} sha256={sha256_hex(MANIFEST.read_bytes())}")
    elif args.write:
        MANIFEST.write_text(frozen(), encoding="utf-8")
    else:
        need(5 <= args.benchmark <= 100, "STUDY_REFUSED", "benchmark needs 5 to 100 repetitions")
        samples = []
        for _ in range(args.benchmark):
            start = time.perf_counter()
            frozen()
            samples.append((time.perf_counter() - start) * 1_000)
        p95 = sorted(samples)[math.ceil(len(samples) * 0.95) - 1]
        rss = resource.getrusage(resource.RUSAGE_SELF).ru_maxrss
        print(f"runs={len(samples)} p50_ms={statistics.median(samples):.2f} p95_ms={p95:.2f} peak_rss_kib={rss}")


if __name__ == "__main__":
    main()
