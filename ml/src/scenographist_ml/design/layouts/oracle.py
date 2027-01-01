"""An exact, independent check for the rectangular design subset."""

from collections.abc import Mapping
from dataclasses import dataclass
from fractions import Fraction
from itertools import combinations

from .programme import Point, Programme, Rectangle, ViewPoint


@dataclass(frozen=True, slots=True)
class Witness:
    rule: str
    ids: tuple[str, ...]
    required_mm: int | None = None
    measured_mm: int | None = None


def shell_refusals(programme: Programme) -> tuple[Witness, ...]:
    """Only a fixed shell fact may prove infeasibility in this design slice."""
    doors = {door.id: door for door in programme.openings}
    failures: list[Witness] = []
    for route in programme.routes:
        door = doors[route.opening]
        width, height = door.width_range, door.height_range
        if width is not None and width[1] < 2 * route.radius:
            failures.append(Witness("opening-too-narrow", (route.id, route.opening), 2 * route.radius, width[1]))
        if height is not None and height[1] < route.clear_height:
            failures.append(Witness("opening-too-low", (route.id, route.opening), route.clear_height, height[1]))
        if programme.ceiling < route.clear_height:
            failures.append(Witness("ceiling-too-low", (route.id,), route.clear_height, programme.ceiling))
    return tuple(failures)


def unknown_clearances(programme: Programme) -> tuple[Witness, ...]:
    doors = {door.id: door for door in programme.openings}
    failures = []
    for route in programme.routes:
        door = doors[route.opening]
        width, height = door.width_range, door.height_range
        if width is None or width[0] <= 2 * route.radius <= width[1]:
            failures.append(Witness("opening-undecided", (route.id, door.id), 2 * route.radius, width[0] if width else None))
        if height is None or height[0] <= route.clear_height <= height[1]:
            failures.append(Witness("opening-height-undecided", (route.id, door.id), route.clear_height, height[0] if height else None))
    return tuple(failures)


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


def check(programme: Programme, positions: Mapping[str, Point]) -> tuple[Witness, ...]:
    blocks, doors = {b.id: b for b in programme.blocks}, {d.id: d for d in programme.openings}
    if positions.keys() != blocks.keys():
        return (Witness("object-set", tuple(sorted(positions.keys() ^ blocks.keys()))),)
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
    for route in programme.routes:
        door = doors[route.opening]
        swept = Rectangle(door.x - route.radius, route.near - route.radius, door.x + route.radius, route.far + route.radius)
        if not inner.contains(swept):
            failures.append(Witness("route-bounds", (route.id,)))
        failures.extend(Witness("route-obstruction", (route.id, id_)) for id_, box in boxes.items() if swept.intersects(box))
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
    return tuple(failures)
