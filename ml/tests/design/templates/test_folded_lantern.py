"""Fit an original editable scenic study while retaining the authored room baseline."""

import argparse
import json
from dataclasses import replace
from pathlib import Path

from scenographist_ml.canonical import Json, digest_of, sha256_hex
from scenographist_ml.design.templates import Binding, Preview, Room, adapt, read_recipe
from scenographist_ml.design.templates.schema import ObjectSlot
from scenographist_ml.planner.solver import NativeSolver

from .test_templates import DATA, PROJECT, SCOPE, box, grants, room_of, scene_of
from .test_templates import native as _native

native = _native

RECIPE = read_recipe((DATA / "folded-lantern.v1.json").read_bytes())
DECLARED = {slot.id: slot.min_size for slot in RECIPE.slots if isinstance(slot, ObjectSlot)}


def baseline() -> dict[str, Json]:
    scene = scene_of("partition")
    scene.update(
        {
            "id": "folded-lantern-gallery",
            "title": "Folded Lantern study",
            "discipline": "interior",
            "objects": [box("fixed-divider", "partition", locked=True)],
        }
    )
    return scene


def fit(scene: dict[str, Json], room: Room, solver: NativeSolver, instance: str = "lantern-one") -> Preview:
    binding = Binding(PROJECT, str(scene["id"]), instance, {}, {}, {}, new_boxes=DECLARED)
    return adapt(RECIPE, scene, room, binding, scope=SCOPE, catalogue=(), decide=grants, solver=solver)


def test_faceted_scenic_parts_fit_two_calibrated_rooms_without_distorting_them(native: NativeSolver) -> None:
    scene = baseline()
    unchanged = digest_of(scene)
    first = room_of(scene)
    rotated = replace(first, turn=1, size_mm=(10_000, 4_200, 8_000))
    results = [fit(scene, room, native, f"lantern-{i}") for i, room in enumerate((first, rotated))]
    expected = (
        ((-2.1, 1.1, 2.6), (2.1, 1.1, 2.6), (0, 0.45, 3.2)),
        ((2.08, 1.1, 1.75), (2.08, 1.1, -1.75), (2.56, 0.45, 0)),
    )
    for result, positions in zip(results, expected, strict=True):
        assert result.instance is not None and result.proof is not None, result.questions
        assert result.proof.route == "bypass"
        assert result.scene_digest == unchanged and result.request is not None
        assert [tuple(p.pose.position().values()) for p in result.instance.placed] == list(positions)
    assert results[0].instance is not None and results[1].instance is not None
    assert {p.object_id for p in results[0].instance.placed}.isdisjoint(p.object_id for p in results[1].instance.placed)
    assert digest_of(scene) == unchanged


def test_folded_lantern_withholds_edits_when_room_is_too_small(native: NativeSolver) -> None:
    scene = baseline()
    result = fit(scene, replace(room_of(scene), size_mm=(7_900, 5_000, 10_000)), native)
    assert result.questions == ("room dimensions below the template minimum",)
    assert result.request is None and result.instance is None


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--program", required=True, type=Path)
    path = parser.parse_args().program
    scene = baseline()
    result = fit(scene, room_of(scene), NativeSolver(path, sha256_hex(path.read_bytes())))
    assert result.request is not None and result.instance is not None and result.proof is not None, result.questions
    print(json.dumps({"scene": scene, "preview": result.to_json()}, indent=2))


if __name__ == "__main__":
    main()
