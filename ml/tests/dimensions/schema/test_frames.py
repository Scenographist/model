from fractions import Fraction
from typing import Any

import pytest

from scenographist_ml.dimensions.schema.frames import between_clocks, carry, distance, mirrored, place
from scenographist_ml.dimensions.schema.model import Dimensions, read, view
from scenographist_ml.dimensions.schema.number import number
from scenographist_ml.dimensions.schema.report import load

from .test_model import POLICY, SCENE, SHEET, code, gallery

CASES = load("cases.v1.json")


def two(c: dict[str, Any]) -> Dimensions:
    """The parent of a case as a frame by itself, and the case's frame inside it."""
    doc, kinds = gallery(), {1: "route", 2: "plan", 3: "object"}
    blank = {"status": "known", "sources": []}
    doc["claims"], doc["frames"] = [], [
        {**blank, "id": "parent", "kind": kinds[len(c["parent"])], "axes": c["parent"], "parent": None, "toParent": None},
        {**blank, "id": "own", "kind": kinds[len(c["own"])], "axes": c["own"], "parent": "parent", "toParent": c["step"]},
    ]  # fmt: skip
    return read(doc)


@pytest.mark.parametrize("c", CASES["steps"], ids=lambda c: c["note"][:24])
def test_frames_give_the_hand_worked_answers_both_ways(c: dict[str, Any]) -> None:
    d = two(c)
    assert mirrored(d, "own") is c["mirrored"]
    for p in c["points"]:
        own, parent = ({k: number(v) for k, v in p[w].items()} for w in ("own", "parent"))
        assert carry(d, own, "own", "parent") == parent
        assert carry(d, parent, "parent", "own") == own
    for p in c.get("offThePlane", []):
        assert code(lambda p=p: carry(d, {k: number(v) for k, v in p.items()}, "parent", "own")) == "OFF_THE_PLANE"  # type: ignore[misc]


def test_a_pixel_of_a_scan_ends_in_the_room_and_comes_back() -> None:
    d = read(gallery())
    # 600 px at 300 dpi are 2 in of paper, 50.8 mm. At 1:50 those are 2.54 m, from a zero at -5 m.
    there = carry(d, {"u": Fraction(600), "v": Fraction(0)}, "scan-1", "scene-world")
    assert there == {"x": Fraction("-2.46"), "y": 0, "z": -3}
    assert carry(d, there, "scene-world", "scan-1") == {"u": 600, "v": 0}


def test_nothing_is_guessed_about_a_frame() -> None:
    d = read(gallery())
    photo, route = {"u": Fraction(1), "v": Fraction(1)}, {"station": Fraction(1)}
    assert code(lambda: carry(d, photo, "photo-1", "scene-world")) == "SCALE_UNKNOWN"
    assert code(lambda: carry(d, route, "route-main", "scene-world")) == "FRAMES_APART"
    assert code(lambda: carry(d, {"u": Fraction(1)}, "photo-1", "photo-1")) == "AXIS_MISSING"
    assert code(lambda: carry(d, photo, "none", "scene-world")) == "FRAME_UNKNOWN"
    assert carry(d, photo, "photo-1", "photo-1") == photo
    assert code(lambda: carry(view(d, POLICY, [SCENE]), photo, "scan-1", "scene-world")) == "FRAME_WITHHELD"


def test_moments_change_clock_only_where_both_clocks_start_together() -> None:
    d = read(gallery())
    assert between_clocks(d, Fraction(576_000), "score", "sound") == 529_200
    assert between_clocks(d, Fraction(576_000), "score", "score-seconds") == 12
    assert code(lambda: between_clocks(d, Fraction(1), "score", "sound")) == "NOT_WHOLE"
    assert code(lambda: between_clocks(d, Fraction(1), "since-arrival", "score")) == "CLOCKS_APART"


def test_a_distance_needs_two_known_numbers_on_one_axis() -> None:
    d = read(gallery())
    assert distance(d, "lamp-x-early", "lamp-x-late") == 1
    assert code(lambda: distance(d, "visit-held", "visit-held")) == "NO_DISTANCE"
    assert code(lambda: distance(d, "lamp-z", "partition-z")) == "NO_DISTANCE"
    assert code(lambda: distance(d, "partition-x", "partition-z")) == "AXES_APART"
    assert code(lambda: distance(d, "sheet-right", "partition-x")) == "AXES_APART"


WORLD = ["partition-x", "partition-y", "partition-z"]


def test_each_layer_is_the_smallest_that_its_claims_make_up() -> None:
    d = read(gallery())
    for claims, layers in (
        (["stop-station"], 1), (["stop-order"], 1), (["sheet-right", "sheet-down"], 2), (WORLD, 3), ([*WORLD, "light-at"], 4),
        ([*WORLD, "sound-after"], 4), ([*WORLD, "light-at", "visit-held"], 5), ([*WORLD, "light-at", "visit-held", "visit-people"], 5),
    ):  # fmt: skip
        assert place(d, claims).layers == layers, claims
    held = place(d, [*WORLD, "light-at", "visit-held", "visit-people"])
    assert (held.clock, held.scenario, held.open) == ("score", {"visit": "quiet", "visitors": 12}, {})


@pytest.mark.parametrize(
    ("claims", "expected"),
    [
        (["sheet-right"], "AXIS_MISSING"),
        (WORLD[:2], "AXIS_MISSING"),
        (["light-at"], "LAYER_REFUSED"),
        ([*WORLD, "visit-held"], "LAYER_REFUSED"),
        ([*WORLD, "light-at", "sound-after"], "LAYER_REFUSED"),
        (["stop-station", "light-at"], "LAYER_REFUSED"),
        ([*WORLD, "partition-x"], "LAYER_REFUSED"),
        ([*WORLD, "lamp-y"], "LAYER_REFUSED"),
        ([*WORLD, "partition-width"], "NOT_A_COORDINATE"),
        ([*WORLD, "light-at", "wind"], "NOT_A_COORDINATE"),
        ([*WORLD, "light-at", "shape-w"], "NOT_A_COORDINATE"),
        (["nothing"], "CLAIM_UNKNOWN"),
    ],
)
def test_claims_that_make_up_no_place_are_refused(claims: list[str], expected: str) -> None:
    assert code(lambda: place(read(gallery()), claims)) == expected


def test_a_place_says_which_of_its_values_are_open() -> None:
    d = read(gallery())
    assert place(d, ["lamp-x-early", "lamp-y", "lamp-z"]).open == {"lamp-y": "unknown", "lamp-z": "disputed"}
    seen = view(d, POLICY, [SCENE, SHEET])
    assert place(seen, [*WORLD, "light-at", "visit-held"]).open == {"visit-held": "withheld"}
