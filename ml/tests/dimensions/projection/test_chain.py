import copy
import math
import random
from collections.abc import Callable
from dataclasses import replace
from fractions import Fraction

import pytest

from scenographist_ml.canonical import digest_of
from scenographist_ml.dimensions.projection.chain import Chain, Point, Refused, Region, Rigid
from scenographist_ml.dimensions.projection.frames import node, steps, turned
from scenographist_ml.dimensions.projection.report import INPUT, example, load
from scenographist_ml.dimensions.schema.frames import carry as exact
from scenographist_ml.dimensions.schema.model import read
from scenographist_ml.errors import Refusal

from ..schema.test_model import gallery

CASES = load("cases.v1.json")
SQUARE = ((0.0, 0.0), (10.0, 0.0), (10.0, 10.0), (0.0, 10.0))


def code(what: Callable[[], object]) -> str:
    with pytest.raises(Refusal) as e:
        what()
    return e.value.code


def close(a: tuple[float, ...], b: list[float], within: float = 1e-12) -> bool:
    return len(a) == len(b) and math.dist(a, b) <= within


@pytest.mark.parametrize("c", CASES["sheets"], ids=lambda c: c["note"][:20])
def test_turned_mirrored_and_raised_sheets_give_the_hand_worked_places(c: dict) -> None:  # type: ignore[type-arg]
    sheet = Rigid("s", "page", "room", tuple(tuple(a) for a in c["axes"]), c["scale"], tuple(c["origin"]), INPUT, reach=(5.0, -5.0))
    room = sheet.forward(Point("page", tuple(c["page"])))
    assert close(room.at, c["room"])
    assert close(sheet.back(room).at, c["page"])


def test_a_flat_drawing_says_what_it_dropped_and_gives_it_back() -> None:
    # Right is +z and down is -y, so the section faces to +x; it was cut at x = 1.5.
    section = Rigid("s", "page", "room", ((0.0, 0.0, 1.0), (0.0, -1.0, 0.0)), 50.0, (1.5, 3.0, 0.0), INPUT, reach=(2.0, -0.5))
    assert section.normal == (1.0, 0.0, 0.0)
    drawn = section.back(Point("room", (2.5, 1.0, 4.0)))
    assert close(drawn.at, [0.08, 0.04])
    assert drawn.lost == {"page": 1.0}
    assert close(section.forward(drawn).at, [2.5, 1.0, 4.0])
    # Without it, the point is on the plane that was cut, and only there.
    assert close(section.forward(Point("page", drawn.at)).at, [1.5, 1.0, 4.0])
    for x in (3.6, 0.9):
        assert code(lambda x=x: section.back(Point("room", (x, 1.0, 4.0)))) == "OFF_THE_DRAWING"  # type: ignore[misc]


def test_nested_nodes_give_the_hand_worked_place_and_a_parent_is_applied_once() -> None:
    n = CASES["nested"]
    outer = node("outer", "scene-world", tuple(n["outer"]["translation"]), n["outer"]["rotation"], [n["outer"]["scale"]] * 3, input=INPUT)
    inner = node("inner", "gltf:outer", tuple(n["inner"]["translation"]), n["inner"]["rotation"], [n["inner"]["scale"]] * 3, input=INPUT)
    chain = Chain([outer, inner])
    room = chain.carry(Point("gltf:inner", tuple(n["inside"])), "scene-world")
    assert close(room.at, n["room"])
    assert close(chain.carry(Point("gltf:inner", (0.0, 0.0, 0.0)), "scene-world").at, n["innerZero"])
    assert close(chain.carry(room, "gltf:inner").at, n["inside"])
    # A position of the product is in the world already.
    assert code(lambda: outer.forward(room)) == "WRONG_FRAME"
    assert code(lambda: node("x", "scene-world", (0.0, 0.0, 0.0), (0, 0, 0, 1), (1, 2, 1), input=INPUT)) == "SCALE_REFUSED"
    assert code(lambda: turned((0, 0, 0, 2))) == "STEP_REFUSED"


def test_the_exact_frames_of_a_set_give_the_same_places() -> None:
    d = read(gallery())
    chain = Chain(steps(d))
    for u, v in ((0, 0), (600, 0), (1200, 400), (4000, 2999)):
        want = exact(d, {"u": Fraction(u), "v": Fraction(v)}, "scan-1", "scene-world")
        got = chain.carry(Point("scan-1", (float(u), float(v))), "scene-world")
        assert close(got.at, [float(want[a]) for a in ("x", "y", "z")])
    # A photo whose place nobody knows has no step, and nothing stands in for it.
    assert code(lambda: chain.carry(Point("photo-1", (1.0, 1.0)), "scene-world")) == "FRAMES_APART"


def test_the_way_to_a_point_names_the_step_that_ended_it() -> None:
    chain, *_ = example()
    reached, refused = chain.trace(Point("scan-pixels", (0.0, 0.0)), "photo-pixels")
    assert ([p.step for p in reached.passed], refused) == (["scan", "sheet", "floor", "photo"], None)
    behind = Point("scene-world", (1.5, 1.7, 20.0))
    assert chain.trace(behind, "photo-pixels") == (behind, Refused("photo", "BEHIND_THE_LENS"))
    assert chain.trace(Point("photo-pixels", (5.0, 5.0)), "page")[1] == Refused("photo", "DEPTH_NEEDED")


def test_two_ways_between_two_frames_are_refused() -> None:
    chain, _, floor, _ = example()
    assert code(lambda: Chain([*chain.steps.values(), replace(floor, id="other floor")])) == "TWO_WAYS"
    assert code(lambda: Chain([floor, floor])) == "ID_TWICE"


def test_a_changed_source_makes_everything_after_it_old() -> None:
    chain, *_ = example()
    page = Point("page", (0.02, 0.02))
    room, held = chain.carry(page, "scene-world"), copy.deepcopy(chain)
    scan = chain.carry(Point("scan-pixels", (10.0, 10.0)), "scene-world")
    assert held.stale(room) == held.stale(scan) == []
    sheet = chain.steps["sheet"]
    assert isinstance(sheet, Rigid)
    # The same numbers from another record are another step.
    after = chain.with_step(replace(sheet, input=digest_of("a new sheet")))
    assert after.stale(room) == after.stale(scan) == ["sheet"]
    without = Chain([s for s in chain.steps.values() if s.id != "scan"])
    assert (without.stale(room), without.stale(scan)) == ([], ["scan"])


def test_only_a_measured_part_of_a_drawing_gives_a_place() -> None:
    hole = ((4.0, 4.0), (6.0, 4.0), (6.0, 6.0), (4.0, 6.0))
    regions = (Region("hall", "measured", SQUARE), Region("dark", "unobserved", hole))
    step = Rigid("s", "plan", "floor", ((1.0, 0.0), (0.0, 1.0)), 1.0, (0.0, 0.0), INPUT, regions=regions)
    assert step.forward(Point("plan", (1.0, 1.0))).at == (1.0, 1.0)
    assert step.forward(Point("plan", (10.0, 5.0))).at == (10.0, 5.0)
    for at, want in (((5.0, 5.0), "REGION_UNOBSERVED"), ((4.0, 5.0), "REGION_UNOBSERVED"), ((10.1, 5.0), "OUTSIDE_THE_SURVEY")):
        assert code(lambda at=at: step.forward(Point("plan", at))) == want  # type: ignore[misc]
        assert code(lambda at=at: step.back(Point("floor", at))) == want  # type: ignore[misc]


def test_a_drawing_is_used_only_for_what_it_was_released_for() -> None:
    chain = Chain([Rigid("s", "plan", "floor", ((1.0, 0.0), (0.0, 1.0)), 1.0, (0.0, 0.0), INPUT, purposes=("layout",))])
    p = Point("plan", (1.0, 1.0))
    assert chain.carry(p, "floor", "layout").at == (1.0, 1.0)
    assert code(lambda: chain.carry(p, "floor")) == code(lambda: chain.carry(p, "floor", "training")) == "PURPOSE_REFUSED"


@pytest.mark.parametrize(
    ("change", "want"),
    [
        ({"scale": 0.0}, "SCALE_REFUSED"),
        ({"scale": -1.0}, "SCALE_REFUSED"),
        ({"scale": math.nan}, "NUMBER_REFUSED"),
        ({"axes": ((1.0, 0.0), (1.0, 0.0))}, "STEP_REFUSED"),
        ({"axes": ((2.0, 0.0), (0.0, 1.0))}, "STEP_REFUSED"),
        ({"axes": ((1.0, 0.0, 0.0),)}, "STEP_REFUSED"),
        ({"error": -1.0}, "STEP_REFUSED"),
        ({"target": "plan"}, "STEP_REFUSED"),
        ({"regions": (Region("r", "measured", ((0.0, 0.0), (1.0, 1.0))),)}, "REGION_REFUSED"),
    ],
)
def test_a_step_that_can_not_be_turned_back_exactly_is_refused(change: dict, want: str) -> None:  # type: ignore[type-arg]
    fine = Rigid("s", "plan", "floor", ((1.0, 0.0), (0.0, 1.0)), 1.0, (0.0, 0.0), INPUT)
    assert code(lambda: replace(fine, **change)) == want


def test_an_error_grows_and_shrinks_with_the_scale() -> None:
    chain, *_ = example()
    # A pixel at 300 dpi on a sheet at 1:50 covers 4.23 mm of the room.
    room = chain.carry(Point("scan-pixels", (100.0, 100.0), 1.0), "scene-world")
    assert room.error == pytest.approx(0.0254 / 300 * 50)
    assert chain.carry(room, "scan-pixels").error == pytest.approx(1.0)


def test_random_steps_come_back() -> None:
    r = random.Random(1)  # noqa: S311
    for _ in range(300):
        q = [r.gauss(0, 1) for _ in range(4)]
        axes = turned([v / math.hypot(*q) for v in q])
        origin = (r.uniform(-1000, 1000), r.uniform(-1000, 1000), r.uniform(-1000, 1000))
        step = Rigid("s", "a", "b", axes, 10 ** r.uniform(-4, 3), origin, INPUT)
        at = [r.uniform(-1000, 1000) for _ in range(3)]
        there = step.forward(Point("a", tuple((v - o) / step.scale for v, o in zip(at, origin, strict=True))))
        assert math.dist(step.forward(step.back(there)).at, there.at) < 1e-9
