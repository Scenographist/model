"""Measured orthogonal design briefs. Coordinates and dimensions are integer millimetres."""

from dataclasses import dataclass

from ...errors import need

type Point = tuple[int, int]
type ViewPoint = tuple[int, int, int]

MAX_BLOCKS = 128
MAX_MOVABLE = 4
MAX_SITES = 8
MAX_LAYOUTS = 256


@dataclass(frozen=True, slots=True)
class Rectangle:
    left: int
    near: int
    right: int
    far: int

    def contains(self, other: "Rectangle") -> bool:
        return self.left <= other.left <= other.right <= self.right and self.near <= other.near <= other.far <= self.far

    def intersects(self, other: "Rectangle") -> bool:
        return self.left < other.right and other.left < self.right and self.near < other.far and other.near < self.far

    def outline(self) -> list[list[float]]:
        return [[x / 1000, z / 1000] for x, z in ((self.left, self.near), (self.right, self.near), (self.right, self.far), (self.left, self.far))]


@dataclass(frozen=True, slots=True)
class Block:
    id: str
    role: str
    start: Point
    width: int
    depth: int
    height: int
    locked: bool
    sites: tuple[Point, ...] = ()

    def footprint(self, at: Point) -> Rectangle:
        x, z = at
        return Rectangle(x - self.width // 2, z - self.depth // 2, x + self.width // 2, z + self.depth // 2)


@dataclass(frozen=True, slots=True)
class Opening:
    id: str
    x: int
    width: int | None
    clear_height: int | None
    width_bounds: Point | None = None
    height_bounds: Point | None = None

    @property
    def width_range(self) -> Point | None:
        return self.width_bounds if self.width_bounds is not None else (self.width, self.width) if self.width is not None else None

    @property
    def height_range(self) -> Point | None:
        return (
            self.height_bounds
            if self.height_bounds is not None
            else ((self.clear_height, self.clear_height) if self.clear_height is not None else None)
        )

    @property
    def usable_width(self) -> int | None:
        bounds = self.width_range
        return bounds[0] if bounds is not None else None


@dataclass(frozen=True, slots=True)
class Route:
    id: str
    opening: str
    near: int
    far: int
    radius: int
    clear_height: int


@dataclass(frozen=True, slots=True)
class RouteChoice:
    """A circulation requirement that one of these authored routes can satisfy."""

    id: str
    routes: tuple[str, ...]


@dataclass(frozen=True, slots=True)
class View:
    id: str
    eye: ViewPoint
    target: str
    target_height: int


@dataclass(frozen=True, slots=True)
class Nearby:
    first: str
    second: str
    max_mm: int


@dataclass(frozen=True, slots=True)
class Preference:
    target: str
    at: Point
    weight: int


@dataclass(frozen=True, slots=True)
class Zone:
    id: str
    object_id: str
    bounds: Rectangle


@dataclass(frozen=True, slots=True)
class Programme:
    scene: str
    revision: int
    measured: bool
    width: int
    depth: int
    ceiling: int
    divider: int
    wall: int
    blocks: tuple[Block, ...]
    openings: tuple[Opening, ...]
    routes: tuple[Route, ...]
    views: tuple[View, ...]
    nearby: tuple[Nearby, ...] = ()
    preferences: tuple[Preference, ...] = ()
    zones: tuple[Zone, ...] = ()
    shell_evidence: str | None = None
    route_choices: tuple[RouteChoice, ...] = ()
    ceiling_bounds: Point | None = None

    @property
    def ceiling_range(self) -> Point:
        return self.ceiling_bounds if self.ceiling_bounds is not None else (self.ceiling, self.ceiling)

    @property
    def floor(self) -> Rectangle:
        return Rectangle(0, 0, self.width, self.depth)

    def validate(self) -> None:
        ids = [block.id for block in self.blocks]
        doors = {door.id: door for door in self.openings}
        names = [
            *ids,
            *(door.id for door in self.openings),
            *(route.id for route in self.routes),
            *(view.id for view in self.views),
            *(zone.id for zone in self.zones),
            *(choice.id for choice in self.route_choices),
        ]
        need(all(names) and len(set(names)) == len(names), "BRIEF_REFUSED", "ids must be present and unique")
        need(all(not name.startswith("__layout/") for name in names), "BRIEF_REFUSED", "the shell namespace is reserved")
        need(0 <= self.revision < 2**53 and bool(self.scene), "BRIEF_REFUSED", "the scene or its revision is invalid")
        need(0 < self.wall < self.divider < self.depth - self.wall and self.wall * 2 < self.width, "BRIEF_REFUSED", "invalid shell")
        need(0 < self.ceiling and max(self.width, self.depth, self.ceiling) <= 100_000, "BRIEF_REFUSED", "invalid shell dimensions")
        low, high = self.ceiling_range
        need(
            type(low) is int and type(high) is int and 0 < low <= self.ceiling <= high <= 100_000,
            "BRIEF_REFUSED",
            "invalid surveyed ceiling interval",
        )
        need(
            1 <= len(self.blocks) <= MAX_BLOCKS and sum(not block.locked for block in self.blocks) <= MAX_MOVABLE,
            "LIMIT_REFUSED",
            "too many blocks or movable blocks",
        )
        need(
            len(self.openings) <= 16
            and len(self.routes) <= 16
            and len(self.views) <= 16
            and len(self.nearby) <= 32
            and len(self.preferences) <= 32
            and len(self.zones) <= 32,
            "LIMIT_REFUSED",
            "too many rules",
        )
        for block in self.blocks:
            need(
                bool(block.role) and 0 < block.width <= self.width and 0 < block.depth <= self.depth and 0 < block.height <= self.ceiling,
                "BRIEF_REFUSED",
                f"invalid dimensions for {block.id}",
            )
            need(
                block.width % 2 == block.depth % 2 == 0 and self.floor.contains(block.footprint(block.start)),
                "BRIEF_REFUSED",
                f"invalid starting footprint for {block.id}",
            )
            need(
                (not block.sites if block.locked else 0 < len(block.sites) <= MAX_SITES) and len(set(block.sites)) == len(block.sites),
                "BRIEF_REFUSED",
                f"invalid sites for {block.id}",
            )
        previous = self.wall
        for door in sorted(self.openings, key=lambda x: x.x):
            width = door.width or 0
            need(
                width >= 0 and width % 2 == 0 and previous < door.x - width // 2 and door.x + width // 2 < self.width - self.wall,
                "BRIEF_REFUSED",
                f"invalid opening {door.id}",
            )
            need(door.clear_height is None or 0 <= door.clear_height <= self.ceiling, "BRIEF_REFUSED", f"invalid opening height for {door.id}")
            for bounds, nominal in ((door.width_range, door.width), (door.height_range, door.clear_height)):
                if bounds is not None:
                    need(
                        all(type(value) is int for value in bounds) and nominal is not None and 0 <= bounds[0] <= nominal <= bounds[1] <= 100_000,
                        "BRIEF_REFUSED",
                        f"invalid measurement interval for {door.id}",
                    )
            previous = door.x + width // 2
        for route in self.routes:
            need(route.opening in doors and route.radius > 0 and route.clear_height > 0, "BRIEF_REFUSED", f"invalid route {route.id}")
            need(0 < route.near < self.divider < route.far < self.depth, "BRIEF_REFUSED", f"route {route.id} must cross the divider")
        route_ids = {route.id for route in self.routes}
        members = tuple(route for choice in self.route_choices for route in choice.routes)
        need(
            len(self.route_choices) <= len(self.routes) // 2
            and all(len(choice.routes) >= 2 for choice in self.route_choices)
            and len(members) == len(set(members))
            and set(members) <= route_ids,
            "BRIEF_REFUSED",
            "route choices need disjoint groups of at least two authored routes",
        )
        heights = {block.id: block.height for block in self.blocks}
        for view in self.views:
            x, y, z = view.eye
            need(
                view.target in heights
                and 0 <= view.target_height <= heights[view.target]
                and 0 < y < self.ceiling
                and 0 < x < self.width
                and 0 < z < self.depth,
                "BRIEF_REFUSED",
                f"invalid view {view.id}",
            )
        for rule in self.nearby:
            need(
                rule.first in ids and rule.second in ids and rule.first != rule.second and rule.max_mm > 0,
                "BRIEF_REFUSED",
                "invalid adjacency requirement",
            )
        for goal in self.preferences:
            need(goal.target in ids and 0 <= goal.weight <= 1_000, "BRIEF_REFUSED", "invalid placement preference")

        for zone in self.zones:
            zone_bounds = zone.bounds
            need(
                zone.object_id in ids
                and self.floor.contains(zone_bounds)
                and zone_bounds.left < zone_bounds.right
                and zone_bounds.near < zone_bounds.far,
                "BRIEF_REFUSED",
                f"invalid functional zone {zone.id}",
            )
