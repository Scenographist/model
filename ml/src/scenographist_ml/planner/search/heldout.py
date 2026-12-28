"""Rooms for the held-out run: other templates and other seeds than `tasks.DEVELOPMENT`. Nothing may be chosen with them."""

from collections.abc import Mapping

from ...data.generate import Dice
from ...data.scene import Constraint
from ...data.schema import Objective, Timing
from .tasks import Room, Template, distance, forest, ticks


def clearing(d: Dice) -> Room:
    """The oaks move so that the camera sees the chest, and the entry doesn't."""
    r = forest()
    r.place("oak-3", [(d.between(6, 11), d.between(1, 4.5)) for _ in range(4)], (), [Constraint("sightline", ("cam-goal", "goal-chest"))])
    r.place("oak-1", [(d.between(-9, -4), d.between(-1.2, 1.2)) for _ in range(4)], (), r.apart(["oak-1", "sign-1"], d.between(0.5, 1.5)))
    r.place("sign-1", [(d.between(-9, -5), d.between(-2, 2)) for _ in range(4)], (), [Constraint("sightline", ("cam-entry", "sign-1"))])
    r.place("cam-goal", [(d.between(6, 11), d.between(3.5, 6)) for _ in range(3)])
    r.wishes = [distance("oak-3", "goal-chest", d.between(1.5, 3)), distance("sign-1", "oak-1", 1.5), distance("oak-1", "cam-entry", 4.0),
                distance("cam-goal", "goal-chest", d.between(3.5, 5))]  # fmt: skip
    return r


def visit(d: Dice) -> Room:
    """Four stops from left to right, with room for a chair between them, and a bench near the third."""
    r = Room("interior", (14, 8, 4))
    names = [r.add(f"stop-{n}", (-6.0 + 1.6 * n, -3.2), (0.8, 0.8, 1.2)) for n in range(4)]
    r.add("bench", (5.5, 3.2), (1.6, 0.5, 0.45))
    gap = d.between(0.9, 1.7)
    r.rules = [Constraint("route-order", tuple(names))]
    for n, i in enumerate(names):
        middle = -4.8 + 3.2 * n
        before = r.apart([names[n - 1], i], gap) if n else []
        r.place(i, [(middle + d.between(-2, 2), d.between(-2, 1.5)) for _ in range(4)], (), before)
    r.follow("bench", "stop-2", [(d.between(-1.5, 1.5), d.between(1.2, 2.2)) for _ in range(2)], r.apart(["bench", "stop-3"], 0.8))
    r.wishes = [distance(a, b, d.between(2, 3.5)) for a, b in zip(names, names[1:], strict=False)]
    return r


def clinic(d: Dice) -> Room:
    """The counter stands in its zone, the chairs outside the private one, and a cabinet blocks neither the way nor the view."""
    r = Room("architecture", (10, 8, 3))
    r.add("reception", (-2.5, 0), (4.0, 4.0, 3), "volume", locked=True)
    r.add("private", (2.8, -1.0), (3.6, 3.6, 3), "volume", locked=True)
    r.add("entry", (-4.9, 2.6), (0.2, 1.2, 2.1), "opening", locked=True)
    r.add("nurse", (3.6, 3.2), (0.5, 0.4, 1.7), "figure", locked=True)
    for i, x, size in (("counter", -3.4, (1.8, 0.7, 1.1)), ("chairs", 0.0, (1.8, 0.6, 0.9)), ("cabinet", 3.8, (0.9, 0.5, 2.0))):
        r.add(i, (x, -3.6), size)
    r.rules = [Constraint("min-clearance", ("entry", i), 1.0) for i in ("counter", "chairs", "cabinet")]
    r.place("counter", [(d.between(-4, -0.8), d.between(-1.8, 1.8)) for _ in range(4)], (), [Constraint("inside-zone", ("reception", "counter"))])
    r.place("chairs", [(d.between(-3, 2.5), d.between(-2, 3)) for _ in range(5)], ["place-counter"],
            [Constraint("outside-zone", ("private", "chairs")), *r.apart(["chairs", "counter"], d.between(0.9, 1.8))])  # fmt: skip
    r.place("cabinet", [(d.between(-2, 3), d.between(-1, 2.6)) for _ in range(5)], (),
            [Constraint("sightline", ("nurse", "counter")), *r.apart(["cabinet", "chairs"], d.between(0.5, 1.2))])  # fmt: skip
    r.wishes = [distance("counter", "entry", d.between(2.5, 4)), distance("chairs", "counter", 2.2), distance("cabinet", "nurse", d.between(2, 4))]
    return r


def chase(d: Dice) -> Room:
    """Three cues follow each other while two flats and a cart change places."""
    r = Room("stage", (13, 9, 6), timing=Timing(ticks(60), {"run": ticks(5), "fall": ticks(25), "dark": ticks(50)}, frozenset({"run"})))
    r.add("runner", (-5.5, 1.5), (0.5, 0.4, 1.75), "figure", locked=True)
    for i, x, size in (("left", -3.5, (2.0, 0.1, 2.6)), ("right", 0.0, (2.0, 0.1, 2.6)), ("cart", 3.5, (1.4, 0.8, 1.3))):
        r.add(i, (x, -3.9), size)
    gap = d.between(0.5, 1.2)
    r.place("left", [(d.between(-3.5, 1), d.between(-2.5, 1.8)) for _ in range(4)])
    r.place("right", [(d.between(-2, 3.5), d.between(-2.5, 1.8)) for _ in range(4)], (), r.apart(["left", "right"], gap))
    r.place("cart", [(d.between(-1, 5), d.between(-1.5, 2.8)) for _ in range(4)], (),
            [Constraint("hidden", ("runner", "cart")), *r.apart(["cart", "right"], gap)])  # fmt: skip
    r.time("fall", [d.between(8, 30) for _ in range(3)], (), [Constraint("cue-gap", ("run", "fall"), None, ticks(6))])
    r.time("dark", [d.between(14, 40) for _ in range(3)], ["time-fall"], [Constraint("cue-gap", ("fall", "dark"), None, ticks(d.between(6, 14)))])
    r.wishes = [distance("left", "right", 2.5), distance("cart", "runner", d.between(6, 9)), Objective("cue", ("fall",), ticks(d.between(10, 25))),
                Objective("cue", ("dark",), ticks(22))]  # fmt: skip
    return r


def street(d: Dice) -> Room:
    """Two cameras keep sight of one actor past a car and a kiosk, and a lamp stays out of both pictures."""
    r = Room("film", (14, 10, 5))
    r.add("actor", (0, d.between(-2.5, -1)), (0.5, 0.4, 1.75), "figure", locked=True)
    r.add("wide", (-1.0, 4.6), (0.3, 0.4, 0.3), "camera", lift=1.5)
    r.add("tight", (1.0, 4.6), (0.3, 0.4, 0.3), "camera", lift=1.5)
    for i, x, size in (("car", -4.5, (4.0, 1.7, 1.5)), ("kiosk", 0.5, (1.6, 1.2, 2.5)), ("lamp", 4.5, (0.4, 0.4, 2.8))):
        r.add(i, (x, -4.1), size)
    r.place("wide", [(d.between(-6, 0), d.between(2.5, 4.5)) for _ in range(3)], (), [Constraint("sightline", ("wide", "actor"))])
    r.place("tight", [(d.between(0, 5), d.between(0.5, 3)) for _ in range(3)], (), [Constraint("sightline", ("tight", "actor"))])
    r.place("car", [(d.between(-4, 4), d.between(-0.5, 2)) for _ in range(4)])
    r.place("kiosk", [(d.between(-5, 5), d.between(-2, 2)) for _ in range(4)], (), r.apart(["kiosk", "car"], d.between(0.3, 0.9)))
    r.place("lamp", [(d.between(-5, 5), d.between(-3.5, 1)) for _ in range(4)], ["place-kiosk"], [Constraint("hidden", ("wide", "lamp"))])
    r.wishes = [distance("wide", "actor", d.between(5, 6.5)), distance("tight", "actor", 3.0), distance("car", "actor", 2.8),
                distance("lamp", "actor", 2.0)]  # fmt: skip
    return r


HELD_OUT: Mapping[str, Template] = {
    "forest-clearing": clearing, "gallery-visit": visit, "brief-clinic": clinic, "stage-chase": chase, "film-street": street,
}  # fmt: skip
