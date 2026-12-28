"""Small original rooms with several dependent steps, for development. The held-out ones are in `heldout.py`.

Every number is drawn from a seed. A template doesn't say whether its task can be solved: `truth.explore` finds that out.
"""

import functools
from collections import Counter
from collections.abc import Callable, Iterator, Mapping, Sequence
from dataclasses import asdict, dataclass, field
from typing import Any

from ...canonical import Json
from ...data.candidates import Candidate, make
from ...data.generate import Dice
from ...data.scene import TICKS_PER_SECOND, Constraint, Op, Scene, SceneObject, Vec, read_object
from ...data.schema import Objective, Task, Timing
from ...errors import need
from ...evaluation.request_plan import read_scenes
from .problem import Ask, Generator, Problem, Step, normal, problem_digest
from .truth import Truth, explore

type Spot = tuple[float, float]
type Template = Callable[[Dice], "Room"]
DOCUMENT = "d" * 64


@dataclass(slots=True)
class Room:
    """Collects a problem. Every object of a step may move, and nothing else."""

    discipline: str
    bounds: Vec
    objects: list[SceneObject] = field(default_factory=list)
    rules: list[Constraint] = field(default_factory=list)
    wishes: list[Objective] = field(default_factory=list)
    timing: Timing = field(default_factory=lambda: Timing(60 * TICKS_PER_SECOND, {}))
    offered: dict[str, Candidate] = field(default_factory=dict)
    steps: list[Step] = field(default_factory=list)
    movers: set[str] = field(default_factory=set)
    generators: dict[str, Generator] = field(default_factory=dict)

    def add(self, i: str, at: Spot, size: Vec, kind: str = "box", *, lift: float = 0.0, locked: bool = False) -> str:
        """`size` is width, depth, height."""
        group = {"camera": "cameras", "figure": "people"}.get(kind, "set")
        self.objects.append(
            SceneObject(i, None, i, group, "", kind, {}, (at[0], round(lift + size[2] / 2, 3), at[1]), size, (0, 0, 0), locked=locked)
        )
        return i

    def move(self, i: str, spot: Spot) -> Op:
        y = next(o.position[1] for o in self.objects if o.id == i)
        return Op("move", i, (round(spot[0], 2), y, round(spot[1], 2)))

    def place(self, i: str, spots: Sequence[Spot], needs: Sequence[str] = (), rules: Sequence[Constraint] = ()) -> None:
        """A step that puts one object on one of these spots."""
        self._offer(f"place-{i}", [make([self.move(i, s)]) for s in spots], needs, rules)
        self.movers.add(i)

    def time(self, cue: str, seconds: Sequence[float], needs: Sequence[str] = (), rules: Sequence[Constraint] = ()) -> None:
        self._offer(f"time-{cue}", [make((), {cue: ticks(s)}) for s in seconds], needs, rules)

    def _offer(self, step: str, edits: Sequence[Candidate], needs: Sequence[str], rules: Sequence[Constraint]) -> None:
        self.offered |= {c.id: c for c in edits}
        self.steps.append(Step(step, tuple(needs), tuple(c.id for c in edits), rules=tuple(rules)))

    def follow(self, i: str, other: str, offsets: Sequence[Spot], rules: Sequence[Constraint] = ()) -> None:
        """A step that puts one object beside another one, wherever that stands by then."""

        def beside(ask: Ask) -> list[Candidate]:
            shown: Any = ask("scene.object", {"id": other})
            at = shown["object"]["position"]
            return [make([self.move(i, (at["x"] + dx, at["z"] + dz))]) for dx, dz in offsets]

        self.generators[f"beside-{other}"] = beside
        self.steps.append(Step(f"place-{i}", (f"place-{other}",), generator=f"beside-{other}", rules=tuple(rules)))
        self.movers.add(i)

    def apart(self, names: Sequence[str], metres: float) -> list[Constraint]:
        return [Constraint("min-clearance", (a, b), metres) for n, a in enumerate(names) for b in names[n + 1 :]]

    def problem(self, name: str) -> Problem:
        task = Task(Scene(name, 1, self.discipline, self.bounds, tuple(self.objects)), f"Arrange {name}", tuple(self.rules), tuple(self.wishes),
                    self.timing, tuple(self.offered.values()))  # fmt: skip
        return Problem("planner-search", task, DOCUMENT, 0, tuple(self.steps), {i: frozenset({"position"}) for i in self.movers},
                       frozenset(self.timing.cues), self.generators)  # fmt: skip


def ticks(seconds: float) -> int:
    return round(seconds * TICKS_PER_SECOND)


def distance(a: str, b: str, metres: float) -> Objective:
    return Objective("distance", (a, b), metres)


@functools.cache
def _forest() -> tuple[Vec, tuple[SceneObject, ...]]:
    """The treasure hunt of the request evaluation (#295), as this package reads a scene."""
    s = read_scenes()["forest"]
    keys = SceneObject("i", None, "n", "set", "", "box", {}, (0, 0, 0), (1, 1, 1), (0, 0, 0)).to_json().keys()
    return (s.bounds["width"], s.bounds["depth"], s.bounds["height"]), tuple(read_object({k: o[k] for k in keys}) for o in s.objects.values())


def forest() -> Room:
    bounds, objects = _forest()
    return Room("stage", bounds, list(objects), timing=Timing(ticks(30), {"cue-clue": ticks(4), "cue-goal": ticks(20)}))


def hidden_clue(d: Dice) -> Room:
    """The clue gets another place in the south, and the boulder has to hide it from the entry again."""
    r = forest()
    far = d.between(8.2, 9.6)
    r.place("clue-stone", [(d.between(-2, 3), d.between(4, 8.5)) for _ in range(4)])
    r.follow("boulder", "clue-stone", [(-d.between(1.6, 2.6), -d.between(0.2, 1.8)) for _ in range(4)],
             [Constraint("hidden", ("cam-entry", "clue-stone"))])  # fmt: skip
    r.place("sign-1", [(d.between(-8, -3), d.between(4, 8)) for _ in range(4)], (), r.apart(["sign-1", "boulder"], d.between(0.9, 2.4)))
    r.time("cue-clue", [d.between(5, 16) for _ in range(3)], (), [Constraint("cue-gap", ("cue-clue", "cue-goal"), None, ticks(d.between(6, 14)))])
    r.wishes = [distance("clue-stone", "goal-chest", far), distance("sign-1", "boulder", 2.0), Objective("cue", ("cue-clue",), ticks(12))]
    return r


def plinths(d: Dice) -> Room:
    """Four plinths leave the wall for the middle of the room. The best spots are close to each other."""
    r = Room("interior", (12, 9, 4))
    r.add("entrance", (0, 4.4), (1.8, 0.2, 2.1), "opening", locked=True)
    r.add("painting", (0, -4.3), (2.4, 0.1, 1.6), locked=True, lift=1)
    names = [r.add(f"plinth-{n}", (-4.5 + 3 * n, -3.4), (0.6, 0.6, 1.1)) for n in range(4)]
    spots = [(d.between(-3.5, 3.5), d.between(-1.5, 3.2)) for _ in range(7)]
    gap = d.between(0.5, 1.3)
    r.rules = r.apart(names, gap) + [Constraint("min-clearance", ("entrance", i), 1.0) for i in names]
    for n, i in enumerate(names):
        r.place(i, [spots[(n + k * d.whole(1, 2)) % 7] for k in range(4)])
    r.wishes = [distance(i, "painting", d.between(3.5, 5.5)) for i in names]
    return r


def office(d: Dice) -> Room:
    """A partition comes first, a desk stands beside it, and the table and the shelf share what is left."""
    r = Room("architecture", (9, 7, 3))
    r.add("door", (-4.4, 2.0), (0.2, 1.0, 2.1), "opening", locked=True)
    r.add("column", (1.2, 0.4), (0.4, 0.4, 3), "column", locked=True)
    r.add("partition", (4.2, 0), (0.1, 2.4, 1.6), "wall")
    for i, at in (("desk", (3.0, -2.8)), ("table", (-3.0, -2.8)), ("shelf", (0.0, -3.2))):
        r.add(i, at, (1.6, 0.8, 0.75) if i != "shelf" else (1.2, 0.4, 1.8))
    r.rules = [Constraint("min-clearance", ("door", i), 1.2) for i in ("desk", "table", "shelf", "partition")]
    gap = d.between(0.7, 1.3)
    r.place("partition", [(d.between(-2, 3), d.between(-1.5, 1.8)) for _ in range(4)])
    r.follow("desk", "partition", [(s * d.between(1.2, 1.6), d.between(-0.8, 0.8)) for s in (-1, 1)], r.apart(["desk", "column"], 0.6))
    r.place("table", [(d.between(-2.5, 3), d.between(0, 2.6)) for _ in range(4)], ["place-partition"], r.apart(["table", "desk"], gap))
    r.place("shelf", [(d.between(-3, 3.5), d.whole(0, 1) * 5.9 - 3.0) for _ in range(3)], (), r.apart(["shelf", "table"], gap))
    r.wishes = [distance("desk", "door", d.between(3, 5)), distance("table", "column", d.between(1.5, 2.5)), distance("partition", "door", 4.0)]
    return r


def throne(d: Dice) -> Room:
    """A platform is set before the throne goes on its place, the queen's view stays free, and two cues keep their gap."""
    r = Room("stage", (12, 9, 6), timing=Timing(ticks(60), {"dawn": ticks(5), "bells": ticks(40)}))
    r.add("queen", (0, 3.6), (0.5, 0.4, 1.75), "figure", locked=True)
    for i, x, size in (("throne", -4.5, (1.0, 1.0, 1.8)), ("screen", 4.8, (2.0, 0.2, 2.6)), ("statue", 2.6, (0.7, 0.7, 2.2))):
        r.add(i, (x, -3.6), size)
    r.place("throne", [(d.between(-2, 2), d.between(-2.5, 0)) for _ in range(4)], (), [Constraint("sightline", ("queen", "throne"))])
    r.place("screen", [(d.between(-2.5, 2.5), d.between(-3, 1.5)) for _ in range(4)], (), r.apart(["screen", "throne"], d.between(0.4, 1.2)))
    r.place("statue", [(d.between(-2.5, 2.5), d.between(-1.5, 2)) for _ in range(4)], (), r.apart(["statue", "screen", "throne"], 0.5))
    r.time(
        "bells", [d.between(8, 30) for _ in range(3)], ["place-throne"], [Constraint("cue-gap", ("dawn", "bells"), None, ticks(d.between(10, 20)))]
    )
    r.wishes = [distance("throne", "queen", d.between(4, 6)), distance("screen", "throne", 1.6), distance("statue", "queen", 2.5),
                Objective("cue", ("bells",), ticks(12))]  # fmt: skip
    return r


def close_up(d: Dice) -> Room:
    """The camera sees the actor and never the stand, which a flat has to hide."""
    r = Room("film", (10, 8, 4))
    r.add("actor", (d.between(-0.5, 0.5), -2), (0.5, 0.4, 1.75), "figure", locked=True)
    r.add("camera", (0, 3.4), (0.3, 0.4, 0.3), "camera", lift=1.4)
    for i, x, size in (("stand", -4.2, (0.5, 0.5, 2.2)), ("flat", 4.0, (1.4, 0.1, 2.4)), ("chair", -2.8, (0.6, 0.6, 0.9))):
        r.add(i, (x, -3.4), size)
    r.place("camera", [(d.between(-2.5, 2.5), d.between(1.5, 3.5)) for _ in range(3)], (), [Constraint("sightline", ("camera", "actor"))])
    r.place("stand", [(d.between(-3, 3), d.between(-3, 0)) for _ in range(4)], (), r.apart(["stand", "chair"], d.between(0.3, 0.8)))
    r.place("flat", [(d.between(-2.5, 2.5), d.between(-1.5, 1.2)) for _ in range(5)], ["place-stand", "place-camera"],
            [Constraint("hidden", ("camera", "stand"))])  # fmt: skip
    r.place("chair", [(d.between(-2, 2), d.between(-2.6, 0)) for _ in range(3)])
    r.wishes = [distance("camera", "actor", d.between(3.5, 5)), distance("stand", "actor", 1.5), distance("chair", "actor", 1.0)]
    return r


DEVELOPMENT: Mapping[str, Template] = {
    "forest-hidden-clue": hidden_clue, "gallery-plinths": plinths, "brief-office": office, "stage-throne": throne, "film-close-up": close_up,
}  # fmt: skip
#: Tasks of each kind for one template. The kind comes from trying everything, never from what a planner made of it.
QUOTA: Mapping[str, int] = {"plain": 2, "trap": 3, "conflict": 2, "impossible": 2}
MOST_TRIES = 150


@dataclass(frozen=True, slots=True)
class Posed:
    id: str
    template: str
    problem: Problem
    truth: Truth

    def to_json(self) -> dict[str, Json]:
        """What is written down about a task: enough to see that nobody changed it, and what is possible in it."""
        return {"id": self.id, "sha256": problem_digest(normal(self.problem)), "kind": self.truth.kind, "truth": asdict(self.truth)}


def draw(templates: Mapping[str, Template], seed: str, name: str, number: int) -> Problem:
    return templates[name](Dice(f"{seed}/{name}/{number}")).problem(f"{name}-{number}")


def pose(templates: Mapping[str, Template], seed: str, quota: Mapping[str, int] | int) -> Iterator[Posed]:
    """For each template the first tasks of each kind, or simply the first ones."""
    for name in templates:
        left = Counter(quota if isinstance(quota, Mapping) else {"any": quota})
        for n in range(MOST_TRIES):
            problem = draw(templates, seed, name, n)
            truth = explore(problem)
            kind = truth.kind if isinstance(quota, Mapping) else "any"
            if left[kind]:
                left[kind] -= 1
                yield Posed(f"{name}-{n}", name, problem, truth)
            if not any(left.values()):
                break


def read_tasks(rows: Sequence[Mapping[str, Any]], templates: Mapping[str, Template], seed: str) -> list[Posed]:
    """Makes the written tasks again. One that comes out differently is refused."""
    out = []
    for row in rows:
        name, _, number = str(row["id"]).rpartition("-")
        made = Posed(str(row["id"]), name, draw(templates, seed, name, int(number)), Truth(**row["truth"]))
        need(made.to_json() == row, "TASK_CHANGED", f"{row['id']} is not the task that was written down")
        out.append(made)
    return out
