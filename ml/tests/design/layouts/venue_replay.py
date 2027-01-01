"""Replay a real venue producer beside the layout consumer using the original survey below."""

import argparse
import json
from dataclasses import asdict
from hashlib import sha256
from importlib import import_module
from pathlib import Path

from scenographist_ml.canonical import sha256_hex
from scenographist_ml.design.layouts.venue import Scope, study_venue
from scenographist_ml.dimensions.projection.survey import Mark
from scenographist_ml.planner.solver import NativeSolver

from .fixtures import authored
from .test_venue import PORTALS, ROOMS


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--program", required=True, type=Path)
    args = parser.parse_args()
    # The producer is distributed by the independent #452 change.
    venue = import_module("scenographist_ml.design.venue.shell")
    plan = venue.Source("plan", sha256_hex("original squared exhibition plan"), 0, "plan")
    wall_section = venue.Source("section", sha256_hex("original doorway section"), 0, "section")
    rooms = []
    for name, near, far in ((ROOMS[0], 4, 10), (ROOMS[1], 10, 16)):
        ring = ((2, near), (14, near), (14, far), (2, far), (2, near))
        controls = (Mark(f"{name}-left", ring[0], ring[0]), Mark(f"{name}-right", ring[1], ring[1]))
        held = Mark(f"{name}-check", (9, far - 1), (9, far - 1))
        registration = venue.Registration(plan.id, ring, controls, (held,), 0.02, 0.003)
        walls = tuple(venue.WallMark(f"{name}-{i}", True) for i in range(4))
        sections = (
            venue.Section(wall_section.id, "floor", 0.0, 0.0, f"{name}-floor"),
            venue.Section(wall_section.id, "height", 4.2, 4.2, f"{name}-ceiling"),
        )
        openings = heights = ()
        if name == ROOMS[0]:
            doors = ((PORTALS["entry"][0], 3.15, 4.85), (PORTALS["alternate"][0], 11.1, 12.9))
            openings = tuple(venue.OpeningMark(id_, walls[2].id, "door", ((left, far), (right, far))) for id_, left, right in doors)
            heights = tuple(venue.OpeningHeight(id_, wall_section.id, 2.43, 2.44, 0.02, f"{id_}-head") for id_, _, _ in doors)
        rooms.append(venue.Room(name, "ground", registration, ring, walls, openings, sections, heights))
    vectors = venue.Vectors(tuple(rooms))
    authorization = venue.Authorization(
        "fixture", "gallery", "survey:12", "venue-reconstruction", sha256_hex("original scope"), (plan, wall_section), vectors.sha256,
    )  # fmt: skip
    live = lambda: authorization  # noqa: E731 - test witness for a fixed authorised survey
    model = venue.propose(authorization, live, lambda: vectors)
    package = model.to_json()
    scope = Scope("fixture", "gallery", 7, authorization.revision, package["sha256"])
    path: Path = args.program
    program_sha = sha256(path.read_bytes()).hexdigest()
    binding, report = study_venue(
        authored("gallery"), package, scope, lambda: scope if venue.current(model, live) else None, NativeSolver(path, program_sha),
        room_ids=ROOMS, portal_ids=PORTALS, max_wall_error_m=0.01, seed=14, cap=16, stop=lambda: None,
    )  # fmt: skip
    assert binding.site_origin_mm == (2000, 0, 4000)
    assert report.status == "alternatives" and len(report.options) == 3
    assert report.coverage is not None and report.coverage.native_confirmed == 8
    print(
        json.dumps(
            {
                "schema": "scenographist-model.layout-study/v1",
                "nativeSha256": program_sha,
                "rows": [{"input": asdict(binding.programme), "study": asdict(report)}],
            }
        )
    )


if __name__ == "__main__":
    main()
