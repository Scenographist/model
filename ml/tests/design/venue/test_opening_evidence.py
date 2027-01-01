from dataclasses import replace

import pytest

from scenographist_ml.design.venue.shell import OpeningHeight, Vectors, propose
from scenographist_ml.errors import Refusal

from .fixtures import PLAN, SECTION_A, SECTION_B, authorization, vectors
from .test_shell import result


def test_clearance_is_a_pair_of_independent_measurements() -> None:
    hall, _ = vectors().rooms
    heights = (
        OpeningHeight("main-door", "section-a", 2.10, 2.11, 0.02, "surveyed-door-head"),
        OpeningHeight("behind-screen", "section-b", 2.20, 2.20, 0.01, "second-section"),
    )
    (room,) = result(Vectors((replace(hall, opening_heights=heights),))).rooms
    door, hidden, window = room.openings
    assert door.width_m == pytest.approx(0.90)
    assert door.width_uncertainty_m is not None and door.width_uncertainty_m >= 0.004
    assert door.clear_height is not None
    assert door.clear_height.bounds_m == pytest.approx((2.08, 2.13))
    assert door.clear_height.witnesses == ("surveyed-door-head",)
    assert hidden.width_m is None and hidden.clear_height is not None and hidden.clear_height.status == "measured"
    assert window.clear_height is not None and window.clear_height.reason == "OPENING_HEIGHT_MISSING"


def test_conflicting_withdrawn_and_unregistered_openings_are_visible() -> None:
    hall, _ = vectors().rooms
    first = OpeningHeight("main-door", "section-a", 2.10, 2.10, 0.01, "first")
    second = OpeningHeight("main-door", "section-b", 2.20, 2.20, 0.01, "second")
    data = Vectors((replace(hall, opening_heights=(first, second)),))
    route = result(data).rooms[0].openings[0].clear_height
    assert route is not None and route.status == "disputed" and route.bounds_m is None
    assert route.sources == ("section-a", "section-b")
    retained = result(data, replace(PLAN, supported=False), SECTION_A, SECTION_B).rooms[0]
    assert retained.reason == "UNSUPPORTED_LAYER"
    assert [opening.id for opening in retained.openings] == [opening.id for opening in hall.openings]
    assert all(opening.width_m is None for opening in retained.openings)
    with pytest.raises(Refusal, match="SOURCE_REFUSED"):
        result(data, PLAN, SECTION_A)
    with pytest.raises(Refusal, match="NUMBER_REFUSED"):
        result(Vectors((replace(hall, opening_heights=(replace(first, error_m=-0.01),)),)))


def test_opening_height_changes_the_admitted_vector_digest() -> None:
    hall, _ = vectors().rooms
    first = OpeningHeight("main-door", "section-a", 2.10, 2.10, 0.01, "first")
    data = Vectors((replace(hall, opening_heights=(first,)),))
    grant = authorization(data)
    other = Vectors((replace(hall, opening_heights=(replace(first, metres=2.15),)),))
    with pytest.raises(Refusal, match="SOURCE_DIGEST_MISMATCH"):
        propose(grant, lambda: grant, lambda: other)


def test_section_retains_full_qualified_bounds_and_frame() -> None:
    hall, gallery = vectors().rooms
    floor, ceiling = hall.section
    authored = replace(hall, section=(floor, replace(ceiling, independent_metres=3.26, error_m=0.01)))
    returned, mirrored = result(Vectors((authored, gallery))).rooms
    assert returned.height.metres == 3.25
    assert returned.height.bounds_m == pytest.approx((3.24, 3.27))
    assert returned.height.witnesses == ("hall-top-staff",)
    assert returned.floor.bounds_m == (0, 0)
    assert returned.frame is not None
    assert (returned.frame.source, returned.frame.target) == ("plan:page:0", "fixture:site-xz")
    assert returned.frame.scale_m_per_page_unit == pytest.approx(0.01)
    assert returned.frame.origin_m == pytest.approx((1, 3.5))
    assert mirrored.frame is not None and mirrored.frame.mirrored


def test_independent_section_readings_on_opposite_sides_stay_disputed() -> None:
    hall, _ = vectors().rooms
    floor, first = hall.section
    # The two section marks agree at 3.25 m and each check is within 20 mm
    # of its mark. The independent readings disagree with one another by 30 mm.
    first = replace(first, independent_metres=3.235)
    second = replace(first, source="section-b", independent_metres=3.265, witness="staff-b")
    conflict = replace(hall, section=(floor, first, second))
    height = result(Vectors((conflict,))).rooms[0].height
    assert height.status == "disputed" and height.bounds_m is None and height.metres is None
    assert height.residual_m == pytest.approx(0.03)
    assert height.witnesses == ("hall-top-staff", "staff-b")


def test_declared_section_error_is_digest_bound_and_must_be_finite() -> None:
    hall, _ = vectors().rooms
    floor, height = hall.section
    changed = Vectors((replace(hall, section=(floor, replace(height, error_m=0.01))),))
    legacy = Vectors((hall,))
    grant = authorization(legacy)
    with pytest.raises(Refusal, match="SOURCE_DIGEST_MISMATCH"):
        propose(grant, lambda: grant, lambda: changed)
    for error in (-0.01, float("inf")):
        bad = Vectors((replace(hall, section=(floor, replace(height, error_m=error))),))
        # Admission is itself digest-bound, so a non-finite value can also
        # be refused by the canonical input boundary before validation.
        with pytest.raises(Refusal, match="NUMBER_"):
            result(bad)
