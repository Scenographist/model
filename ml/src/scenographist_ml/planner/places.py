"""Places for what the layout solver has no word for: a height, an object that has to hide something, stops that move together.

A draft is a guess at a good place, worked out from the numbers of the task: a wished distance, a wished height, the line
between two objects, the order of a route. No number comes from anywhere else. A draft has no standing of its own: the hard
checks judge every one, only what they allow is ranked, and the solver looks at the finished room.
"""

import itertools
import math
from collections.abc import Callable, Iterator, Mapping, Sequence
from dataclasses import dataclass

from ..data.candidates import Candidate, make
from ..data.features import wish_misses
from ..data.scene import Constraint, Op, SceneObject, box, eye
from ..data.schema import Task, judge
from .layout import Slide

#: Most drafts that are judged for one question, and most that are ranked.
TRIED, KEPT = 600, 24
#: Directions around an object, and steps along a line.
AROUND, ALONG = 24, 16
type Spot = tuple[float, float]


@dataclass(frozen=True, slots=True)
class Drafts:
    kept: tuple[Candidate, ...]
    tried: int


def _allows(slide: Slide, o: SceneObject, op: Op) -> bool:
    """Of the place as it will be proposed, so after rounding."""
    assert isinstance(op.value, tuple)  # noqa: S101 - a move has a place
    x, _, z = op.value
    if math.hypot(x - o.position[0], z - o.position[2]) > slide.metres + 1e-9:
        return False
    if slide.area is None:
        return True
    # All of it, as it is turned, and not only its middle. The solver reads an area the same way.
    (low, high), (left, back, right, front), near = box(o), slide.area, 1e-9
    dx, dz = x - o.position[0], z - o.position[2]
    return left - near <= low[0] + dx and high[0] + dx <= right + near and back - near <= low[2] + dz and high[2] + dz <= front + near


def _rings(task: Task, i: str, slides: Mapping[str, Slide]) -> list[tuple[Spot, float]]:
    """Centre and radius of each wished distance to something that stays."""
    by, out = task.scene.by_id(), []
    for w in task.objectives:
        if w.kind == "distance" and i in w.refs:
            other = w.refs[1] if w.refs[0] == i else w.refs[0]
            if other != i and other not in slides:
                p = by[other].position
                out.append(((p[0], p[2]), float(w.value)))
    return out


def _crossings(a: tuple[Spot, float], b: tuple[Spot, float]) -> Iterator[Spot]:
    (ax, az), r = a
    (bx, bz), q = b
    d = math.hypot(bx - ax, bz - az)
    if d < 1e-9 or d > r + q or d < abs(r - q):
        return
    along = (d * d + r * r - q * q) / (2 * d)
    side = math.sqrt(max(0.0, r * r - along * along))
    ux, uz = (bx - ax) / d, (bz - az) / d
    for s in (side, -side):
        yield ax + along * ux - s * uz, az + along * uz + s * ux


def _on_line(a: Spot, b: Spot, ring: tuple[Spot, float]) -> Iterator[Spot]:
    """Where the line from `a` to `b` has the wished distance."""
    (cx, cz), r = ring
    dx, dz, fx, fz = b[0] - a[0], b[1] - a[1], a[0] - cx, a[1] - cz
    k, half = dx * dx + dz * dz, fx * dx + fz * dz
    under = half * half - k * (fx * fx + fz * fz - r * r)
    if k > 0 and under >= 0:
        for t in ((-half - math.sqrt(under)) / k, (-half + math.sqrt(under)) / k):
            if 0 < t < 1:
                yield a[0] + t * dx, a[1] + t * dz


def _spots(task: Task, i: str, slides: Mapping[str, Slide]) -> Iterator[Spot]:
    """Good guesses first."""
    by, rings = task.scene.by_id(), _rings(task, i, slides)
    here = (by[i].position[0], by[i].position[2])
    yield here
    for one, two in itertools.combinations(rings, 2):
        yield from _crossings(one, two)
    for c in task.constraints:
        if c.kind == "hidden" and i not in c.objects and not {*c.objects} & {*slides}:
            a, b = (eye(by[k]) for k in c.objects)
            start, end = (a[0], a[2]), (b[0], b[2])
            for ring in rings:
                yield from _on_line(start, end, ring)
            line = [(start[0] + (end[0] - start[0]) * n / ALONG, start[1] + (end[1] - start[1]) * n / ALONG) for n in range(1, ALONG)]
            yield from line
            # A wide object hides also when its middle is beside the line, and that may be a shorter way.
            for x, z in line:
                far = math.hypot(here[0] - x, here[1] - z)
                # As far towards the line as is allowed, a millimetre less for the rounding.
                reach = [far - slides[i].metres + 0.001] if far > slides[i].metres else [0.3, 0.6, 0.9]
                yield from ((x + (here[0] - x) * s / far, z + (here[1] - z) * s / far) for s in reach if s < far)
    for (x, z), r in rings:
        # The nearest place at that distance, then all around.
        first = math.atan2(here[1] - z, here[0] - x)
        for n in range(AROUND):
            turn = first + 2 * math.pi * n / AROUND
            yield x + r * math.cos(turn), z + r * math.sin(turn)


def _orders(task: Task, c: Constraint, slides: Mapping[str, Slide]) -> Iterator[dict[str, Spot]]:
    """Stops moved to the left or right, together, until they stand in their order. Smaller moves come first."""
    by, movers = task.scene.by_id(), [i for i in c.objects if i in slides]
    steps = [[by[i].position[0] + slides[i].metres * n / 6 for n in range(-6, 7)] for i in movers]
    found = []
    for xs in itertools.product(*steps):
        at = dict(zip(movers, xs, strict=True))
        line = [at.get(i, by[i].position[0]) for i in c.objects]
        if all(a < b for a, b in itertools.pairwise(line)):
            found.append((sum(abs(x - by[i].position[0]) for i, x in at.items()), tuple(at.items())))
    found.sort()
    for _, places in found:
        yield {i: (x, by[i].position[2]) for i, x in places if x != by[i].position[0]}


def _drafts(task: Task, slides: Mapping[str, Slide]) -> Iterator[Candidate]:
    by = task.scene.by_id()

    def move(i: str, spot: Spot, y: float) -> Op:
        return Op("move", i, (round(spot[0], 3), round(y, 4), round(spot[1], 3)))

    for i, slide in slides.items():
        y = by[i].position[1]
        heights = [float(w.value) for w in task.objectives if w.kind == "height" and w.refs[0] == i]
        heights = [h for h in heights if slide.lift and slide.lift[0] <= h <= slide.lift[1]] + [y]
        for spot, h in itertools.product(_spots(task, i, slides), heights):
            op = move(i, spot, h)
            if op.value != by[i].position and _allows(slide, by[i], op):
                yield make([op])
    for c in task.constraints:
        if c.kind == "route-order" and any(i in slides for i in c.objects) and all(i in by for i in c.objects):
            for places in _orders(task, c, slides):
                ops = [move(i, spot, by[i].position[1]) for i, spot in places.items()]
                if ops and all(_allows(slides[o.target], by[o.target], o) for o in ops):
                    yield make(ops)


def draft(task: Task, slides: Mapping[str, Slide], check: Callable[[], None]) -> Drafts:
    """The allowed drafts that meet the wishes best. None when nothing is better than leaving the room as it is."""
    seen: dict[str, Candidate] = {}
    ranked: list[tuple[float, int, Candidate]] = []
    for c in _drafts(task, slides):
        if c.id in seen:
            continue
        if len(seen) == TRIED:
            break
        seen[c.id] = c
        check()
        if judge(task, c).feasible:
            ranked.append((round(sum(wish_misses(task, c)), 6), len(c.ops), c))
    stay = make(())
    if judge(task, stay).feasible:
        now = sum(wish_misses(task, stay))
        ranked = [r for r in ranked if r[0] < now - 1e-6]
    # Among equals the first guess is the nearest.
    ranked.sort(key=lambda r: r[:2])
    return Drafts(_apart([c for *_, c in ranked]), len(seen))


def _apart(found: Sequence[Candidate]) -> tuple[Candidate, ...]:
    """Without places that differ by less than a hand's width from a better one."""
    out: list[tuple[Candidate, dict[str, tuple[float, ...]]]] = []
    for c in found:
        at: dict[str, tuple[float, ...]] = {o.target: o.value for o in c.ops if isinstance(o.value, tuple)}
        if not any(set(at) == set(other) and all(math.dist(at[i], other[i]) < 0.1 for i in at) for _, other in out):
            out.append((c, at))
        if len(out) == KEPT:
            break
    return tuple(c for c, _ in out)
