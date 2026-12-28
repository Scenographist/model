import json
import math
from dataclasses import replace
from typing import Any

import pytest

from scenographist_ml.canonical import canonical
from scenographist_ml.errors import Refusal
from scenographist_ml.vision.align import Pair, align
from scenographist_ml.vision.bind import Reference, Subject, bind, broken
from scenographist_ml.vision.camera import Camera, Pose, from_matrix, project
from scenographist_ml.vision.measure import Evidence, evidence
from scenographist_ml.vision.observe import Observation, Source

PAGE = Source("plan", "d" * 64, "pdf", 0, "plan", "p")
NOW = 1_800_000_000
REFERENCE = Reference("p", "plan", "d" * 64, "a" * 64, frozenset({"measure"}), NOW + 60)
CAMERA = Camera("main", 300, 300, 160, 120, (0.3, 1.6, 5.2), 0.0, 0.0)
SCENE = Subject("s", 4, "e" * 64, CAMERA)


def line(name: str, label: str, y: float, length: float) -> Observation:
    return Observation(name, "segment", label, ((0, y), (length, y)), 0.05, PAGE, (0, y, length, y), "page")


LENGTH: Any = evidence("Riser", "width", [line("a", "4 m", 0, 200), line("b", "3 m", 20, 150), line("t", "Riser", 40, 100)])
PLACES = [Pair((u, v), 0.05, (u / 50, v / 50), 0.005) for u, v in ((10, 10), (390, 20), (200, 290))]
TRANSFORM = align(PAGE, SCENE.scene_sha256, PLACES, [Pair((150, 100), 0.05, (3, 2), 0.005)])
POSE = Pose(CAMERA, (0.01, 0.01, 0.01, 0.1, 0.1), 0.5, 0.0)


def why(b: Any, *, reference: Reference | None = REFERENCE, subject: Subject = SCENE, now: int = NOW) -> str | None:
    return broken(b, lambda asset: reference if asset == "plan" else None, subject, now)


@pytest.mark.parametrize("result", [LENGTH, TRANSFORM, POSE], ids=["length", "transform", "pose"])
def test_a_result_holds_until_something_under_it_changes(result: Any) -> None:
    assert isinstance(LENGTH, Evidence)
    b = bind(result, PAGE, REFERENCE, SCENE, purpose="measure", now=NOW)
    assert why(b) is None and json.loads(canonical(b.to_json()))["authoritative"] is False
    assert why(b, reference=None) == "reference-withdrawn"
    for change, reason in (
        ({"sha256": "f" * 64}, "reference-changed"), ({"project": "q"}, "wrong-project"), ({"grant_sha256": None}, "rights-unknown"),
        ({"grant_sha256": "b" * 64}, "rights-changed"), ({"purposes": frozenset({"archive"})}, "wrong-purpose"),
        ({"until": NOW}, "rights-expired"),
    ):  # fmt: skip
        assert why(b, reference=replace(REFERENCE, **change)) == reason
    assert (why(b, now=NOW + 59), why(b, now=NOW + 60)) == (None, "rights-expired")
    assert why(b, reference=replace(REFERENCE, until=None), now=2 * NOW) is None
    for other in (replace(SCENE, revision=5), replace(SCENE, scene="t"), replace(SCENE, scene_sha256="0" * 64)):
        assert why(b, subject=other) == "scene-changed"
    for camera in (None, replace(CAMERA, yaw=0.1), replace(CAMERA, fx=301), replace(CAMERA, position=(0.3, 1.6, 5.21))):
        assert why(b, subject=replace(SCENE, camera=camera)) == "camera-changed"
        assert bind(LENGTH, PAGE, REFERENCE, replace(SCENE, camera=camera), purpose="measure", now=NOW).digest() != b.digest()


OTHER_CAMERA = replace(SCENE, camera=replace(CAMERA, id="b"))


@pytest.mark.parametrize(("result", "source", "reference", "subject", "code"), [
    (LENGTH, PAGE, replace(REFERENCE, until=NOW), SCENE, "NOT_AUTHORIZED"),
    (LENGTH, PAGE, replace(REFERENCE, grant_sha256=None), SCENE, "NOT_AUTHORIZED"),
    (LENGTH, PAGE, replace(REFERENCE, purposes=frozenset()), SCENE, "NOT_AUTHORIZED"),
    (LENGTH, PAGE, replace(REFERENCE, grant_sha256="yes"), SCENE, "BINDING_REFUSED"),
    (LENGTH, PAGE, REFERENCE, replace(SCENE, revision=-1), "BINDING_REFUSED"),
    (LENGTH, replace(PAGE, project="q"), REFERENCE, SCENE, "REFERENCE_MISMATCH"),
    (TRANSFORM, replace(PAGE, page=1), REFERENCE, SCENE, "REFERENCE_MISMATCH"),
    (TRANSFORM, PAGE, REFERENCE, replace(SCENE, scene_sha256="0" * 64), "SUBJECT_MISMATCH"),
    (POSE, PAGE, REFERENCE, replace(SCENE, camera=None), "SUBJECT_MISMATCH"),
    (POSE, PAGE, REFERENCE, OTHER_CAMERA, "SUBJECT_MISMATCH"),
])  # fmt: skip
def test_a_result_is_not_bound_to_something_else(result: Any, source: Source, reference: Reference, subject: Subject, code: str) -> None:
    with pytest.raises(Refusal) as refused:
        bind(result, source, reference, subject, purpose="measure", now=NOW)
    assert refused.value.code == code


#: The camera of `doorway` in contracts/vision/registered-scene.v1.json, and where docs/ml/registered-scenes.md puts a point (pull request 313).
DOORWAY = [
    [0.9983399416756088, -0.004410162390778177, 0.05742744398655467, 0.3], [0.0, 0.9970642138484326, 0.07656992531540625, 1.6],
    [-0.05759653509666974, -0.0764428147734884, 0.9954090291002811, 5.2], [0.0, 0.0, 0.0, 1.0],
]  # fmt: skip


def test_a_camera_of_a_registered_scene_sees_what_its_contract_says() -> None:
    camera = from_matrix("doorway", (300, 300, 160, 120), DOORWAY)
    assert project(camera, (0.5, 0, 0.1)) == pytest.approx((188.53, 189.76), abs=0.005)
    assert (camera.yaw, camera.pitch) == pytest.approx((math.degrees(math.atan2(0.0575965, 0.99834)), math.degrees(math.asin(0.0765699))), abs=1e-4)


def test_a_camera_that_is_rolled_or_no_camera_is_refused() -> None:
    lens = (300.0, 300.0, 160.0, 120.0)
    turned = [[0.8, -0.6, 0, 0], [0.6, 0.8, 0, 0], [0, 0, 1, 0], [0, 0, 0, 1]]
    flat = [[1, 0, 0, 0], [0, 1, 0, 0], [0, 0, 1, 0]]
    cases: list[tuple[Any, Any, str]] = [
        (lens, turned, "ROLLED_CAMERA"), (lens, flat, "CAMERA_REFUSED"), (lens, [[-1, 0, 0, 0], *flat[1:], [0, 0, 0, 1]], "CAMERA_REFUSED"),
        (lens, [[2, 0, 0, 0], *flat[1:], [0, 0, 0, 1]], "CAMERA_REFUSED"), ((0.0, *lens[1:]), DOORWAY, "CAMERA_REFUSED"),
        (lens, [*flat, [0, 0, 1, 1]], "CAMERA_REFUSED"), ((math.nan, *lens[1:]), DOORWAY, "CAMERA_REFUSED"),
    ]  # fmt: skip
    for given, matrix, code in cases:
        with pytest.raises(Refusal) as refused:
            from_matrix("x", given, matrix)
        assert refused.value.code == code
