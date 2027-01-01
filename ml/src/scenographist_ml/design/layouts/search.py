"""Generate bounded topology studies and ask the existing native solver to confirm them."""

from collections import Counter
from collections.abc import Callable, Mapping
from dataclasses import asdict, dataclass
from itertools import combinations, islice, product
from math import prod
from random import Random

from ...canonical import Json, canonical, digest_of, sha256_hex
from ...errors import Refusal, need
from ...planner.solver import UNCHANGED, Solver, confirm, solve
from .oracle import Witness, inspect, required_routes, shell_refusals, squared_distance, unknown_clearances
from .programme import MAX_LAYOUTS, Point, Programme, Rectangle


@dataclass(frozen=True, slots=True)
class Option:
    id: str
    topology: tuple[tuple[str, str], ...]
    preference_loss: int
    movement_mm2: int
    plan: Mapping[str, Json]
    section: Mapping[str, Json]
    blockout: tuple[Mapping[str, Json], ...]
    views: tuple[Mapping[str, Json], ...]
    operations: tuple[Mapping[str, Json], ...]
    undo: tuple[Mapping[str, Json], ...]
    native_question: str
    native_confirmation: str


@dataclass(frozen=True, slots=True)
class Coverage:
    catalogue: int
    geometric: int
    native_confirmed: int
    unvisited: int
    rejection_counts: tuple[tuple[str, int], ...]
    native_trials: int | None = None
    route_budget_misses: int | None = None


@dataclass(frozen=True, slots=True)
class Study:
    status: str
    programme: str
    revision: int
    options: tuple[Option, ...]
    evaluated: int
    bounded: bool
    witness: tuple[Witness, ...]
    coverage: Coverage | None = None


def _native_question(
    programme: Programme,
    positions: Mapping[str, Point],
    seed: int,
    selected: tuple[str, ...] | None = None,
) -> bytes:
    doors = {door.id: door for door in programme.openings}
    chosen = tuple(r for r in programme.routes if selected is None or r.id in selected)
    lower = Rectangle(0, 0, programme.width, programme.divider)
    upper = Rectangle(0, programme.divider, programme.width, programme.depth)
    rooms: list[Json] = [{"id": "__layout/entry", "outline": lower.outline()}, {"id": "__layout/rear", "outline": upper.outline()}]
    solids: list[Json] = [
        {
            "id": b.id,
            "role": "object",
            "outline": b.footprint(positions[b.id]).outline(),
            "base": 0,
            "top": b.height / 1000,
            "opaque": True,
            "locked": b.locked,
        }
        for b in sorted(programme.blocks, key=lambda a: a.id)
    ]
    portals: list[Json] = []
    for door in programme.openings:
        width = door.usable_width
        if width:
            portals.append(
                {
                    "id": door.id,
                    "rooms": ["__layout/entry", "__layout/rear"],
                    "provenance": "authored",
                    "jambs": [[(door.x + shift * width / 2) / 1000, programme.divider / 1000] for shift in (-1, 1)],
                }
            )
    routes: list[Json] = [{"id": r.id, "name": r.id, "points": [[doors[r.opening].x / 1000, z / 1000] for z in (r.near, r.far)]} for r in chosen]
    limits: list[Json] = [
        {
            "id": r.id,
            "kind": "route",
            "routeId": r.id,
            "footprint": {"diameterM": 2 * r.radius / 1000, "heightM": r.clear_height / 1000, "marginM": 0},
        }
        for r in chosen
    ]
    for view in programme.views:
        x, z = positions[view.target]
        limits.append(
            {
                "id": view.id,
                "kind": "visible",
                "eye": [coord / 1000 for coord in view.eye],
                "target": {"id": view.target, "points": [[x / 1000, view.target_height / 1000, z / 1000]]},
            }
        )
    scene: Json = {
        "schema": "sceno.model.route-scene/v1",
        "id": programme.scene,
        "revision": programme.revision,
        "units": "m",
        "scaleSource": "authored",
        "rooms": rooms,
        "solids": solids,
        "portals": portals,
        "routes": routes,
        "cues": [],
    }
    return canonical(
        {
            "scene": scene,
            "revision": programme.revision,
            "freedoms": [],
            "limits": limits,
            "goals": [{"id": "__layout/movement", "kind": "movement", "weight": 1, "scale": 1}],
            "outputs": {},
            "seed": seed,
            "budget": 32,
            "grid": 3,
            "keep": 1,
        }
    ).encode()


def _topology(programme: Programme, positions: Mapping[str, Point]) -> tuple[tuple[str, str], ...]:
    blocks = sorted((b for b in programme.blocks if b.role != "fixture-fill"), key=lambda b: b.id)
    return tuple((a.id, b.id) for a, b in combinations(blocks, 2) if squared_distance(positions[a.id], positions[b.id]) <= 3_000**2)


def _move(programme: Programme, id_: str, at: Point, height: int) -> Mapping[str, Json]:
    position = {"x": (at[0] - programme.width / 2) / 1000, "y": height / 2000, "z": (at[1] - programme.depth / 2) / 1000}
    return {"type": "move", "id": id_, "position": position}


def _drawing(
    programme: Programme,
    positions: Mapping[str, Point],
    question: str,
    confirmation: str,
    selected: tuple[str, ...] | None = None,
) -> Option:
    blocks = sorted(programme.blocks, key=lambda b: b.id)
    boxes: tuple[Mapping[str, Json], ...] = tuple(
        {"id": b.id, "role": b.role, "boundsMm": list(asdict(b.footprint(positions[b.id])).values()), "heightMm": b.height, "locked": b.locked}
        for b in blocks
    )
    changed = [b for b in blocks if b.start != positions[b.id]]
    openings = [asdict(door) for door in programme.openings]
    walls: list[Json] = [
        {"fromMm": [0, 0], "toMm": [programme.width, 0]},
        {"fromMm": [programme.width, 0], "toMm": [programme.width, programme.depth]},
        {"fromMm": [programme.width, programme.depth], "toMm": [0, programme.depth]},
        {"fromMm": [0, programme.depth], "toMm": [0, 0]},
    ]
    edge = 0
    for door in sorted(programme.openings, key=lambda d: d.x):
        if door.width:
            walls.append({"fromMm": [edge, programme.divider], "toMm": [door.x - door.width // 2, programme.divider]})
            edge = door.x + door.width // 2
    walls.append({"fromMm": [edge, programme.divider], "toMm": [programme.width, programme.divider]})
    return Option(
        digest_of({"scene": programme.scene, "revision": programme.revision, "problem": question, "positions": dict(positions)}),
        _topology(programme, positions),
        sum(p.weight * squared_distance(positions[p.target], p.at) for p in programme.preferences),
        sum(squared_distance(positions[b.id], b.start) for b in blocks),
        {
            "shellMm": [programme.width, programme.depth],
            "wallThicknessMm": programme.wall,
            "walls": walls,
            "openings": openings,
            "routes": [asdict(r) for r in programme.routes],
            "blocks": boxes,
            "zones": [asdict(zone) for zone in programme.zones],
            "shellEvidence": programme.shell_evidence,
            **({"routeChoices": [asdict(c) for c in programme.route_choices], "confirmedRoutes": selected} if selected is not None else {}),
        },
        {
            "planeZMm": programme.divider,
            "ceilingMm": programme.ceiling,
            "openings": openings,
            **({"ceilingBoundsMm": programme.ceiling_bounds} if programme.ceiling_bounds is not None else {}),
        },
        boxes,
        tuple({**asdict(v), "targetMm": (positions[v.target][0], v.target_height, positions[v.target][1])} for v in programme.views),
        tuple(_move(programme, b.id, positions[b.id], b.height) for b in changed),
        tuple(_move(programme, b.id, b.start, b.height) for b in reversed(changed)),
        question,
        confirmation,
    )


def study(programme: Programme, solver: Solver, *, expected_revision: int, seed: int, cap: int, stop: Callable[[], None]) -> Study:
    """Produce only options that pass both the fixture oracle and the existing native placement contract."""
    programme.validate()
    need(0 <= seed < 2**32 and 1 <= cap <= MAX_LAYOUTS, "BUDGET_REFUSED", "invalid topology budget")
    contract = asdict(programme)
    if not programme.route_choices:
        del contract["route_choices"]
    if programme.ceiling_bounds is None:
        del contract["ceiling_bounds"]
    programme_digest = digest_of(contract)
    if expected_revision != programme.revision:
        return Study("stale", programme_digest, programme.revision, (), 0, False, ())
    if not programme.measured:
        return Study("unmeasured", programme_digest, programme.revision, (), 0, False, (Witness("scale", (programme.scene,)),))
    conflicts = shell_refusals(programme)
    if conflicts:
        return Study("infeasible", programme_digest, programme.revision, (), 0, False, conflicts)

    unknown = unknown_clearances(programme)
    if unknown:
        return Study("unmeasured", programme_digest, programme.revision, (), 0, False, unknown)

    random = Random(seed)  # noqa: S311 - repeatable catalogue traversal
    movable = sorted((b for b in programme.blocks if not b.locked), key=lambda b: b.id)
    fixed = {b.id: b.start for b in programme.blocks if b.locked}
    choices = [random.sample(sorted(b.sites), len(b.sites)) for b in movable]
    catalogue = prod(len(sites) for sites in choices)
    candidates = islice(product(*choices), cap)
    evaluated = geometric = confirmed = native_trials = route_budget_misses = 0
    mandatory = required_routes(programme)
    rejects: Counter[str] = Counter()
    options: dict[tuple[tuple[str, str], ...], Option] = {}
    last: tuple[Witness, ...] = ()
    for combination in candidates:
        stop()
        evaluated += 1
        positions = {**fixed, **{b.id: at for b, at in zip(movable, combination, strict=True)}}
        last, clear = inspect(programme, positions)
        if last:
            rejects.update({witness.rule for witness in last})
            continue
        geometric += 1
        for combination_routes in product(*clear):
            if native_trials >= cap:
                last = (Witness("native-route-budget", tuple(c.id for c in programme.route_choices)),)
                rejects.update(witness.rule for witness in last)
                route_budget_misses += 1
                break
            native_trials += 1
            selected = (*mandatory, *combination_routes) if programme.route_choices else None
            raw = _native_question(programme, positions, seed, selected)
            found = solve(solver, raw, stop)
            if len(found.alternatives) != 1 or found.alternatives[0].id != UNCHANGED:
                last = (Witness("native-" + found.status, (programme.scene,)),)
                rejects.update(witness.rule for witness in last)
                continue
            try:
                receipt = confirm(solver, raw, found.alternatives, stop)
            except Refusal as error:
                if error.code != "SOLVER_REFUSED":
                    raise
                last = (Witness("native-confirmation", (programme.scene,)),)
                rejects.update(witness.rule for witness in last)
                continue
            confirmed += 1
            option = _drawing(programme, positions, sha256_hex(raw), receipt, selected)
            previous = options.get(option.topology)
            if previous is None or _order(option) < _order(previous):
                options[option.topology] = option
            break
    ranked = tuple(sorted(options.values(), key=_order))
    return Study(
        "alternatives" if ranked else "exhausted",
        programme_digest,
        programme.revision,
        ranked,
        evaluated,
        evaluated < catalogue or route_budget_misses > 0,
        () if ranked else last,
        Coverage(
            catalogue,
            geometric,
            confirmed,
            catalogue - evaluated,
            tuple(sorted(rejects.items())),
            native_trials if programme.route_choices else None,
            route_budget_misses if programme.route_choices else None,
        ),
    )


def _order(option: Option) -> tuple[int, int, str]:
    return option.preference_loss, option.movement_mm2, option.id
