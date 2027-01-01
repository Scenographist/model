"""Original plans and independent survey answers for a two-level rehearsal."""

from dataclasses import replace

from scenographist_ml.canonical import sha256_hex
from scenographist_ml.design.venue.shell import Authorization, OpeningMark, Registration, Room, Section, Source, Vectors, WallMark
from scenographist_ml.dimensions.projection.survey import Mark

PLAN = Source("plan", sha256_hex("synthetic original two-room plan"), 0, "plan")
SECTION_A = Source("section-a", sha256_hex("synthetic first section"), 0, "section")
SECTION_B = Source("section-b", sha256_hex("synthetic independent section"), 0, "section")
HALL = ((100.0, 50.0), (500.0, 50.0), (500.0, 350.0), (100.0, 350.0), (100.0, 50.0))
GALLERY = ((600.0, 50.0), (900.0, 50.0), (900.0, -150.0), (600.0, -150.0), (600.0, 50.0))
HALL_WORLD = ((2.0, 4.0), (6.0, 4.0), (6.0, 7.0), (2.0, 7.0), (2.0, 4.0))
GALLERY_WORLD = ((7.0, 4.0), (10.0, 4.0), (10.0, 6.0), (7.0, 6.0), (7.0, 4.0))


def vectors() -> Vectors:
    hall = Room(
        "hall", "ground", Registration(
            "plan", HALL,
            (Mark("hall-west", (100, 50), (2, 4)), Mark("hall-east", (500, 50), (6, 4))),
            (Mark("hall-check", (400, 250), (5, 6)),), 0.02, 0.002,
        ), HALL, tuple(WallMark(f"hall-{i}", i != 3) for i in range(4)),
        (
            OpeningMark("main-door", "hall-0", "door", ((205, 50), (295, 50))),
            OpeningMark("behind-screen", "hall-1", "door", ((500, 150), (500, 250)), occluded=True),
            OpeningMark("east-window", "hall-1", "window", ((500, 275), (500, 335))),
        ),
        (Section("section-a", "floor", 0, 0, "level-0-staff"), Section("section-a", "height", 3.25, 3.25, "hall-top-staff")),
    )  # fmt: skip
    gallery = Room(
        "gallery", "raised", Registration(
            "plan", GALLERY,
            (Mark("gallery-west", (600, 50), (7, 4)), Mark("gallery-east", (900, 50), (10, 4))),
            (Mark("gallery-check", (800, -100), (9, 5.5)),), 0.02, 0.002, mirrored=True,
        ), GALLERY, tuple(WallMark(f"gallery-{i}", True) for i in range(4)),
        section=(
            Section("section-a", "floor", 0.6, 0.6, "raised-floor-staff"),
            Section("section-a", "height", 2.4, 2.4, "raised-section-1"),
            Section("section-b", "height", 2.8, 2.8, "raised-section-2"),
        ),
    )  # fmt: skip
    return Vectors((hall, gallery))


def authorization(data: Vectors, *sources: Source, revision: str = "venue-fixture:7") -> Authorization:
    return Authorization(
        "synthetic-venue", "fixture", revision, "venue-reconstruction", sha256_hex("synthetic grants"), sources or (PLAN, SECTION_A, SECTION_B),
        data.sha256,
    )  # fmt: skip


def shifted_hall(data: Vectors, shift_m: float, *, replace_checkpoint: bool) -> Vectors:
    a, b = data.rooms
    reg = a.registration

    def shift(mark: Mark) -> Mark:
        return replace(mark, site=(mark.site[0] + shift_m, mark.site[1]))

    u, v = reg.controls
    controls = shift(u), shift(v)
    checked = tuple(shift(m) for m in reg.checkpoints) if replace_checkpoint else reg.checkpoints
    return Vectors((replace(a, registration=replace(reg, controls=controls, checkpoints=checked)), b))
