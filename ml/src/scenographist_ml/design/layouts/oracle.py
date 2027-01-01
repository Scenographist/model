"""An exact, independent check for the rectangular design subset."""

from collections.abc import Mapping
from dataclasses import dataclass
from fractions import Fraction
from itertools import combinations

from .programme import Opening, Point, Programme, Rectangle, Route, ViewPoint


@dataclass(frozen=True, slots=True)
class Witness:
    rule: str
    ids: tuple[str, ...]
    required_mm: int | None = None
    measured_mm: int | None = None


def _route_clearance(programme: Programme, route: Route, door: Opening) -> tuple[Witness, ...]:
    failures = []
    width, height = door.width_range, door.height_range
    diameter = 2 * route.radius
    if width is not None and width[1] < diameter:
        failures.append(Witness("opening-too-narrow", (route.id, door.id), diameter, width[1]))
    elif width is None or width[0] <= diameter:
        failures.append(Witness("opening-undecided", (route.id, door.id), diameter, width[0] if width else None))
    if height is not None and height[1] < route.clear_height:
        failures.append(Witness("opening-too-low", (route.id, door.id), route.clear_height, height[1]))
    elif height is None or height[0] <= route.clear_height:
        failures.append(Witness("opening-height-undecided", (route.id, door.id), route.clear_height, height[0] if height else None))
    low, high = programme.ceiling_range
    if high < route.clear_height:
        failures.append(Witness("ceiling-too-low", (route.id,), route.clear_height, high))
    elif low < route.clear_height:
        failures.append(Witness("ceiling-undecided", (route.id,), route.clear_height, low))
    return tuple(failures)


_PROOFS = frozenset({"opening-too-narrow", "opening-too-low", "ceiling-too-low"})


def clearance_paths(programme: Programme) -> dict[str, tuple[Witness, ...]]:
    doors = {door.id: door for door in programme.openings}
    return {r.id: _route_clearance(programme, r, doors[r.opening]) for r in programme.routes}


def required_routes(programme: Programme) -> tuple[str, ...]:
    members = {id_ for choice in programme.route_choices for id_ in choice.routes}
    return tuple(r.id for r in programme.routes if r.id not in members)


def shell_refusals(programme: Programme) -> tuple[Witness, ...]:
    """A fixed conflict must precede every alternative before it can rule out a route choice."""
    by_route = clearance_paths(programme)
    proved = {id_: tuple(w for w in failures if w.rule in _PROOFS) for id_, failures in by_route.items()}
    result = [w for id_ in required_routes(programme) for w in proved[id_]]
    for choice in programme.route_choices:
        if all(proved[id_] for id_ in choice.routes):
            result.append(Witness("no-route-choice-fits", (choice.id, *choice.routes)))
            result.extend(w for id_ in choice.routes for w in proved[id_])
    return tuple(result)


def unknown_clearances(programme: Programme) -> tuple[Witness, ...]:
    by_route = clearance_paths(programme)
    result = [w for id_ in required_routes(programme) for w in by_route[id_] if w.rule not in _PROOFS]
    for choice in programme.route_choices:
        if all(by_route[id_] for id_ in choice.routes) and not all(any(w.rule in _PROOFS for w in by_route[id_]) for id_ in choice.routes):
            result.append(Witness("route-choice-undecided", (choice.id, *choice.routes)))
            result.extend(w for id_ in choice.routes for w in by_route[id_])
    low, _ = programme.ceiling_range
    result.extend(Witness("block-headroom-undecided", (b.id,), b.height, low) for b in programme.blocks if b.height > low)
    result.extend(Witness("view-headroom-undecided", (v.id,), v.eye[1], low) for v in programme.views if v.eye[1] > low)
    return tuple(result)


def _intercepts(start: ViewPoint, end: ViewPoint, q: Rectangle, top: int) -> bool:
    first, last = Fraction(0), Fraction(1)
    for a, b, low, high in zip(start, end, (q.left, 0, q.near), (q.right, top, q.far), strict=True):
        change = b - a
        if change == 0:
            if not low <= a <= high:
                return False
            continue
        u, v = sorted((Fraction(low - a, change), Fraction(high - a, change)))
        first, last = max(first, u), min(last, v)
        if first > last:
            return False
    return first <= last


def _through_divider(programme: Programme, start: ViewPoint, end: ViewPoint) -> bool:
    low, high = programme.divider - programme.wall // 2, programme.divider + programme.wall // 2
    az, bz = start[2], end[2]
    if max(az, bz) < low or min(az, bz) > high:
        return True
    if az == bz:
        return False
    cuts = (max(low, min(az, bz)), min(high, max(az, bz)))
    at = [tuple(start[k] + Fraction((end[k] - start[k]) * (z - az), bz - az) for k in (0, 1)) for z in cuts]
    for door in programme.openings:
        width, height = door.width_range, door.height_range
        if width and height and all(abs(x - door.x) * 2 < width[0] and 0 < y < height[0] for x, y in at):
            return True
    return False


def squared_distance(a: Point, b: Point) -> int:
    return (a[0] - b[0]) ** 2 + (a[1] - b[1]) ** 2


def _route_obstructions(
    programme: Programme,
    boxes: Mapping[str, Rectangle],
    inner: Rectangle,
) -> dict[str, tuple[Witness, ...]]:
    doors = {door.id: door for door in programme.openings}
    result = clearance_paths(programme)
    for route in programme.routes:
        door = doors[route.opening]
        swept = Rectangle(door.x - route.radius, route.near - route.radius, door.x + route.radius, route.far + route.radius)
        blocked = () if inner.contains(swept) else (Witness("route-bounds", (route.id,)),)
        collisions = tuple(Witness("route-obstruction", (route.id, id_)) for id_, box in boxes.items() if swept.intersects(box))
        result[route.id] += blocked + collisions
    return result


def inspect(programme: Programme, positions: Mapping[str, Point]) -> tuple[tuple[Witness, ...], tuple[tuple[str, ...], ...]]:
    blocks = {b.id: b for b in programme.blocks}
    if positions.keys() != blocks.keys():
        return (Witness("object-set", tuple(sorted(positions.keys() ^ blocks.keys()))),), ()
    inner = Rectangle(programme.wall, programme.wall, programme.width - programme.wall, programme.depth - programme.wall)
    boxes = {id_: block.footprint(positions[id_]) for id_, block in blocks.items()}
    failures = [*shell_refusals(programme), *unknown_clearances(programme)]
    for id_, box in boxes.items():
        if blocks[id_].locked and positions[id_] != blocks[id_].start:
            failures.append(Witness("locked", (id_,)))
        if not inner.contains(box):
            failures.append(Witness("bounds", (id_,)))
        if box.near < programme.divider + programme.wall // 2 and box.far > programme.divider - programme.wall // 2:
            failures.append(Witness("divider-clear", (id_,)))
    for (a, first), (b, second) in combinations(boxes.items(), 2):
        if first.intersects(second):
            failures.append(Witness("overlap", (a, b)))
    routes = _route_obstructions(programme, boxes, inner)
    failures.extend(w for id_ in required_routes(programme) for w in routes[id_] if w.rule in ("route-bounds", "route-obstruction"))
    available = []
    for choice in programme.route_choices:
        clear = tuple(id_ for id_ in choice.routes if not routes[id_])
        if not clear:
            definite = _PROOFS | {"route-bounds", "route-obstruction"}
            undecided = any(all(w.rule not in definite for w in routes[id_]) for id_ in choice.routes)
            choice_rule = "route-choice-undecided" if undecided else "route-choice-blocked"
            failures.append(Witness(choice_rule, (choice.id, *choice.routes)))
            failures.extend(w for id_ in choice.routes for w in routes[id_])
        available.append(clear)
    for view in programme.views:
        x, z = positions[view.target]
        target = (x, view.target_height, z)
        if not _through_divider(programme, view.eye, target):
            failures.append(Witness("occlusion", (view.id, "divider")))
        for id_, box in boxes.items():
            if id_ != view.target and _intercepts(view.eye, target, box, blocks[id_].height):
                failures.append(Witness("occlusion", (view.id, id_)))
    for zone in programme.zones:
        if not zone.bounds.contains(boxes[zone.object_id]):
            failures.append(Witness("functional-zone", (zone.id, zone.object_id)))
    for rule in programme.nearby:
        if squared_distance(positions[rule.first], positions[rule.second]) > rule.max_mm**2:
            failures.append(Witness("adjacency", (rule.first, rule.second), rule.max_mm))
    return tuple(failures), tuple(available)


def check(programme: Programme, positions: Mapping[str, Point]) -> tuple[Witness, ...]:
    return inspect(programme, positions)[0]
