"""Conservative traversal over frozen, authored collision proxies."""

from collections import deque
from dataclasses import dataclass
from math import isfinite
from re import fullmatch

from scenographist_ml.errors import need

type Point = tuple[float, float]
MAX_COORDINATE_M = 10_000
MAX_CELLS = 128
MAX_STOPS = 512
MAX_PORTALS = 512
MAX_OBSTACLES = 64


@dataclass(frozen=True, kw_only=True)
class Scope:
    project: str
    take_digest: str
    revision: int
    expires_ms: int
    purpose: str = "walk-review"


@dataclass(frozen=True, kw_only=True)
class Body:
    radius_m: float
    height_m: float


@dataclass(frozen=True, kw_only=True)
class Bounds:
    low: Point
    high: Point


@dataclass(frozen=True, kw_only=True)
class Obstacle:
    footprint: Bounds
    bottom_m: float
    top_m: float


@dataclass(frozen=True, kw_only=True)
class Asset:
    digest: str
    size: int


@dataclass(frozen=True, kw_only=True)
class Cell:
    id: str
    floor: str
    y_m: float
    headroom_m: float
    walkable: Bounds
    hub: Point
    proxy: Asset | None
    detail: Asset | None = None
    obstacles: tuple[Obstacle, ...] = ()


@dataclass(frozen=True, kw_only=True)
class Portal:
    id: str
    cells: tuple[str, str]
    width_m: float
    height_m: float
    position: Point
    open: bool = True


@dataclass(frozen=True, kw_only=True)
class Stop:
    id: str
    work: str
    cell: str
    position: Point
    label: str
    caption: str
    alternate: str | None = None


@dataclass(frozen=True, kw_only=True)
class World:
    scope: Scope
    cells: tuple[Cell, ...]
    portals: tuple[Portal, ...]
    stops: tuple[Stop, ...]
    spawn: str
    version: str = "scenographist.traversal/1"
    frame: str = "y-up/metres"


@dataclass(frozen=True, kw_only=True)
class StopRoute:
    stop: Stop
    cells: tuple[str, ...] | None


@dataclass(frozen=True, kw_only=True)
class Traversal:
    scope: Scope
    spawn: Stop
    cells: tuple[Cell, ...]
    stops: tuple[StopRoute, ...]
    portal_refusals: tuple[tuple[str, str], ...]
    links: frozenset[tuple[str, str]]


def _coordinate(point: Point) -> bool:
    return len(point) == 2 and all(isfinite(x) and abs(x) <= MAX_COORDINATE_M for x in point)


def _bounds(bounds: Bounds) -> bool:
    return _coordinate(bounds.low) and _coordinate(bounds.high) and all(a < b for a, b in zip(bounds.low, bounds.high, strict=True))


def _inside(point: Point, bounds: Bounds, radius: float) -> bool:
    return all(a + radius <= x <= b - radius for x, a, b in zip(point, bounds.low, bounds.high, strict=True))


def _intersects(start: Point, end: Point, footprint: Bounds, radius: float) -> bool:
    """Closed slab test of a swept square enclosing the declared body radius."""
    first, last = 0.0, 1.0
    for a, b, near, far in zip(start, end, footprint.low, footprint.high, strict=True):
        low, high = near - radius, far + radius
        if a == b:
            if not low <= a <= high:
                return False
            continue
        entry, exit_ = sorted(((low - a) / (b - a), (high - a) / (b - a)))
        first, last = max(entry, first), min(exit_, last)
        if first > last:
            return False
    return True


def _clear(cell: Cell, start: Point, end: Point, body: Body) -> bool:
    return all(
        obstacle.bottom_m > cell.y_m + body.height_m or obstacle.top_m < cell.y_m or not _intersects(start, end, obstacle.footprint, body.radius_m)
        for obstacle in cell.obstacles
    )


def _usable(cell: Cell, body: Body) -> bool:
    return (
        cell.proxy is not None
        and cell.headroom_m >= body.height_m
        and _inside(cell.hub, cell.walkable, body.radius_m)
        and _clear(cell, cell.hub, cell.hub, body)
    )


def _boundary(a: Bounds, b: Bounds, at: Point) -> tuple[int, int] | None:
    for axis in (0, 1):
        if a.high[axis] == b.low[axis] == at[axis]:
            return axis, 1
        if a.low[axis] == b.high[axis] == at[axis]:
            return axis, -1
    return None


def _portal_problem(portal: Portal, a: Cell, b: Cell, body: Body) -> str | None:
    if not portal.open:
        return "door closed"
    if not _usable(a, body) or not _usable(b, body):
        return "proxy or usable floor unavailable"
    if (a.floor, a.y_m) != (b.floor, b.y_m):
        return "unverified floor transition"
    radius = body.radius_m
    if portal.width_m < 2 * radius or portal.height_m < body.height_m:
        return "opening too small"
    boundary = _boundary(a.walkable, b.walkable, portal.position)
    if boundary is None:
        return "opening is not on a shared edge"
    axis, direction = boundary
    side = 1 - axis
    centre = portal.position[side]
    low = max(a.walkable.low[side], b.walkable.low[side])
    high = min(a.walkable.high[side], b.walkable.high[side])
    if not low <= centre - portal.width_m / 2 < centre + portal.width_m / 2 <= high:
        return "opening exceeds shared edge"
    x, z = portal.position
    offset = direction * radius
    before, after = ((x - offset, z), (x + offset, z)) if axis == 0 else ((x, z - offset), (x, z + offset))
    if not _inside(before, a.walkable, radius) or not _inside(after, b.walkable, radius):
        return "opening has no usable landing"
    if not (_clear(a, a.hub, before, body) and _clear(b, b.hub, after, body) and _clear(a, before, after, body) and _clear(b, before, after, body)):
        return "swept body intersects obstacle"
    return None


def _asset_valid(asset: Asset) -> bool:
    return fullmatch(r"[a-f0-9]{64}", asset.digest) is not None and 0 < asset.size <= 64 * 1024 * 1024


def _validate(world: World, body: Body) -> None:
    scope = world.scope
    need(world.version == "scenographist.traversal/1" and world.frame == "y-up/metres", "FRAME", "expected a metric Y-up frozen map")
    need(
        scope.purpose == "walk-review"
        and scope.project
        and scope.revision >= 0
        and scope.expires_ms > 0
        and fullmatch(r"[a-f0-9]{64}", scope.take_digest),
        "SCOPE",
        "a frozen walk-review scope is required",
    )
    need(0 < body.radius_m <= 2 and 0 < body.height_m <= 4, "BODY", "declare visitor proxy dimensions")
    need(
        1 <= len(world.cells) <= MAX_CELLS and 1 <= len(world.stops) <= MAX_STOPS and len(world.portals) <= MAX_PORTALS,
        "BUDGET",
        "traversal graph exceeds its budget",
    )
    for objects in (world.cells, world.stops, world.portals):
        need(len({x.id for x in objects}) == len(objects) and all(x.id for x in objects), "IDENTITY", "duplicate or empty identity")
    for cell in world.cells:
        need(
            cell.floor and abs(cell.y_m) <= MAX_COORDINATE_M and 0 < cell.headroom_m <= 100 and _coordinate(cell.hub) and _bounds(cell.walkable),
            "CELL",
            f"invalid bounds or frame for {cell.id}",
        )
        need(len(cell.obstacles) <= MAX_OBSTACLES, "BUDGET", f"too many proxy obstacles in {cell.id}")
        for obstacle in cell.obstacles:
            need(
                _bounds(obstacle.footprint) and -MAX_COORDINATE_M <= obstacle.bottom_m < obstacle.top_m <= MAX_COORDINATE_M,
                "PROXY",
                f"invalid obstacle in {cell.id}",
            )
        need(all(_asset_valid(a) for a in (cell.proxy, cell.detail) if a is not None), "ASSET", f"invalid cell asset for {cell.id}")


def compile_traversal(world: World, body: Body) -> Traversal:
    """Route through declared portals and hubs; report all missing physical stops."""
    _validate(world, body)
    cells = {c.id: c for c in world.cells}
    stops = {s.id: s for s in world.stops}
    edges: dict[str, list[str]] = {cell: [] for cell in cells}
    rejected = []
    for portal in world.portals:
        need(
            len(portal.cells) == 2
            and len(set(portal.cells)) == 2
            and all(c in cells for c in portal.cells)
            and _coordinate(portal.position)
            and 0 < portal.width_m <= 100
            and 0 < portal.height_m <= 100,
            "PORTAL",
            f"invalid portal {portal.id}",
        )
        a, b = (cells[c] for c in portal.cells)
        reason = _portal_problem(portal, a, b, body)
        if reason is None:
            edges[a.id].append(b.id)
            edges[b.id].append(a.id)
        else:
            rejected.append((portal.id, reason))

    usable = set()
    for stop in world.stops:
        need(
            stop.cell in cells and stop.label.strip() and stop.caption.strip() and stop.work and _coordinate(stop.position),
            "STOP",
            f"stop {stop.id} has no usable identity, position or text",
        )
        cell = cells[stop.cell]
        if _usable(cell, body) and _inside(stop.position, cell.walkable, body.radius_m) and _clear(cell, cell.hub, stop.position, body):
            usable.add(stop.id)
    need(world.spawn in usable, "SPAWN", "spawn lacks verified collision clearance")
    spawn = stops[world.spawn]
    paths: dict[str, tuple[str, ...]] = {spawn.cell: (spawn.cell,)}
    queue = deque([spawn.cell])
    while queue:
        previous = queue.popleft()
        for cell_id in sorted(edges[previous]):
            if cell_id not in paths:
                paths[cell_id] = (*paths[previous], cell_id)
                queue.append(cell_id)
    routes = tuple(StopRoute(stop=s, cells=paths.get(s.cell) if s.id in usable else None) for s in world.stops)
    need(
        all(r.cells is not None or (r.stop.alternate and r.stop.alternate.strip()) for r in routes),
        "ALTERNATE",
        "each unreachable stop requires an explicit plan alternative",
    )
    links = frozenset((a, b) for a, neighbours in edges.items() for b in neighbours)
    return Traversal(scope=world.scope, spawn=spawn, cells=world.cells, stops=routes, portal_refusals=tuple(rejected), links=links)
