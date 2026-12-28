"""Runs only where SCENO_BPY_PYTHON names a Python with Blender's module."""

import json
import os
import subprocess
from concurrent.futures import ThreadPoolExecutor
from dataclasses import replace
from pathlib import Path
from typing import Any

import pytest

from scenographist_ml.evaluation import registered_scene as r

from .test_registered_scene import CONTRACT, FILE, SCENES, moved_camera, opened, scene, without

BLENDER = os.environ.get("SCENO_BPY_PYTHON", "")
DRAW = FILE.parents[2] / "gpu/render/registered.py"
pytestmark = pytest.mark.skipif(not BLENDER, reason="BLOCKED: SCENO_BPY_PYTHON is not set, so no renderer was run")


def draw(folder: Path, name: str, width: int = 320, contract: dict[str, Any] | None = None) -> r.Capture:
    source = FILE
    if contract is not None:
        source = folder.with_suffix(".json")
        source.write_text(json.dumps(contract), "utf-8")
    subprocess.run([BLENDER, "-I", str(DRAW), str(source), name, str(width), str(folder), "1"], check=True, capture_output=True, timeout=300)
    return r.read_capture(folder)


def with_scene(s: dict[str, Any]) -> dict[str, Any]:
    return {**CONTRACT, "scenes": [s]}


def test_cycles_sees_what_the_reference_sees_and_repeats_it(tmp_path: Path) -> None:
    jobs = [(f"{name}-{width}-{turn}", name, width) for name in SCENES for width in (320, 640) for turn in range(2 if width == 320 else 1)]
    with ThreadPoolExecutor(3) as pool:
        drawn = dict(zip([j[0] for j in jobs], pool.map(lambda j: draw(tmp_path / j[0], j[1], j[2]), jobs), strict=True))
    for name in SCENES:
        first, again = drawn[f"{name}-320-0"], drawn[f"{name}-320-1"]
        assert all((getattr(first, c) == getattr(again, c)).all() for c in r.CHANNELS)
        for capture in (first, drawn[f"{name}-640-0"]):
            out = r.evaluate(CONTRACT, scene(name), capture, again if capture is first else None)
            assert out["geometry"]["verdict"] == "same", out["geometry"]["codes"]
        assert r.evaluate(CONTRACT, scene(name), first, again)["appearance"]["verdict"] == "same"


def test_a_wrong_scene_that_was_really_drawn_is_found(tmp_path: Path) -> None:
    door, stage, twins = scene("doorway"), scene("stage"), scene("twins")
    painted = r.changed(twins, objects=[*twins["objects"][:3], {**twins["objects"][3], "color": [0.1, 0.5, 0.2]}, *twins["objects"][4:]])
    dimmed = r.changed(stage, lights=[{**x, "intensity": x["intensity"] * 0.4} for x in stage["lights"]])
    cases = [
        (door, moved_camera(door, 0.05), "DEPTH_DIFFERS"),
        (door, opened(door), "SURFACE_OPENED"),
        (stage, without(stage, "lamp housing"), "OBJECT_MISSING"),
        (twins, painted, None),
        (stage, dimmed, None),
    ]
    with ThreadPoolExecutor(3) as pool:
        wrong = list(pool.map(lambda i: draw(tmp_path / f"wrong-{i}", cases[i][0]["id"], 320, with_scene(cases[i][1])), range(len(cases))))
        right = dict(zip(("doorway", "stage", "twins"), pool.map(lambda n: draw(tmp_path / n, n), ("doorway", "stage", "twins")), strict=True))
    for (original, _, code), capture in zip(cases, wrong, strict=True):
        out = r.evaluate(CONTRACT, original, replace(capture, revision=original["revision"]), right[original["id"]])
        if code:
            assert out["geometry"]["verdict"] == "different"
            assert code in out["geometry"]["codes"]
        else:
            assert out["geometry"]["verdict"] == "same"
            assert out["appearance"]["verdict"] == "changed"
