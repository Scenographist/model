"""One independent measured room pair plus authorization and search counterexamples."""

from dataclasses import replace
from typing import Any

import pytest

from scenographist_ml.canonical import Json, digest_of
from scenographist_ml.design.layouts.programme import Rectangle, Zone
from scenographist_ml.design.layouts.search import Study, study
from scenographist_ml.design.layouts.venue import Binding, Scope, bind, study_venue
from scenographist_ml.errors import Refusal
from scenographist_ml.planner.solver import Solver

from .fixtures import authored
from .test_study import still

ROOMS = ("entry-room", "back-room")
PORTALS = {"entry": ("east-jambs",), "alternate": ("alternate-jambs",)}


def surveyed(*, tolerance: float = 0.006, entry_width: float = 1.7, hidden: bool = False, remote_floor: float = 0) -> dict[str, Json]:
    """Site X starts at 2 m and Z at 4 m. The 12 m square divides at site Z=10 m."""
    result: dict[str, Any] = {
        "schema": "scenographist-model.venue-shell/v1",
        "authoritative": False,
        "authorization": {"project": "fixture", "scene": "gallery", "revision": "survey:12", "purpose": "venue-reconstruction"},
        "rooms": [],
    }
    for name, near, far, elevation in ((ROOMS[0], 4, 10, 0), (ROOMS[1], 10, 16, remote_floor)):
        outline = [(2, near), (14, near), (14, far), (2, far), (2, near)]
        walls = [
            {"id": f"{name}-{i}", "status": "measured", "max_error_m": 0.005, "span_m": (first, last)}
            for i, (first, last) in enumerate(zip(outline[:-1], outline[1:], strict=True))
        ]
        doors = []
        if name == ROOMS[0]:
            for id_, x, width in ((PORTALS["entry"][0], 4, entry_width), (PORTALS["alternate"][0], 12, 1.8)):
                occluded = id_ == PORTALS["entry"][0] and hidden
                doors.append(
                    {
                        "id": id_,
                        "kind": "door",
                        "host": walls[2]["id"],
                        "status": "missing" if occluded else "measured",
                        "span_m": None if occluded else ((x - width / 2, 10), (x + width / 2, 10)),
                        "width_uncertainty_m": tolerance,
                        "clear_height": {"status": "measured", "bounds_m": (2.40, 2.45)},
                    }
                )
        result["rooms"].append({
            "id": name, "level": "ground", "loop_m": outline, "area_status": "measured", "reason": None,
            "registration_sha256": digest_of(outline), "walls": walls, "openings": doors,
            "height": {"status": "measured", "metres": 4.2}, "floor": {"status": "measured", "metres": elevation},
        })  # fmt: skip
    return {**result, "sha256": digest_of(result)}


def receipt_scope(proposal: dict[str, Json]) -> Scope:
    return Scope("fixture", "gallery", 7, "survey:12", str(proposal["sha256"]))


def evaluate(proposal: dict[str, Json], worker: Solver) -> tuple[Binding, Study]:
    scope = receipt_scope(proposal)
    return study_venue(
        authored("gallery"), proposal, scope, lambda: scope, worker, room_ids=ROOMS, portal_ids=PORTALS,
        max_wall_error_m=0.01, seed=14, cap=16, stop=still,
    )  # fmt: skip


def test_surveyed_opening_feeds_existing_native_path(worker: Solver) -> None:
    proposal = surveyed()
    binding, report = evaluate(proposal, worker)
    assert binding.site_origin_mm == (2000, 0, 4000)
    assert binding.programme.openings[0].width_bounds == (1688, 1706)
    assert binding.programme.openings[0].height_bounds == (2400, 2450)
    assert len(report.options) == 3
    assert report.coverage is not None
    assert report.coverage.geometric == report.coverage.native_confirmed == 8
    assert report.coverage.catalogue == 8 and report.coverage.unvisited == 0
    assert all(option.plan["shellEvidence"] == proposal["sha256"] for option in report.options)
    assert all(option.native_confirmation for option in report.options)


def test_an_uncertain_fixed_opening_proves_only_a_conflict_beyond_its_upper_bound(worker: Solver) -> None:
    _, borderline = evaluate(surveyed(entry_width=0.85), worker)
    assert borderline.status == "unmeasured" and borderline.witness[0].rule == "opening-undecided"
    _, occluded = evaluate(surveyed(hidden=True), worker)
    assert occluded.status == "unmeasured" and occluded.witness[0].rule == "opening-undecided"
    _, narrow = evaluate(surveyed(entry_width=0.80), worker)
    assert narrow.status == "infeasible" and narrow.witness[0].measured_mm == 806


def test_binds_only_current_scope_and_preserves_a_split_level_as_unusable(worker: Solver) -> None:
    proposal = surveyed(remote_floor=0.6)
    with pytest.raises(Refusal, match="VENUE_GEOMETRY"):
        evaluate(proposal, worker)
    original = surveyed()
    scope = receipt_scope(original)
    with pytest.raises(Refusal, match="STALE_VENUE"):
        bind(
            authored("gallery"), original, replace(scope, revision=8),
            room_ids=ROOMS, portal_ids=PORTALS, max_wall_error_m=0.01,
        )  # fmt: skip
    with pytest.raises(Refusal, match="VENUE_OPENINGS"):
        bind(authored("gallery"), original, scope, room_ids=ROOMS, portal_ids={"entry": PORTALS["entry"]}, max_wall_error_m=0.01)
    grants = iter((scope, None))
    with pytest.raises(Refusal, match="STALE_VENUE"):
        study_venue(
            authored("gallery"), original, scope, lambda: next(grants), worker,
            room_ids=ROOMS, portal_ids=PORTALS, max_wall_error_m=0.01, seed=14, cap=16, stop=still,
        )  # fmt: skip


def test_catalogue_budget_and_zone_rejections_cannot_prove_infeasibility(worker: Solver) -> None:
    programme = authored("gallery")
    zone = Zone("display-zone", "focus", Rectangle(3_900, 2_800, 5_100, 3_800))
    report = study(replace(programme, zones=(zone,)), worker, expected_revision=7, seed=14, cap=16, stop=still)
    assert report.status == "alternatives"
    assert report.coverage is not None
    assert dict(report.coverage.rejection_counts)["functional-zone"] == 4
    assert all(
        next(block for block in option.blockout if block["id"] == "focus")["boundsMm"] == [3900, 2800, 5100, 3800] for option in report.options
    )
    small = study(replace(programme, zones=(zone,)), worker, expected_revision=7, seed=0, cap=1, stop=still)
    assert small.status == "exhausted" and not small.options
    assert small.coverage is not None and small.coverage.unvisited == 7
    unreachable = replace(zone, bounds=Rectangle(800, 800, 2000, 2000))
    none = study(replace(programme, zones=(unreachable,)), worker, expected_revision=7, seed=14, cap=16, stop=still)
    assert none.status == "exhausted" and none.witness[0].rule == "functional-zone"
    assert none.coverage is not None and none.coverage.unvisited == none.coverage.geometric == 0
