from dataclasses import replace

import numpy as np
import pytest

from scenographist_ml.canonical import sha256_hex
from scenographist_ml.design.venue.photo import Anchor, check
from scenographist_ml.design.venue.shell import Correction, Proposal, Room, Source, Vectors, current, propose
from scenographist_ml.errors import Refusal
from scenographist_ml.vision.correspondence.views import Noise, View
from scenographist_ml.vision.sandbox import read_isolated

from ...vision.files import pdf
from .bench import staged_pdf
from .fixtures import GALLERY_WORLD, HALL_WORLD, PLAN, SECTION_A, SECTION_B, authorization, shifted_hall, vectors


def result(data: Vectors, *sources: Source, edits: tuple[Correction, ...] = ()) -> Proposal:
    auth = authorization(data, *sources)
    return propose(auth, lambda: auth, lambda: data, corrections=edits)


def test_two_floors_independent_area_orientation_openings_and_residuals() -> None:
    model = result(vectors())
    hall, gallery = model.rooms
    assert (hall.loop_m, gallery.loop_m) == (HALL_WORLD, GALLERY_WORLD)
    assert all(r.loop_m[0] == r.loop_m[-1] for r in model.rooms)
    assert hall.signed_area_m2 == 4 * 3 and gallery.signed_area_m2 == 3 * 2
    assert [r.area_status for r in model.rooms] == ["assumed", "measured"]
    assert [r.floor.metres for r in model.rooms] == [0, 0.6]
    assert hall.height.metres == 3.25
    assert gallery.height.metres is None and gallery.height.status == "disputed"
    assert gallery.height.residual_m == pytest.approx(0.4)
    assert hall.walls[-1].status == "assumed"
    assert max(w.drawing_residual_m for r in model.rooms for w in r.walls) < 1e-12
    assert max(e for r in model.rooms for _, e in r.checkpoint_residuals_m) < 1e-12
    door, hidden, window = hall.openings
    assert door.span_m == ((3.05, 4.0), (3.95, 4.0))
    assert door.host_stations_m == pytest.approx((1.05, 1.95))
    assert door.width_m == pytest.approx(0.9)
    assert window.width_m == pytest.approx(0.6)
    assert hidden.span_m is None and hidden.reason == "OPENING_OCCLUDED"
    assert model.to_json()["authoritative"] is False


def variants(a: Room, b: Room) -> list[tuple[Room, str]]:
    reg = a.registration
    checkpoint = reg.checkpoints[0]
    wrong = replace(checkpoint, site=(checkpoint.site[0], checkpoint.site[1] + 0.4))
    return [
        (replace(a, registration=replace(reg, checkpoints=(wrong,))), "BAD_CHECKPOINT"),
        (replace(a, registration=replace(reg, checkpoints=())), "CHECKPOINT_MISSING"),
        (replace(b, registration=replace(b.registration, mirrored=False)), "PAGE_MIRRORED"),
        (replace(a, boundary=(a.boundary[0], a.boundary[2], a.boundary[1], a.boundary[3], a.boundary[0])), "LOOP_REFUSED"),
    ]


def test_bad_skew_mirror_open_loop_and_unsupported_layer_abstain() -> None:
    a, b = vectors().rooms
    for room, why in variants(a, b):
        (row,) = result(Vectors((room,))).rooms
        assert row.walls == () and row.signed_area_m2 is None and row.reason == why
    missing = replace(a, section=tuple(s for s in a.section if s.feature == "floor"))
    (row,) = result(Vectors((missing,))).rooms
    assert row.height.metres is None and row.height.reason == "MISSING_SECTION"
    (unsupported,) = result(Vectors((a,)), replace(PLAN, supported=False), SECTION_A).rooms
    assert unsupported.reason == "UNSUPPORTED_LAYER" and unsupported.loop_m == ()
    (unsupported,) = result(Vectors((a,)), PLAN, replace(SECTION_A, supported=False)).rooms
    assert unsupported.height.reason == "UNSUPPORTED_LAYER" and unsupported.height.metres is None


def test_bounded_region_and_an_opening_off_its_host() -> None:
    a, _ = vectors().rooms
    points = (*a.boundary[:3], (50, 350), a.boundary[-1])
    (room,) = result(Vectors((replace(a, boundary=points),))).rooms
    assert room.reason == "OUTSIDE_THE_SURVEY"
    bad = replace(a.openings[0], page_span=((205, 60), (295, 60)))
    (room,) = result(Vectors((replace(a, openings=(bad,)),))).rooms
    assert room.openings[0].reason == "OPENING_OUTSIDE_HOST"
    assert room.openings[0].residual_m == pytest.approx(0.1)


def test_anchor_change_invalidates_only_dependent_registration_and_keeps_correction() -> None:
    data = vectors()
    auth = authorization(data)
    edit = Correction(auth.project, auth.scene, "hall-0", (HALL_WORLD[0], HALL_WORLD[1]), "product-edit-1")
    before = result(data, edits=(edit,))
    close = result(shifted_hall(data, 0.01, replace_checkpoint=True), edits=(edit,))
    far = result(shifted_hall(data, 0.25, replace_checkpoint=True), edits=(edit,))
    assert before.rooms[0].walls[0].status == close.rooms[0].walls[0].status == "manual"
    assert far.rooms[0].walls[0].status == "disputed"
    assert all(p.rooms[0].walls[0].correction == edit for p in (before, close, far))
    assert close.rooms[0].registration_sha256 != before.rooms[0].registration_sha256
    assert close.rooms[1].registration_sha256 == before.rooms[1].registration_sha256
    assert not current(before, lambda: close.authorization)
    # A single checkpoint edit invalidates the dependent registration even with the controls unchanged.
    a, b = data.rooms
    checkpoint = replace(a.registration.checkpoints[0], site=(5.001, 6.0))
    one = result(Vectors((replace(a, registration=replace(a.registration, checkpoints=(checkpoint,))), b)))
    assert one.rooms[0].registration_sha256 != before.rooms[0].registration_sha256
    assert one.rooms[1].registration_sha256 == before.rooms[1].registration_sha256
    rejected = result(shifted_hall(data, 0.25, replace_checkpoint=False), edits=(edit,))
    assert rejected.rooms[0].reason == "BAD_CHECKPOINT"
    assert rejected.rooms[0].unregistered_corrections == (edit,)
    assert rejected.rooms[0].walls == ()


def test_withdrawal_and_wrong_digest_never_release() -> None:
    data = vectors()
    auth = authorization(data)

    def never() -> Vectors:
        pytest.fail("vector intake opened without authorization")

    with pytest.raises(Refusal, match="NOT_AUTHORIZED"):
        propose(auth, lambda: None, never)
    grant = iter((auth, None))
    with pytest.raises(Refusal, match="STALE_PROPOSAL"):
        propose(auth, lambda: next(grant), lambda: data)
    with pytest.raises(Refusal, match="SOURCE_DIGEST_MISMATCH"):
        propose(auth, lambda: auth, lambda: shifted_hall(data, 0.01, replace_checkpoint=True))
    assert not current(result(data), lambda: replace(auth, revision="venue-fixture:8"))


def test_calibrated_photo_checks_one_independent_visible_anchor() -> None:
    data = vectors()
    source = Source("registered-photo", sha256_hex("synthetic admitted metric view"), 0, "photo")
    auth = authorization(data, PLAN, SECTION_A, SECTION_B, source)
    view = View(
        auth.scene, auth.revision, source.sha256, 4, 4, (2.0, 1.5, 1.5),
        np.eye(3), np.zeros(3), 0.1, np.full((4, 4), 2.0), np.ones((4, 4), dtype=int),
        {1: "wall"}, {1: "opaque"}, Noise(), auth.purpose, auth.grant,
    )  # fmt: skip
    anchor = Anchor(source, view.camera_sha256(), (1.5, 1.5), (0, 0, -2), "survey-front-wall", 1, 0.02, 0.05)
    assert check(auth, lambda: auth, anchor, lambda: view, view.camera_sha256).site_error_m == 0
    assert check(auth, lambda: auth, anchor, lambda: replace(view, depth=None), view.camera_sha256).reason == "DEPTH_MISSING"
    assert check(auth, lambda: auth, replace(anchor, object_id=2), lambda: view, view.camera_sha256).reason == "ANCHOR_OCCLUDED_OR_UNIDENTIFIED"
    wrong = replace(anchor, independent_site_m=(0.2, 0, -2))
    assert check(auth, lambda: auth, wrong, lambda: view, view.camera_sha256).reprojection_error_px == pytest.approx(0.2)

    def unopened() -> View:
        pytest.fail("unknown or withdrawn image should not be opened")

    assert check(auth, lambda: auth, replace(anchor, camera_sha256=None), unopened, view.camera_sha256).reason == "LENS_UNKNOWN"
    with pytest.raises(Refusal, match="NOT_AUTHORIZED"):
        check(auth, lambda: None, anchor, unopened, view.camera_sha256)
    with pytest.raises(Refusal, match="STALE_VIEW"):
        check(auth, lambda: auth, anchor, lambda: view, lambda: "different")


def test_isolated_pdf_handoff_and_optional_layer_refusal() -> None:
    source, data = staged_pdf()
    (hall,) = result(data, source, SECTION_A).rooms
    assert hall.loop_m == HALL_WORLD
    assert hall.signed_area_m2 == 12
    optional = pdf("/OC /Layer1 BDC 50 275 m 250 275 l S EMC")
    with pytest.raises(Refusal, match="PDF_REFUSED"):
        read_isolated(lambda: optional, sha256_hex(optional), lambda: True, "pdf", 0)
