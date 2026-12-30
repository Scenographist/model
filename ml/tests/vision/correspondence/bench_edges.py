"""Frozen synthetic comparison. Run each mode in a separate process for its peak RSS."""

import argparse
import json
import platform
import resource
import time
from collections import Counter
from collections.abc import Iterator
from typing import Any, cast

import numpy as np

from scenographist_ml.canonical import sha256_hex
from scenographist_ml.evaluation import registered_scene as r
from scenographist_ml.vision.correspondence.footprint import TILE_QUERIES, refine
from scenographist_ml.vision.correspondence.match import ANSWERS, STATES, N, carry
from scenographist_ml.vision.correspondence.views import Array, View

from .bench import CIRCLES, NOISE, pairs, shaken
from .scenes import ROOT, SCENES, camera, look, middles, places, scene, seen_by, truth

MODES = ("baseline", "coherent", "multi-sample")


def stress() -> Iterator[tuple[str, list[tuple[Any, View, Any, View]]]]:
    # Separately authored profiles. The panel is at its displaced position in this snapshot.
    profiles = {
        "thin-truss": [(0.01, 1.0, 0.6, 0.014, 1.4, 0.06, 0), (0.25, 1.0, 0.6, 0.018, 1.4, 0.06, 0)],
        "overlapping-screen": [(-0.45, 1.0, 0.6, 0.92, 1.4, 0.05, 0), (0.4, 1.0, 0.40, 0.95, 1.4, 0.05, 3)],
        "moving-panel-displaced": [(0.36, 1.0, 0.7, 0.54, 1.4, 0.08, 12)],
        "grazing-angle": [(0.0, 1.0, 0.65, 1.7, 1.4, 0.014, 81)],
    }
    source_camera = camera((0.2, 1.1, 4), 2, 0)
    target_camera = camera((-0.44, 1.13, 3.8), -5, 0)
    for name, front in profiles.items():
        objects = []
        for i, shape in enumerate([(0, 1, -0.5, 2.8, 1.7, 0.2, 0), *front], 1):
            box = {"center": list(shape[:3]), "size": list(shape[3:6]), "yawDeg": shape[6]}
            objects.append({"id": i, "name": f"object {i}", "color": [0.2, 0.3, 0.4], "boxes": [box]})
        s = r.changed(scene("stage"), objects=objects, camera=source_camera)
        t = seen_by(s, target_camera)
        a, b = look(s), look(t)
        yield name, [(s, a, t, b), (t, b, s, a)]


def foreground(view: View, stride: int = 1) -> Array:
    q = middles(view, stride)
    return cast(Array, q[view.object[q[:, 1].astype(int), q[:, 0].astype(int)] != 0])


def metrics(total: Counter[str]) -> dict[str, int | float]:
    tp, fp, fn = (total[k] for k in ("tp", "fp", "fn"))
    return {
        **total,
        "precision": tp / max(1, tp + fp),
        "recall": tp / max(1, tp + fn),
        "iou": tp / max(1, tp + fp + fn),
        "answeredCoverage": total["answered"] / total["asked"],
    }


def score(mode: str, cases: list[tuple[Any, View, Any, View]]) -> dict[str, Any]:
    times, residuals, identities = [], [], []
    total, reasons, diagnostics = Counter[str](), Counter[str](), Counter[str]()
    for s, a, t, b in cases:
        identities.append((a.sha256, a.camera_sha256(), a.revision, b.sha256, b.camera_sha256(), b.revision))
        q = foreground(a)
        land, gold = truth(t, places(s, q))
        for start in range(0, len(q), TILE_QUERIES):
            part = slice(start, start + TILE_QUERIES)
            tick = time.perf_counter()
            base = carry(a, b, q[part])
            got = base if mode == "baseline" else refine(b, base, support=0.25 if mode == "coherent" else np.nextafter(0.0, 1.0))
            times.append((time.perf_counter() - tick) * 1000)
            g = gold[part]
            answered, seen, actual = got.state < ANSWERS, got.state == N["seen"], g == N["seen"]
            wrong = answered & (got.state != g)
            total.update({
                "asked": len(g), "answered": int(answered.sum()), "wrong": int(wrong.sum()),
                "wrongEdge": int((wrong & base.edge).sum()), "wrongNonEdge": int((wrong & ~base.edge).sum()),
                "baselineEdge": int(base.edge.sum()), "abstentions": int((~answered).sum()),
                "tp": int((seen & actual).sum()), "fp": int((seen & ~actual).sum()), "fn": int((~seen & actual).sum()),
            })  # fmt: skip
            # Distance to a target pixel boundary is a raster proxy, not a measured silhouette distance.
            frac = np.mod(base.landed.pixel, 1, where=np.isfinite(base.landed.pixel), out=np.zeros_like(base.landed.pixel))
            dist = np.min(np.minimum(frac, 1 - frac), axis=1)
            near_edge = wrong & base.edge
            diagnostics.update({
                "edgeWrongWithinQuarterPixelOfCellBoundary": int((near_edge & (dist <= 0.25)).sum()),
                "edgeWrongFartherFromCellBoundary": int((near_edge & (dist > 0.25)).sum()),
                "edgeWrongHiddenByIndependentRayTest": int((near_edge & (g == N["hidden"])).sum()),
            })  # fmt: skip
            reasons.update(STATES[i] for i in got.state[~answered])
            residuals.append(np.linalg.norm((got.landed.pixel - land[part])[seen & actual], axis=1))
    errors = np.concatenate(residuals)
    return {
        **metrics(total),
        "reasons": dict(reasons),
        "diagnostics": dict(diagnostics),
        "viewIdentities": identities,
        "tiles": len(times),
        "p50TileMs": float(np.percentile(times, 50)),
        "p95TileMs": float(np.percentile(times, 95)),
        "p95PixelResidual": float(np.percentile(errors, 95)) if len(errors) else None,
        "maxPixelResidual": float(errors.max()) if len(errors) else None,
    }


def calibrate(mode: str, cases: list[tuple[Any, View, Any, View]]) -> dict[str, Any]:
    rng = np.random.default_rng(389)
    noise = NOISE["good"]
    inside, taken, eligible = Counter[str](), 0, 0
    for s, a, t, b in cases:
        q = foreground(a, 16)
        land, gold = truth(t, places(s, q))
        for _ in range(3):
            x, y = shaken(a, noise, rng), shaken(b, noise, rng)
            base = carry(x, y, q + rng.normal(0, noise.pixels, q.shape))
            out = base if mode == "baseline" else refine(y, base, support=0.25 if mode == "coherent" else np.nextafter(0.0, 1.0))
            same = base.object == a.object[q[:, 1].astype(int), q[:, 0].astype(int)]
            use = same & (out.state == N["seen"]) & (gold == N["seen"])
            delta = (out.landed.pixel - land)[use]
            square = np.einsum("ni,nij,nj->n", delta, np.linalg.inv(out.landed.covariance[use]), delta)
            inside.update({k: int((square <= limit).sum()) for k, limit in CIRCLES.items()})
            taken += len(delta)
            eligible += int((same & (gold == N["seen"])).sum())
    return {"eligibleKnownVisible": eligible, "visibleAnswers": taken, "ellipseHold": {k: v / taken for k, v in inside.items()} if taken else {}}


def record(mode: str) -> dict[str, Any]:
    cases = [(name, pairs(name)) for name in SCENES]
    frozen = {name: {**score(mode, rows), "calibration": calibrate(mode, rows)} for name, rows in cases}
    extended = {name: {**score(mode, rows), "calibration": calibrate(mode, rows)} for name, rows in stress()}
    totals: Counter[str] = Counter()
    for row in frozen.values():
        for key in ("asked", "answered", "wrong", "wrongEdge", "wrongNonEdge", "tp", "fp", "fn", "abstentions"):
            totals[key] += row[key]
    return {
        "schema": "scenographist-model.depth-footprint-record/v1",
        "mode": mode,
        "device": "CPU software",
        "runtime": {"python": platform.python_version(), "numpy": np.__version__, "platform": platform.platform()},
        "contractDigests": {
            name: sha256_hex((ROOT / "contracts/vision" / name).read_bytes())
            for name in ("registered-scene.v1.json", "correspondence.v1.json", "depth-footprint.v1.json")
        },
        "fixtureDigest": sha256_hex((ROOT / "ml/tests/vision/correspondence/scenes.py").read_bytes()),
        "stressAndMethodDigest": sha256_hex(ROOT.joinpath("ml/tests/vision/correspondence/bench_edges.py").read_bytes()),
        "tiles": TILE_QUERIES,
        "frozen": frozen,
        "stress": extended,
        "aggregate": metrics(totals),
        "worstFrozen": {
            "precision": min(r["precision"] for r in frozen.values()),
            "recall": min(r["recall"] for r in frozen.values()),
            "iou": min(r["iou"] for r in frozen.values()),
            "p95TileMs": max(r["p95TileMs"] for r in frozen.values()),
        },
        "peakRssKiB": resource.getrusage(resource.RUSAGE_SELF).ru_maxrss,
    }


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("mode", choices=MODES)
    print(json.dumps(record(parser.parse_args().mode), indent=2))
