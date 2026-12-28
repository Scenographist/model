"""Places on a plan, cameras, recognized words, and rights that end while a file is read."""

import json
import math
import time
import zlib
from dataclasses import replace
from pathlib import Path
from typing import Any

import numpy as np
import pytest

from scenographist_ml.canonical import canonical
from scenographist_ml.errors import Refusal
from scenographist_ml.vision import sandbox
from scenographist_ml.vision.align import Pair, align
from scenographist_ml.vision.camera import Camera, Pose, Sight, check_cameras, find_pose, project
from scenographist_ml.vision.decode import decode_pdf
from scenographist_ml.vision.frame import Frame, to_source
from scenographist_ml.vision.measure import Abstained, Evidence, evidence, measure
from scenographist_ml.vision.observe import SIGMA, Source, observations, observe
from scenographist_ml.vision.ocr import Word, load_reader, with_words
from scenographist_ml.vision.sandbox import read_isolated

from .files import PLAN, drawing, line, pdf, png, words
from .test_reading import refused, source, yes

CASES = json.loads((Path(__file__).resolve().parents[3] / "contracts/ml/vision/align-cases.v1.json").read_text())
PAGE = Source("asset-1", "a" * 64, "pdf", 0, "plan", "project-1")
SCENE = "b" * 64


def camera(c: dict[str, Any]) -> Camera:
    p = c["position"]
    return Camera(c["id"], c["fx"], c["fy"], c["cx"], c["cy"], (p["x"], p["y"], p["z"]), c["yawDeg"], c["pitchDeg"])


CAMERAS = {c["id"]: camera(c) for c in CASES["cameras"]}


def test_the_shared_cases() -> None:
    for c in CASES["frames"]:
        crops = [(b["x"], b["y"], b["width"], b["height"]) for b in c["crops"]]
        assert to_source((c["point"]["x"], c["point"]["y"]), Frame(**c["frame"]), crops) == pytest.approx((c["upright"]["x"], c["upright"]["y"]))
    for c in CASES["projections"]:
        got, p = project(CAMERAS[c["camera"]], (c["point"]["x"], c["point"]["y"], c["point"]["z"])), c["pixel"]
        assert got == (pytest.approx((p["x"], p["y"])) if p else None)
    for c in CASES["claims"]:
        sights = [Sight(s["name"], (s["x"], s["y"], s["z"]), (s["px"], s["py"]), c["sigma"]) for s in c["sights"]]
        answer = check_cameras([CAMERAS[i] for i in c["cameras"]], sights)
        assert answer.reason == c["reason"], c["name"]
        assert c["camera"] is None or answer.fits[0].camera == c["camera"]


@pytest.mark.parametrize(("frame", "crops", "point", "code"), [
    (Frame(0, 5), [], (0, 0), "FRAME_REFUSED"), (Frame(5, 5, orientation=9), [], (0, 0), "FRAME_REFUSED"),
    (Frame(5, 5), [(0, 0, 6, 1)], (0, 0), "CROP_REFUSED"),
    (Frame(5, 5), [(0, 0, 4, 4), (0, 0, 5, 1)], (0, 0), "CROP_REFUSED"), (Frame(5, 5), [(0, 0, math.nan, 1)], (0, 0), "CROP_REFUSED"),
    (Frame(5, 5), [(0, 0, 2, 2)], (3, 0), "POINT_REFUSED"), (Frame(5, 5), [], (math.nan, 0), "POINT_REFUSED"),
])  # fmt: skip
def test_frames_that_can_not_be(frame: Frame, crops: Any, point: Any, code: str) -> None:
    with refused(code):
        to_source(point, frame, crops)


def floor(u: float, v: float) -> tuple[float, float]:
    """A plan of 2 cm to the point, turned by 90 degrees: x = -v/50 + 6 and z = u/50 - 4."""
    return -v / 50 + 6, u / 50 - 4


def pair(u: float, v: float, dx: float = 0.0) -> Pair:
    x, z = floor(u, v)
    return Pair((u, v), 0.05, (x + dx, z), 0.005)


FIT, CHECKS = [pair(10, 10), pair(390, 20), pair(200, 290)], [pair(150, 100)]


def test_a_plan_is_put_into_the_scene() -> None:
    t = align(PAGE, SCENE, FIT, CHECKS)
    assert t.metres_per_unit == pytest.approx(0.02) and t.turned_degrees == pytest.approx(90) and t.worst_check < 1e-9
    at = t.place((200, 100), 0.05)
    assert (at.x, at.z) == pytest.approx((4, 0)) and 0.001 < at.sigma < 0.02
    # A point that was read less well is less certain, and one on another page is refused.
    assert t.place((200, 100), 5).sigma == pytest.approx(0.1, rel=0.1)
    found = observations(PAGE, {"marks": [{"kind": "segment", "points": [(100, 100), (200, 100)], "text": ""}]})
    a, b = t.place_line(found[0])
    assert math.dist((a.x, a.z), (b.x, b.z)) == pytest.approx(2)
    with refused("SOURCE_MISMATCH"):
        t.place_line(replace(found[0], source=replace(PAGE, page=1)))
    with refused("OUTSIDE_CALIBRATED_AREA"):
        t.place((390, 290), 0.05)
    text = t.to_json()
    assert text["authoritative"] is False and text["sceneSha256"] == SCENE and t.digest() == align(PAGE, SCENE, FIT, CHECKS).digest()


def test_the_uncertainty_of_a_place_is_neither_too_small_nor_too_large() -> None:
    r = np.random.default_rng(5)
    away = []
    for _ in range(400):
        pairs = [Pair((p.page[0] + r.normal(0, 0.5), p.page[1] + r.normal(0, 0.5)), 0.5,
                      (p.floor[0] + r.normal(0, 0.01), p.floor[1] + r.normal(0, 0.01)), 0.01) for p in FIT]  # fmt: skip
        t = align(PAGE, SCENE, pairs, [replace(CHECKS[0], floor_sigma=1.0)])
        at = t.place((200 + r.normal(0, 0.5), 100 + r.normal(0, 0.5)), 0.5)
        away.append(((at.x - 4) / at.sigma, at.z / at.sigma))
    # For a Gaussian, 68% are within one sigma. sigma is that of the worst direction, so a little more are.
    inside = float((np.abs(np.array(away)) <= 1).mean())
    assert 0.64 <= inside <= 0.8


@pytest.mark.parametrize(("fit", "checks", "view", "code"), [
    (FIT[:2], CHECKS, "plan", "TOO_FEW_PAIRS"), (FIT, [], "plan", "TOO_FEW_PAIRS"), (FIT, CHECKS, "perspective", "NOT_A_PLAN"),
    (FIT, CHECKS, "elevation", "NOT_A_PLAN"), ([pair(10, 10), pair(20, 20), pair(300, 300)], CHECKS, "plan", "DEGENERATE_PAIRS"),
    (FIT, [pair(150, 100, 0.5)], "plan", "RESIDUAL_TOO_LARGE"), ([*FIT, pair(100, 200, 0.5)], CHECKS, "plan", "RESIDUAL_TOO_LARGE"),
    ([FIT[0], *FIT], CHECKS, "plan", "DUPLICATE_PAIR"), (FIT, [FIT[0]], "plan", "DUPLICATE_PAIR"),
    ([replace(FIT[0], page_sigma=0), *FIT[1:]], CHECKS, "plan", "PAIR_REFUSED"),
    ([replace(FIT[0], floor=(math.inf, 0)), *FIT[1:]], CHECKS, "plan", "PAIR_REFUSED"),
    # The same places in a mirror: x keeps its sign and z changes it.
    ([replace(p, floor=(p.floor[0], -p.floor[1])) for p in FIT], [replace(CHECKS[0], floor=(4, 1))], "plan", "MIRRORED"),
])  # fmt: skip
def test_pairs_that_prove_nothing(fit: list[Pair], checks: list[Pair], view: Any, code: str) -> None:
    with refused(code):
        align(replace(PAGE, view=view), SCENE, fit, checks)


TRUE = Camera("cam", 1500, 1500, 960, 540, (1.0, 1.7, 6.0), 8.0, 4.0)
PLACES = [(-2, 0, 0), (2, 0, 0.5), (-1.5, 2.5, -1), (1.8, 2.2, -2), (0, 1, 1), (0.5, 0.2, -3), (-0.7, 1.6, -0.5), (1.2, 1.1, 0.2)]


def sights(noise: float = 0.0, seed: int = 0) -> list[Sight]:
    r, out = np.random.default_rng(seed), []
    for i, p in enumerate(PLACES):
        at = project(TRUE, p)
        assert at
        out.append(Sight(f"p{i}", p, (at[0] + r.normal(0, noise or 1e-12), at[1] + r.normal(0, noise or 1e-12)), noise or 1.0))
    return out


def test_a_camera_is_found_again() -> None:
    s, near = sights(), replace(TRUE, position=(0.4, 1.5, 7.0), yaw=2.0, pitch=0.0)
    pose = find_pose(near, s[:6], s[6:])
    assert isinstance(pose, Pose), pose
    assert pose.camera.position == pytest.approx(TRUE.position, abs=1e-6) and (pose.camera.yaw, pose.camera.pitch) == pytest.approx((8, 4), abs=1e-6)
    assert pose.to_json()["authoritative"] is False and pose.moved_metres == pytest.approx(math.dist((0.4, 1.5, 7.0), TRUE.position), abs=1e-6)
    away = []
    for seed in range(60):
        n = sights(1.0, seed + 1)
        p = find_pose(near, n[:6], n[6:])
        assert isinstance(p, Pose)
        got = (*p.camera.position, p.camera.yaw, p.camera.pitch)
        away += [(a - b) / c for a, b, c in zip(got, (*TRUE.position, TRUE.yaw, TRUE.pitch), p.sigma, strict=True)]
    # The stated uncertainty holds about two in three of 300 errors.
    assert 0.58 <= float((np.abs(away) <= 1).mean()) <= 0.78


def test_a_camera_that_can_not_be_found() -> None:
    s = sights()
    assert find_pose(TRUE, s[:3], s[6:]) == find_pose(TRUE, s[:6], s[6:7]) == "too-few-landmarks"
    assert find_pose(replace(TRUE, position=(0, 1, -9)), s[:6], s[6:]) == "behind-the-camera"
    wrong = [replace(s[6], pixel=(s[6].pixel[0] + 40, s[6].pixel[1])), s[7]]
    assert find_pose(TRUE, s[:6], wrong) == "reprojection-too-large"
    # From one line, the camera could stand anywhere around it.
    row = [Sight(f"r{i}", (i / 10, 1.0, 0.0), project(TRUE, (i / 10, 1.0, 0.0)) or (0, 0), 1.0) for i in range(6)]
    assert find_pose(TRUE, row[:4], row[4:]) in ("too-uncertain", "degenerate-landmarks")
    with refused("DUPLICATE_LANDMARK"):
        find_pose(TRUE, [s[0], s[0], *s[1:5]], s[6:])
    with refused("LANDMARK_REFUSED"):
        check_cameras([TRUE], [replace(s[0], sigma=0), *s[1:]])
    assert check_cameras([TRUE, replace(TRUE, id="twin")], s).reason == "camera-ambiguous"


class Reader:
    name, sha256, kind = "script", "7" * 64, "fixture"

    def read(self, _: Any) -> list[Word]:
        return [Word("4 m", (100, 0, 120, 8), 0.99), Word("3 m", (90, 30, 110, 38), 0.99), Word("Riser", (60, 70, 90, 78), 0.4)]


def test_a_recognized_dimension_sets_no_scale() -> None:
    data = png(drawing())
    reading = read_isolated(lambda: data, source(data).sha256, yes, "png")
    found = observations(source(data), with_words(reading, Reader().read(None), Reader()))  # type: ignore[arg-type]
    lines = [o for o in found if o.kind == "segment"]
    assert [o.label for o in lines] == ["4 m", "3 m", "Riser"] and {(o.label_from, o.read_by) for o in lines} == {("model", "7" * 64)}
    assert lines[0].to_json()["readBy"] == "7" * 64
    assert measure("Riser", "width", found) == Abstained("unconfirmed-text")
    # One of them read by a person is still no second witness. Both are.
    one = observations(source(data), with_words(reading, Reader().read(None), Reader()), {0: "4 m"})  # type: ignore[arg-type]
    assert measure("Riser", "width", one) == Abstained("unconfirmed-text")
    both = observations(source(data), with_words(reading, Reader().read(None), Reader()), {0: "4 m", 1: "3 m"})  # type: ignore[arg-type]
    assert not isinstance(measure("Riser", "width", both), Abstained)
    # A person who reads something else is not overruled, and does not overrule.
    with refused("LABEL_CONFLICT"):
        observations(source(data), with_words(reading, Reader().read(None), Reader()), {0: "5 m"})  # type: ignore[arg-type]


def test_a_recognized_word_can_speak_against_a_scale() -> None:
    data = pdf(PLAN + line(50, 150, 250, 150))
    reading = read_isolated(lambda: data, source(data).sha256, yes, "pdf")
    wrong = with_words(reading, [Word("9 m", (140, 143, 160, 149), 0.2)], Reader())  # type: ignore[arg-type]
    assert measure("Riser", "width", observations(source(data, "pdf"), wrong)) == Abstained("contradictory-references")


@pytest.mark.parametrize("word", [
    Word("x", (0, 0, 9999, 1), 0.5), Word("x", (5, 0, 5, 1), 0.5), Word("x", (-1, 0, 5, 1), 0.5), Word("x", (0, 0, math.nan, 1), 0.5),
    Word("x", (0, 0, 5, 5), 1.5), Word("x" * 201, (0, 0, 5, 5), 0.5),
])  # fmt: skip
def test_words_that_can_not_be_true(word: Word) -> None:
    reading = {"width": 260, "height": 120, "marks": []}
    with refused("OCR_REFUSED"):
        with_words(reading, [word], Reader())  # type: ignore[arg-type]
    with refused("MODEL_BLOCKED"):
        load_reader("0" * 64)


def _notes(*texts: str) -> Any:
    # 2 cm to the point is 1:56.69. At 1:50, 200 points are 3.5278 m.
    plan = (line(50, 250, 250, 250) + words(130, 254, "3.5278 m") + line(50, 200, 200, 200) + words(110, 204, "2.6458 m")
            + line(50, 100, 150, 100) + words(90, 104, "Riser") + "".join(words(300, 20 + 20 * i, t) for i, t in enumerate(texts)))  # fmt: skip
    data = pdf(plan)
    return evidence("Riser", "width", observe(source(data, "pdf"), lambda: data, yes))


def test_a_length_says_how_sure_it_is() -> None:
    e = _notes("Scale 1:50")
    assert isinstance(e, Evidence) and e.note == "agrees" and e.found.metres == pytest.approx(1.7639, abs=1e-4)
    text = json.loads(canonical(e.to_json()))
    assert text["interval95"][0] < 1.7639 < text["interval95"][1] and text["authoritative"] is False and len(text["witnesses"]) == 1
    assert _notes().note == "none"
    # Printed on another size of paper, or two notes: a person has to look.
    assert _notes("1:100") == _notes("1:50", "1:20") == Abstained("scale-note-disagrees")
    data = png(drawing())
    named = observe(source(data), lambda: data, yes, {0: "4 m", 1: "3 m", 2: "Riser"})
    assert evidence("Riser", "width", named).note == "none"  # type: ignore[union-attr]
    assert evidence("Riser", "width", named[:1]) == Abstained("target-not-found")


def test_the_reader_is_as_exact_as_it_says() -> None:
    r = np.random.default_rng(1)
    for _ in range(20):
        image, ends = np.full((300, 400), 255, np.uint8), []
        for y in (30, 110, 190):
            a, b, thick = int(r.integers(5, 100)), int(r.integers(150, 390)), int(r.integers(1, 6))
            top = y + int(r.integers(0, 20))
            image[top : top + thick, a:b] = 0
            ends.append(((a, top + thick / 2), (b, top + thick / 2)))
        data = png(image)
        found = sandbox.run_worker(["png", "0"], data)["marks"]
        got = sorted(tuple(map(tuple, m["points"])) for m in found if m["points"][0][1] == m["points"][1][1])
        assert max(math.dist(p, q) for x, y in zip(sorted(ends), got, strict=True) for p, q in zip(x, y, strict=True)) <= SIGMA["png"]


def slow(monkeypatch: pytest.MonkeyPatch, then: str) -> None:
    head = "import sys; sys.path[:0] = {paths!r}; from scenographist_ml.vision.worker import lock_in; lock_in(); "
    monkeypatch.setattr(sandbox, "_START", head + then)


def test_a_right_that_ends_while_the_file_is_read_ends_the_reader(monkeypatch: pytest.MonkeyPatch) -> None:
    slow(monkeypatch, "import time; time.sleep(15)")
    data, start = png(drawing()), time.monotonic()

    def answers() -> bool:
        return time.monotonic() - start < 0.5

    with refused("NOT_AUTHORIZED"):
        read_isolated(lambda: data, source(data).sha256, answers, "png")
    assert time.monotonic() - start < 5


def test_a_reader_that_never_stops_writing(monkeypatch: pytest.MonkeyPatch) -> None:
    slow(monkeypatch, "\nwhile True: sys.stdout.write('x' * 65536)")
    with refused("DECODER_FAILED"):
        sandbox.run_worker([], b"")
    # One that does not look at a large file does not block either.
    slow(monkeypatch, "sys.exit(3)")
    with refused("DECODER_FAILED"):
        sandbox.run_worker([], bytes(20_000_000))


def test_a_packed_page_is_refused_before_it_is_followed() -> None:
    packed = zlib.compress(b"0 0 m 1 1 l S\n" * 700_000, 9)
    page = pdf("PLACEHOLDER")
    head, tail = page.split(b"<< /Length 11 >>\nstream\nPLACEHOLDER\nendstream")
    body = b"<< /Filter /FlateDecode /Length %d >>\nstream\n%s\nendstream" % (len(packed), packed)
    start = head + body + tail.split(b"xref")[0]
    offsets = [start.index(b"%d 0 obj" % n) for n in range(1, 6)]
    table = b"".join(b"%010d 00000 n \n" % o for o in offsets)
    data = start + b"xref\n0 6\n0000000000 65535 f \n" + table + b"trailer\n<< /Size 6 /Root 1 0 R >>\nstartxref\n%d\n%%%%EOF\n" % len(start)
    assert len(data) < 100_000
    with pytest.raises(Refusal, match=r"^PDF_REFUSED: too much on one page"):
        decode_pdf(data, 0)
