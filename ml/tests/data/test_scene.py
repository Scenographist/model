"""Geometry worked out by hand. The product's own answers are compared in tests/ml/scene-cue-parity.test.ts."""

import math
from dataclasses import replace
from typing import Any

import pytest

from scenographist_ml.data.candidates import candidate_id, conflicts, make, normalize
from scenographist_ml.data.scene import (
    Constraint,
    Op,
    Scene,
    SceneObject,
    apply_ops,
    box,
    constraint_failures,
    footprint_gap,
    read_constraint,
    read_op,
    read_scene,
    scene_violations,
    timing_problems,
)
from scenographist_ml.errors import Refusal


def thing(i: str, x: float, z: float, size: tuple[float, float, float] = (1, 1, 1), **more: Any) -> SceneObject:
    return replace(SceneObject(i, None, i, "set", "", "box", {}, (x, size[2] / 2, z), size, (0.0, 0.0, 0.0)), **more)


def room(*objects: SceneObject) -> Scene:
    return Scene("room", 3, "stage", (10, 8, 3), objects)


def codes(scene: Scene) -> list[str]:
    return [str(v["code"]) for v in scene_violations(scene)]


def test_turned_box() -> None:
    low, high = box(thing("a", 0, 0, (2, 4, 1), rotation=(0.0, 90.0, 0.0)))
    assert high == pytest.approx((2, 1, 1)) and low == pytest.approx((-2, 0, -1))
    # 45 degrees: half of (2 + 4) times cos 45.
    assert box(thing("a", 0, 0, (2, 4, 1), rotation=(0.0, 45.0, 0.0)))[1][0] == pytest.approx(3 / math.sqrt(2))


def test_touching_is_no_overlap_and_a_hair_is() -> None:
    assert codes(room(thing("a", 0, 0), thing("b", 1, 0))) == []
    assert codes(room(thing("a", 0, 0), thing("b", 0.999, 0))) == ["overlap"]
    assert codes(room(thing("a", 0, 0), thing("b", 0, 0, group="props"))) == []
    assert codes(room(thing("a", 0, 0), thing("b", 0, 0, kind="opening"))) == []


def test_bounds_parents_and_sizes() -> None:
    assert codes(room(thing("a", 4.5, 0))) == [] and codes(room(thing("a", 4.6, 0))) == ["out-of-bounds"]
    assert codes(room(thing("a", 9, 0, kind="camera"))) == []
    assert codes(room(thing("a", 0, 0, parent="b"), thing("b", 3, 0, parent="a"))) == ["parent-cycle"] * 2
    assert codes(room(thing("a", 0, 0, parent="ghost"))) == ["missing-parent"]
    assert "non-positive-size" in codes(room(thing("a", 0, 0, (1, -1, 1))))


def test_clearance_route_and_camera() -> None:
    s = room(thing("a", 0, 0), thing("b", 4, 5), thing("c", -2, 0, kind="camera", group="cameras"))
    assert footprint_gap(s.objects[0], s.objects[1]) == 5  # gaps of 3 and 4
    assert constraint_failures(s, [Constraint("min-clearance", ("a", "b"), 5.0)]) == []
    failed = constraint_failures(s, [Constraint("min-clearance", ("a", "b"), 5.5)])
    assert failed == [{"code": "min-clearance", "objects": ["a", "b"], "metres": -0.5}]
    assert constraint_failures(s, [Constraint("min-clearance", ("a", "b"), None), Constraint("camera-inside", ("c",))]) == []
    assert [f["code"] for f in constraint_failures(s, [Constraint("route-order", ("b", "a"))])] == ["route-order"]
    assert [f["code"] for f in constraint_failures(s, [Constraint("camera-inside", ("a",))])] == ["camera-inside"]
    assert [f["code"] for f in constraint_failures(s, [Constraint("route-order", ("a", "x"))])] == ["missing-reference"]


def test_edits_never_change_the_scene_they_start_from() -> None:
    s = room(thing("a", 0, 0), thing("b", 3, 0, locked=True))
    before = s.digest()
    after = apply_ops(s, [Op("move", "a", (1.0, 0.5, 1.0)), Op("set notes", "b", "kept")])
    assert after.objects[0].position == (1, 0.5, 1) and after.objects[1].notes == "kept" and s.digest() == before
    for op, code in ((Op("move", "b", (0.0, 0.5, 0.0)), "OBJECT_LOCKED"), (Op("move", "x", (0.0, 0.0, 0.0)), "INVALID_OPERATION")):
        with pytest.raises(Refusal) as caught:
            apply_ops(s, [op])
        assert caught.value.code == code


def test_reading_refuses_what_it_does_not_know() -> None:
    good = room(thing("a", 0, 0)).to_json()
    assert read_scene(good).to_json() == good
    bad: list[dict[str, Any]] = [
        {**good, "extra": 1}, {**good, "revision": -1}, {**good, "revision": True}, {**good, "discipline": "exhibition"},
        {**good, "bounds": {"width": 0, "depth": 1, "height": 1}}, {**good, "objects": [{"id": "a"}]},
    ]  # fmt: skip
    for value in bad:
        with pytest.raises(Refusal):
            read_scene(value)


@pytest.mark.parametrize(("value", "code"), [
    ({"type": "remove", "id": "a"}, "OP_MANUAL"), ({"type": "run", "id": "a"}, "OP_REFUSED"), ("move", "OP_REFUSED"),
    ({"type": "move", "id": "a", "position": {"x": 1, "y": 2, "z": float("inf")}}, "SCENE_REFUSED"),
    ({"type": "move", "id": "a", "position": {"x": 1, "y": 2, "z": 3}, "force": True}, "SCENE_REFUSED"),
])  # fmt: skip
def test_operations_outside_the_vocabulary(value: object, code: str) -> None:
    with pytest.raises(Refusal) as caught:
        read_op(value)
    assert caught.value.code == code


def test_constraint_reading() -> None:
    for c in (Constraint("min-clearance", ("a", "b"), None), Constraint("route-order", ("a", "b", "c")), Constraint("camera-inside", ("c",))):
        assert read_constraint(c.to_json()) == c
    with pytest.raises(Refusal):
        read_constraint({"kind": "min-clearance", "between": ["a", "b"], "metres": -1})


def test_candidate_identity() -> None:
    a, b = Op("move", "a", (1.0, 0.5, 0.0)), Op("set notes", "a", "x")
    assert normalize([a, a, b, a]) == (a, b, a)
    assert make([a, a]).id == make([a]).id != make([b]).id
    assert make([], {"c": 5}).id.startswith("cue-") and candidate_id([]).startswith("cand-")
    assert conflicts([a, Op("move", "a", (2.0, 0.5, 0.0))]) == ["a"] and conflicts([a, b, a]) == []


def test_cues_stay_inside_the_piece() -> None:
    assert [p["objects"] for p in timing_problems({"a": 0, "b": 9, "c": 10, "d": -1}, 10)] == [["c"], ["d"]]
