"""Compare #233 and the layout study on the same small, native-confirmed candidate set."""

import argparse
import json
from pathlib import Path
from time import perf_counter

from scenographist_ml.canonical import sha256_hex
from scenographist_ml.data.candidates import make
from scenographist_ml.data.scene import Scene, SceneObject, read_op
from scenographist_ml.data.schema import Objective, Task, Timing
from scenographist_ml.design.layouts.search import study
from scenographist_ml.planner.baseline import plan, revision_of
from scenographist_ml.planner.score import WISHES, wishes
from scenographist_ml.planner.solver import NativeSolver

from .fixtures import SCENES, authored
from .measure import point
from .test_study import still


def compare(worker: NativeSolver, name: str) -> dict[str, object]:
    programme = authored(name)
    result = study(programme, worker, expected_revision=programme.revision, seed=14, cap=16, stop=still)

    def centre(x: int, z: int, height: int) -> tuple[float, float, float]:
        return (x - programme.width / 2) / 1000, height / 2000, (z - programme.depth / 2) / 1000

    blocks = tuple(
        SceneObject(
            b.id,
            None,
            b.role,
            "set",
            b.role,
            "box",
            {},
            centre(*b.start, b.height),
            (b.width / 1000, b.depth / 1000, b.height / 1000),
            (0, 0, 0),
            locked=b.locked,
        )
        for b in programme.blocks
    )
    markers = tuple(
        SceneObject(f"wish-{i}", None, f"Wish {i}", "set", "", "camera", {}, centre(*p.at, 2_000), (0.1, 0.1, 0.1), (0, 0, 0), locked=True)
        for i, p in enumerate(programme.preferences)
    )
    scene = Scene(name, programme.revision, "stage", (programme.width / 1000, programme.depth / 1000, programme.ceiling / 1000), blocks + markers)
    candidates = tuple(make(tuple(map(read_op, option.operations))) for option in result.options)
    objectives = tuple(Objective("distance", (pref.target, markers[i].id), 0.0) for i, pref in enumerate(programme.preferences))
    task = Task(scene, "Place the focus and support near their position markers.", (), objectives, Timing(1, {}), candidates)
    mapped = {candidate.id: option for candidate, option in zip(candidates, result.options, strict=True)}
    times: list[float] = []
    ranking: tuple[str, ...] = ()
    for _ in range(20):
        started = perf_counter()
        response = plan(task, revision_of(task), wishes, WISHES)
        times.append((perf_counter() - started) * 1000)
        order = tuple(r.candidate.id for r in response.ranked)
        assert set(order) == mapped.keys() and (not ranking or order == ranking)
        ranking = order
    wanted = candidates[0].id
    return {
        "case": name,
        "programmeSha256": result.programme,
        "cap": 16,
        "offersCompared": len(candidates),
        "seed": 14,
        "layoutOrder": [candidate.id for candidate in candidates],
        "baselineOrder": list(ranking),
        "sameFirst": ranking[0] == wanted,
        "baselinePlannerMs": point(times),
        "baselineChoiceWeightedSquaredMm": mapped[ranking[0]].preference_loss,
        "layoutChoiceWeightedSquaredMm": mapped[wanted].preference_loss,
    }


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--program", required=True, type=Path)
    args = parser.parse_args()
    digest = sha256_hex(args.program.read_bytes())
    worker = NativeSolver(args.program, digest)
    print(
        json.dumps(
            {
                "schema": "scenographist-model.layout-baseline-comparison/v1",
                "nativeSha256": digest,
                "scorer": WISHES,
                "rows": [compare(worker, name) for name in SCENES],
            },
            sort_keys=True,
        )
    )


if __name__ == "__main__":
    main()
