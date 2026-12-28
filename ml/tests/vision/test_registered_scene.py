import json
import math
import tracemalloc
from collections.abc import Callable
from dataclasses import replace
from fractions import Fraction
from functools import cache, partial
from pathlib import Path
from typing import Any

import numpy as np
import pytest

from scenographist_ml.errors import Refusal
from scenographist_ml.evaluation import registered_scene as r

FILE = Path(__file__).parents[3] / "contracts/vision/registered-scene.v1.json"
CONTRACT = r.load_scenes(FILE)
SCENES = [s["id"] for s in CONTRACT["scenes"]]


def scene(name: str) -> dict[str, Any]:
    return r.scene_of(CONTRACT, name)


def box(center: list[float], size: list[float], yaw: float = 0) -> dict[str, Any]:
    return {"center": center, "size": size, "yawDeg": yaw}


def simple(*boxes: dict[str, Any]) -> dict[str, Any]:
    """Boxes seen from the origin along -Z, with a focal length of 100 pixels and the middle in the middle."""
    camera = {"worldFromCamera": np.eye(4).tolist(), "fx": 100, "fy": 100, "cx": 160, "cy": 120, "near": 0.1, "far": 100}
    objects = [{"id": i + 1, "name": f"o{i + 1}", "color": [0.5, 0.5, 0.5], "boxes": [b]} for i, b in enumerate(boxes)]
    return r.changed({"id": "simple", "objects": objects, "lights": [], "camera": camera})


def without(s: dict[str, Any], name: str) -> dict[str, Any]:
    """The object goes, and nobody else gets its number."""
    return r.changed(s, objects=[{**o, "boxes": [box([0, -50, 60], [0.1, 0.1, 0.1])]} if o["name"] == name else o for o in s["objects"]])


def moved_camera(s: dict[str, Any], metres: float) -> dict[str, Any]:
    m = [list(row) for row in s["camera"]["worldFromCamera"]]
    m[0][3] += metres
    return r.changed(s, camera={**s["camera"], "worldFromCamera": m})


def opened(s: dict[str, Any]) -> dict[str, Any]:
    """A window that nobody asked for, in the left half of the wall of `doorway`."""
    wall = s["objects"][1]
    left = [
        box([-2.5, 1.35, 0], [1, 2.7, 0.2]),
        box([-1, 1.35, 0], [1, 2.7, 0.2]),
        box([-1.75, 0.5, 0], [0.5, 1, 0.2]),
        box([-1.75, 2.1, 0], [0.5, 1.2, 0.2]),
    ]
    return r.changed(s, objects=[s["objects"][0], {**wall, "boxes": [*left, *wall["boxes"][1:]]}, *s["objects"][2:]])


def shown_as(c: r.Capture, other: dict[str, Any]) -> r.Capture:
    """Passes of a changed scene, in the size and under the revision of the right ones."""
    return replace(r.analytic(other, c.width, c.height), revision=c.revision)


@cache
def right(name: str, width: int = 320) -> Any:
    """The right passes, worked out once. Nobody can change them."""
    c = r.analytic(scene(name), width, width * 3 // 4)
    for channel in r.CHANNELS:
        getattr(c, channel).setflags(write=False)
    return c


def judge(s: dict[str, Any], c: r.Capture) -> dict[str, Any]:
    return r.evaluate(CONTRACT, s, c, right(s["id"], c.width) if c.width in (320, 640) else None)


def refused(code: str, act: Callable[[], object]) -> None:
    with pytest.raises(Refusal) as caught:
        act()
    assert caught.value.code == code


def test_sums_done_by_hand() -> None:
    # A wall whose front is 5 m away and 2 m wide: 2 * 100 / 5 = 40 pixels wide, from column 140 to 179.
    s = simple(box([0, 0, -5.5], [2, 1, 1]))
    seen = r.trace(s, 320, 240)
    rows, columns = np.nonzero(seen.object)
    assert [int(v) for v in (columns.min(), columns.max(), rows.min(), rows.max())] == [140, 179, 110, 129]
    assert (seen.depth[110:130, 140:180] == 5).all()
    assert (seen.normal[110:130, 140:180] == [0, 0, 1]).all()
    assert r.project(s, (1, 0.5, -5), 320, 240) == (180, 110, 5)
    assert r.project(s, (1, 0.5, -5), 640, 480) == (360, 220, 5)
    # A floor 1 m below the eye: the ray through row 200 falls 0.805 per metre, so it lands 1 / 0.805 m away.
    floor = r.trace(simple(box([0, -1.5, 0], [100, 1, 100])), 320, 240)
    assert floor.depth[200, 7] == pytest.approx(1 / 0.805, abs=1e-12)
    assert (floor.normal[200, 7] == [0, 1, 0]).all()
    # A cube turned by 45 degrees shows an edge: 0.7071 m nearer than its middle, with a face on either side.
    edge = r.trace(simple(box([0, 0, -5], [1, 1, 1], 45)), 320, 240)
    half = math.sqrt(0.5)
    assert edge.normal[120, 159] == pytest.approx([-half, 0, half])
    assert edge.normal[120, 160] == pytest.approx([half, 0, half])
    assert edge.depth[120, 160] == pytest.approx((5 - half) / (1 - 0.005), abs=1e-12)


def test_a_ray_level_with_a_face_and_clipping() -> None:
    # Column 160 of a picture whose principal point lies half a pixel to the right looks straight ahead.
    s = simple(box([0, 0, -5], [2, 2, 2]))
    s = r.changed(s, camera={**s["camera"], "cx": 160.5, "cy": 120.5})
    assert r.trace(s, 320, 240).depth[120, 160] == 4
    beside = r.changed(simple(box([1.5, 0, -5], [1, 2, 2])), camera=s["camera"])
    assert r.trace(beside, 320, 240).object[120, 160] == 0
    far = r.changed(s, camera={**s["camera"], "far": 3.9})
    assert not r.trace(far, 320, 240).object.any()


@pytest.mark.parametrize("name", SCENES)
def test_equals_exact_fractions(name: str) -> None:
    """The same question asked in another way: six half spaces per box, in fractions, without rounding."""
    s, camera = scene(name), scene(name)["camera"]
    seen, m = r.trace(s, 320, 240), [[Fraction(v) for v in row] for row in camera["worldFromCamera"]]
    edges = np.argwhere(np.diff(seen.surface, axis=1))
    rng = np.random.default_rng(292)
    picks = [*rng.integers((0, 0), (240, 320), (60, 2)), *edges[rng.integers(0, len(edges), 60)]]
    for row, column in picks:
        eye = [Fraction(2 * int(column) + 1, 2) - Fraction(camera["cx"]), Fraction(camera["cy"]) - Fraction(2 * int(row) + 1, 2)]
        ray = [m[i][0] * eye[0] / camera["fx"] + m[i][1] * eye[1] / camera["fx"] - m[i][2] for i in range(3)]
        best, owner = None, 0
        for o in s["objects"]:
            for b in o["boxes"]:
                c, sn = Fraction(math.cos(math.radians(b["yawDeg"]))), Fraction(math.sin(math.radians(b["yawDeg"])))
                low, high = Fraction(0), Fraction(1000)
                axes = ((c, Fraction(0), -sn), (Fraction(0), Fraction(1), Fraction(0)), (sn, Fraction(0), c))
                for axis, size in zip(axes, b["size"], strict=True):
                    there = sum((a * (m[i][3] - Fraction(b["center"][i])) for i, a in enumerate(axis)), Fraction(0))
                    speed = sum((a * v for a, v in zip(axis, ray, strict=True)), Fraction(0))
                    for sign in (1, -1):
                        room = Fraction(size) / 2 - sign * there
                        if sign * speed > 0:
                            high = min(high, room / (sign * speed))
                        elif sign * speed < 0:
                            low = max(low, room / (sign * speed))
                        elif room < 0:
                            high = Fraction(-1)
                if low <= high and (best is None or low < best):
                    best, owner = low, o["id"]
        assert seen.object[row, column] == owner, (row, column)
        assert seen.depth[row, column] == pytest.approx(float(best or 0), rel=1e-12)


def test_corners_lie_on_the_outline() -> None:
    s = scene("tilted")
    seen, block = r.trace(s, 640, 480), s["objects"][3]["boxes"][0]
    c, sn = math.cos(math.radians(50)), math.sin(math.radians(50))
    corners = [
        r.project(s, (-1.3 + x * c + z * sn, y, -0.9 - x * sn + z * c), 640, 480) for x in (-0.25, 0.25) for y in (0, 0.8) for z in (-0.25, 0.25)
    ]
    rows, columns = np.nonzero(seen.object == 4)
    assert columns.min() == pytest.approx(min(p[0] for p in corners), abs=1)
    assert columns.max() + 1 == pytest.approx(max(p[0] for p in corners), abs=1)
    assert rows.min() == pytest.approx(min(p[1] for p in corners), abs=1)
    assert block["size"][1] == 0.8


@pytest.mark.parametrize("width", [320, 640])
@pytest.mark.parametrize("name", SCENES)
def test_an_unchanged_replay_is_the_same(name: str, width: int) -> None:
    s = scene(name)
    out = judge(s, right(name, width))
    assert out["geometry"]["verdict"] == "same"
    assert out["geometry"]["objects"]["recall"] == 1
    assert out["appearance"]["verdict"] == "same"
    assert out["evidence"] == "synthetic"


type Fault = Callable[[dict[str, Any], Any], r.Capture]


def along_the_ray(s: dict[str, Any], c: Any) -> r.Capture:
    f = s["camera"]["fx"] * c.width / 320
    x, y = (np.arange(c.width) + 0.5 - c.width / 2) / f, (np.arange(c.height) + 0.5 - c.height / 2) / f
    out: r.Capture = replace(c, depth=(c.depth * np.sqrt(1 + x**2 + y[:, None] ** 2)).astype(np.float32))
    return out


def in_the_open(s: dict[str, Any]) -> dict[str, Any]:
    return r.changed(s, objects=[*s["objects"][:3], {**s["objects"][3], "boxes": [box([-1, 0.3, 1.5], [0.6, 0.6, 0.6])]}])


FAULTS: dict[str, tuple[str, Fault, set[str]]] = {
    "camera moved by 2 cm": ("doorway", lambda s, c: shown_as(c, moved_camera(s, 0.02)), {"DEPTH_DIFFERS"}),
    "camera moved by 20 cm": ("stage", lambda s, c: shown_as(c, moved_camera(s, 0.2)), {"DEPTH_DIFFERS", "MASK_DIFFERS", "OUTLINE_MOVED"}),
    "two cubes have each other's number": (
        "twins",
        lambda _, c: replace(c, object=np.array([0, 1, 3, 2, 4, 5, 6])[c.object]),
        {"OBJECT_MISSING", "MASK_DIFFERS", "OUTLINE_MOVED"},
    ),
    "the lamp is gone": ("stage", lambda s, c: shown_as(c, without(s, "lamp housing")), {"OBJECT_MISSING", "DEPTH_DIFFERS", "SURFACE_OPENED"}),
    "normals point away": ("doorway", lambda _, c: replace(c, normal=-c.normal), {"NORMALS_DIFFER"}),
    "normals in the camera's axes": (
        "tilted",
        lambda s, c: replace(c, normal=(c.normal @ np.array(s["camera"]["worldFromCamera"])[:3, :3]).astype(np.float32)),
        {"NORMALS_DIFFER"},
    ),
    "depth in millimetres": ("tilted", lambda _, c: replace(c, depth=c.depth * np.float32(1000)), {"DEPTH_DIFFERS", "SURFACE_OPENED"}),
    "depth along the ray": ("doorway", along_the_ray, {"DEPTH_DIFFERS"}),
    "upside down": (
        "doorway",
        lambda _, c: replace(c, depth=c.depth[::-1], normal=c.normal[::-1], object=c.object[::-1]),
        {"OBJECT_MISSING", "MASK_DIFFERS", "OUTLINE_MOVED", "DEPTH_DIFFERS", "NORMALS_DIFFER"},
    ),
    "a window that nobody asked for": ("doorway", lambda s, c: shown_as(c, opened(s)), {"SURFACE_OPENED", "OUTLINE_MOVED", "DEPTH_DIFFERS"}),
    "the hidden crate stands in the open": ("doorway", lambda s, c: shown_as(c, in_the_open(s)), {"OBJECT_ADDED", "SURFACE_ADDED"}),
}


@pytest.mark.parametrize("width", [320, 640])
@pytest.mark.parametrize("fault", FAULTS)
def test_a_fault_in_the_geometry_is_found_by_its_own_check(fault: str, width: int) -> None:
    name, spoil, codes = FAULTS[fault]
    s = scene(name)
    out = judge(s, spoil(s, right(name, width)))["geometry"]
    assert out["verdict"] == "different"
    assert codes <= set(out["codes"]), out["codes"]


def rolled(s: dict[str, Any], degrees: float) -> dict[str, Any]:
    a, m = math.radians(degrees), np.array(s["camera"]["worldFromCamera"])
    m[:3, :3] = m[:3, :3] @ np.array([[math.cos(a), -math.sin(a), 0], [math.sin(a), math.cos(a), 0], [0, 0, 1]])
    return r.changed(s, camera={**s["camera"], "worldFromCamera": m.tolist()})


@pytest.mark.parametrize("name", SCENES)
def test_a_moved_camera_is_told_from_a_changed_scene(name: str) -> None:
    s, c = scene(name), right(name)
    aside = r.why_different(CONTRACT, s, shown_as(c, moved_camera(s, 0.2)))
    assert (aside["cause"], aside["movedMetres"]) == ("camera", pytest.approx(0.2, abs=0.002))
    assert aside["turnedDegrees"] < 0.1
    turned = r.why_different(CONTRACT, s, shown_as(c, rolled(s, 5)))
    assert (turned["cause"], turned["turnedDegrees"]) == ("camera", pytest.approx(5, abs=0.05))
    assert turned["movedMetres"] < 0.01


def test_a_shifted_lens_is_found_and_not_called_a_moved_camera() -> None:
    s = scene("tilted")
    middle = r.changed(s, camera={**s["camera"], "cx": 160, "cy": 120})
    out = r.why_different(CONTRACT, s, shown_as(right("tilted"), middle))
    assert out["cause"] == "camera and lens"
    assert out["lensPixels"] == {"fx": pytest.approx(0, abs=0.5), "cx": pytest.approx(11.5, abs=0.5), "cy": pytest.approx(-11.25, abs=0.5)}


@pytest.mark.parametrize("fault", [f for f in FAULTS if not f.startswith("camera moved")])
def test_no_camera_is_blamed_for_another_fault(fault: str) -> None:
    name, spoil, _ = FAULTS[fault]
    s = scene(name)
    assert r.why_different(CONTRACT, s, spoil(s, right(name)))["cause"] == "open"


def test_a_moved_object_and_a_moved_camera_together_stay_open() -> None:
    s, c = scene("stage"), right("stage")
    both = moved_camera(without(s, "lamp housing"), 0.1)
    assert r.why_different(CONTRACT, s, shown_as(c, both))["cause"] == "open"
    assert r.why_different(CONTRACT, s, replace(c, depth=None))["cause"] == "open"


def test_the_measures_say_how_far() -> None:
    s, c = scene("tilted"), right("tilted", 320)
    assert judge(s, replace(c, depth=c.depth * np.float32(1000)))["geometry"]["depth"]["scale"] == pytest.approx(1000, rel=1e-4)
    assert judge(s, replace(c, normal=-c.normal))["geometry"]["normal"]["error"]["median"] == pytest.approx(180)
    # Everything three pixels to the right.
    aside = judge(s, replace(c, object=np.pad(c.object, ((0, 0), (3, 0)), mode="edge")[:, :320]))["geometry"]["objects"]
    assert {o["object"]: o["outlinePixels"] for o in aside["objects"]}["box"] == 3
    # A turn by one degree about a line in the surface.
    a = math.radians(1)
    turned = (c.normal @ np.array([[1, 0, 0], [0, math.cos(a), math.sin(a)], [0, -math.sin(a), math.cos(a)]])).astype(np.float32)
    assert judge(s, replace(c, normal=turned))["geometry"]["normal"]["error"]["max"] == pytest.approx(1, abs=1e-4)


def test_one_small_wrong_object_is_not_lost_in_a_large_floor() -> None:
    s, c = scene("stage"), right("stage", 640)
    depth = c.depth.copy()
    depth[c.object == 5] += 0.01
    out = judge(s, replace(c, depth=depth))["geometry"]
    assert out["codes"] == ["DEPTH_DIFFERS"]
    assert {k for k, v in out["depth"]["shareWithin"].items() if v < 1} == {"lamp housing"}


@pytest.mark.parametrize("name", SCENES)
def test_a_new_colour_is_no_new_geometry(name: str) -> None:
    s = scene(name)
    painted = r.changed(s, objects=[*s["objects"][:1], {**s["objects"][1], "color": [0.9, 0.1, 0.1]}, *s["objects"][2:]])
    out = judge(s, shown_as(right(name), painted))
    assert out["geometry"]["verdict"] == "same"
    assert out["appearance"]["verdict"] == "changed"
    assert [k for k, v in out["appearance"]["colourDifference"].items() if v > 0.02] == [s["objects"][1]["name"]]


@pytest.mark.parametrize("channel", ["depth", "normal", "object"])
def test_a_channel_that_is_missing_or_empty_has_no_score(channel: str) -> None:
    s, c = scene("doorway"), right("doorway", 320)
    key = "objects" if channel == "object" else channel
    data = getattr(c, channel)
    for empty, gap in ((None, "MISSING"), (np.zeros_like(data), "EMPTY"), (np.full_like(data, data[200, 100]), "EMPTY")):
        # One number everywhere is a legal picture of one object, and a wrong one.
        if channel == "object" and gap == "EMPTY" and empty is not None and empty.any():
            assert judge(s, replace(c, object=empty))["geometry"]["verdict"] == "different"
            continue
        out = judge(s, replace(c, **{channel: empty}))["geometry"]
        assert out["verdict"] == "incomplete"
        assert out["gaps"] == [f"CHANNEL_{gap}:{channel}"]
        assert out[key] is None
    # A gap does not hide a fault in another channel.
    other = "normal" if channel != "normal" else "depth"
    assert judge(s, replace(c, **{channel: None, other: np.roll(getattr(c, other), 40, 0)}))["geometry"]["verdict"] == "different"


def test_a_picture_alone_says_nothing_about_geometry() -> None:
    s = scene("twins")
    c = replace(right("twins"), depth=None, normal=None, object=None)
    out = judge(s, c)
    assert out["geometry"]["verdict"] == "incomplete"
    assert out["appearance"]["verdict"] == "same"
    assert r.evaluate(CONTRACT, s, c)["appearance"]["verdict"] == "not-judged"
    dark = replace(c, rgb=np.zeros((240, 320, 3), np.float32))
    assert judge(s, dark)["appearance"]["verdict"] == "not-judged"
    assert judge(s, replace(c, rgb_kind="lit"))["appearance"]["verdict"] == "not-judged"


def test_refuses_what_it_cannot_judge() -> None:
    s, c = scene("doorway"), right("doorway", 320)
    spoiled = c.depth.copy()
    spoiled[3, 4] = np.nan
    long = c.normal * np.float32(1.1)
    cases: list[tuple[str, r.Capture]] = [
        ("REVISION_MISMATCH", replace(c, revision="0" * 64)),
        ("SCENE_MISMATCH", replace(c, scene="stage")),
        ("SHAPE_MISMATCH", replace(c, depth=c.depth[:-1])),
        ("SHAPE_MISMATCH", replace(c, rgb=c.rgb[..., :2])),
        ("SAMPLES_INVALID", replace(c, depth=spoiled)),
        ("SAMPLES_INVALID", replace(c, depth=-c.depth)),
        ("SAMPLES_INVALID", replace(c, normal=long)),
        ("SAMPLES_INVALID", replace(c, object=c.object + 9)),
        ("SAMPLES_INVALID", replace(c, object=c.object.astype(np.float32))),
        ("SAMPLES_INVALID", replace(c, rgb=np.full_like(c.rgb, np.inf))),
        ("CAPTURE_INVALID", replace(c, rgb_kind="photo")),
        ("SIZE_UNKNOWN", replace(c, width=300, height=225)),
        ("RASTER_TOO_LARGE", replace(c, width=6400, height=4800)),
    ]
    for code, capture in cases:
        refused(code, partial(judge, s, capture))


def test_refuses_scenes_that_are_not_what_was_frozen(tmp_path: Path) -> None:
    def load(change: Callable[[Any], object], revise: bool = True) -> Callable[[], object]:
        doc = json.loads(FILE.read_text("utf-8"))
        change(doc)
        if revise:
            for s in doc["scenes"]:
                s["revision"] = r.revision_of(s)
        path = tmp_path / "scenes.json"
        path.write_text(json.dumps(doc), "utf-8")
        return lambda: r.load_scenes(path)

    def first(d: Any) -> Any:
        return d["scenes"][0]

    refused("REVISION_MISMATCH", load(lambda d: first(d)["objects"][1]["boxes"][0]["size"].__setitem__(0, 2.4), revise=False))
    refused("RIGHTS_UNKNOWN", load(lambda d: d["rights"].update(status="unknown")))
    refused("RIGHTS_UNKNOWN", load(lambda d: d.pop("rights")))
    refused("SCENE_INVALID", load(lambda d: d.update(evidence="measured")))
    refused("SCENE_INVALID", load(lambda d: first(d)["objects"][1]["boxes"][0]["size"].__setitem__(0, 0)))
    refused("SCENE_INVALID", load(lambda d: first(d)["objects"][1].update(id=7)))
    refused("SCENE_INVALID", load(lambda d: first(d)["camera"]["worldFromCamera"][0].__setitem__(0, 1.1)))
    refused("SCENE_INVALID", load(lambda d: first(d)["camera"].update(fy=301)))
    refused("SCENE_INVALID", load(lambda d: first(d)["camera"].pop("near")))
    refused(
        "SCENE_INVALID",
        load(lambda d: first(d)["objects"].append({"id": 5, "name": "around", "color": [1, 1, 1], "boxes": [box([0, 0, 0], [50, 50, 50])]})),
    )
    refused("SCENE_UNKNOWN", lambda: scene("attic"))


def test_files_are_checked_before_they_are_believed(tmp_path: Path) -> None:
    s, c = scene("twins"), right("twins", 320)
    r.write_capture(tmp_path / "good", c)
    back = r.read_capture(tmp_path / "good")
    assert judge(s, back)["geometry"]["verdict"] == "same"
    assert (back.depth == c.depth).all()

    def spoiled(name: str, act: Callable[[Path], object]) -> Callable[[], object]:
        folder = tmp_path / name
        r.write_capture(folder, c)
        act(folder)
        return lambda: r.read_capture(folder)

    def about(**parts: Any) -> Callable[[Path], object]:
        def act(folder: Path) -> None:
            path = folder / "capture.json"
            path.write_text(json.dumps({**json.loads(path.read_text("utf-8")), **parts}), "utf-8")

        return act

    def flip(folder: Path) -> None:
        raw = bytearray((folder / "depth.bin").read_bytes())
        raw[9] ^= 1
        (folder / "depth.bin").write_bytes(raw)

    def link(folder: Path) -> None:
        (folder / "depth.bin").rename(folder / "elsewhere")
        (folder / "depth.bin").symlink_to(folder / "elsewhere")

    refused("DIGEST_MISMATCH", spoiled("flipped", flip))
    refused("SHAPE_MISMATCH", spoiled("cut", lambda f: (f / "depth.bin").write_bytes(b"1234")))
    refused("SHAPE_MISMATCH", spoiled("link", link))
    refused("RASTER_TOO_LARGE", spoiled("huge", about(width=100_000, height=100_000)))
    refused("CAPTURE_INVALID", spoiled("path", about(files={"../../secret": "0"})))
    refused("CAPTURE_INVALID", spoiled("size", about(width="320")))
    with pytest.raises(FileExistsError):
        r.write_capture(tmp_path / "good", c)


def test_memory_stays_within_bounds() -> None:
    s, c = scene("tilted"), right("tilted", 640)
    tracemalloc.start()
    try:
        judge(s, c)
        assert tracemalloc.get_traced_memory()[1] < 256 * 2**20
    finally:
        tracemalloc.stop()


def test_the_command_answers_with_its_exit_code(tmp_path: Path, capsys: pytest.CaptureFixture[str]) -> None:
    r.write_capture(tmp_path / "right", right("doorway"))
    r.write_capture(tmp_path / "wrong", replace(right("doorway"), normal=-right("doorway").normal))
    assert r.main([str(FILE), str(tmp_path / "right")]) == 0
    assert json.loads(capsys.readouterr().out)["geometry"]["verdict"] == "same"
    assert r.main([str(FILE), str(tmp_path / "right"), str(tmp_path / "wrong")]) == 1
    (tmp_path / "wrong/depth.bin").write_bytes(b"")
    assert r.main([str(FILE), str(tmp_path / "wrong")]) == 2
    assert "SHAPE_MISMATCH" in capsys.readouterr().err


def test_what_is_behind_the_camera_is_not_seen() -> None:
    assert set(np.unique(r.trace(simple(box([0, 0, -5], [1, 1, 1]), box([0, 0, 5], [4, 4, 4])), 320, 240).object)) == {0, 1}


def test_a_hole_in_the_normals_counts_as_wrong() -> None:
    s, c = scene("twins"), right("twins")
    normal = c.normal.copy()
    normal[c.object == 3] = 0
    out = judge(s, replace(c, normal=normal))["geometry"]
    assert out["codes"] == ["NORMALS_DIFFER"]
    assert out["normal"]["shareWithin"]["cube-2"] == 0
    assert out["normal"]["holes"] > 0


def test_something_in_the_empty_sky_is_found() -> None:
    s, c = scene("twins"), right("twins")
    depth = c.depth.copy()
    assert not c.object[5:15, 5:15].any()
    depth[5:15, 5:15] = 3
    out = judge(s, replace(c, depth=depth))["geometry"]
    assert out["codes"] == ["SURFACE_ADDED"]
    assert out["depth"]["added"] == 100


def test_pixels_along_an_edge_are_judged_by_the_outline_alone() -> None:
    """A renderer may round an edge the other way: the pixels beside it then show the neighbour, in every channel."""
    s, c = scene("twins"), right("twins")
    middle = int(np.nonzero(c.object == 3)[0].mean())
    parts = {k: getattr(c, k).copy() for k in ("depth", "normal", "object")}
    for row in range(middle - 4, middle + 4):
        column = int(np.flatnonzero(c.object[row] == 3)[-1])
        for data in parts.values():
            data[row, column] = data[row, column + 1]
    assert (parts["object"] != c.object).sum() == 8
    assert judge(s, replace(c, **parts))["geometry"]["verdict"] == "same"


def test_colours_are_compared_only_where_both_show_the_object() -> None:
    s = scene("stage")
    out = judge(s, shown_as(right("stage"), without(s, "lamp housing")))
    assert out["geometry"]["verdict"] == "different"
    assert out["appearance"]["verdict"] == "same"
    assert "lamp housing" not in out["appearance"]["colourDifference"]
