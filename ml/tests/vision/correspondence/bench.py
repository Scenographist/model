"""Measures the correspondence on synthetic scenes and prints the record.

PYTHONPATH=src python -m tests.vision.correspondence.bench > ../docs/ml/evidence/correspondence.json       from ml/
"""

import json
import platform
import time
import tracemalloc
from collections import Counter
from collections.abc import Mapping, Sequence
from concurrent.futures import ProcessPoolExecutor
from dataclasses import replace
from typing import Any

import numpy as np

from scenographist_ml.evaluation import registered_scene as r
from scenographist_ml.vision.correspondence.associate import by_colour, by_geometry, colours
from scenographist_ml.vision.correspondence.changes import changes
from scenographist_ml.vision.correspondence.match import ANSWERS, STATES, N, carry
from scenographist_ml.vision.correspondence.views import Array, Noise, View

from .scenes import SCENES, content, edited, look, middles, places, scene, truth, views

NOISE = {
    "good": Noise(pixels=0.3, depth_metres=0.005, depth_share=0.002, camera_metres=0.005, camera_radians=0.001),
    "fair": Noise(pixels=0.5, depth_metres=0.01, depth_share=0.01, camera_metres=0.02, camera_radians=0.004),
    "poor": Noise(pixels=1.0, depth_metres=0.03, depth_share=0.03, camera_metres=0.05, camera_radians=0.015),
}
TRIALS = 12
CIRCLES = {"50": -2 * np.log(0.5), "90": -2 * np.log(0.1), "95": -2 * np.log(0.05)}


def tally(state: Array, right: Array, edge: Array) -> dict[str, int]:
    """Answers against the truth, which is 0 seen, 1 hidden or 2 outside. Reasons for no answer are counted apart."""
    said = state < ANSWERS
    return {
        "asked": len(state), "right": int((said & (state == right)).sum()), "saidSeenButNot": int(((state == N["seen"]) & (right != 0)).sum()),
        "ofThoseNotBesideAnEdge": int(((state == N["seen"]) & (right != 0) & ~edge).sum()), "seenBesideAnEdge": int(edge.sum()),
        "saidNotSeenButIs": int((said & (state != N["seen"]) & (right == 0)).sum()), "noAnswer": int((~said).sum()),
    }  # fmt: skip


def add(total: Counter[str], one: dict[str, int]) -> None:
    total.update(one)


def pairs(name: str) -> list[tuple[Any, View, Any, View]]:
    v = views(name)
    return [(*v[i], *v[j]) for i in range(len(v)) for j in range(len(v)) if i != j]


def exact(names: Sequence[str] = SCENES) -> dict[str, Any]:
    """Every pixel of every pair, with the renderer's own passes."""
    out, reasons = {}, Counter[str]()
    for name in names:
        total, off, overlaps = Counter[str](), 0.0, []
        for s, a, t, b in pairs(name):
            pixel = middles(a)
            pixel = pixel[a.object[pixel[:, 1].astype(int), pixel[:, 0].astype(int)] > 0]
            c, (lands, right) = carry(a, b, pixel), truth(t, places(s, pixel))
            add(total, tally(c.state, right, c.edge))
            reasons.update(STATES[i] for i in c.state[c.state >= ANSWERS])
            seen = c.state == N["seen"]
            off = max(off, float(np.abs(c.landed.pixel[seen] - lands[seen]).max()))
            # The region of each object in `b` that `a` sees as well.
            back = middles(b)
            back = back[b.object[back[:, 1].astype(int), back[:, 0].astype(int)] > 0]
            d, (_, there) = carry(b, a, back), truth(s, places(t, back))
            for o in np.unique(d.object):
                want, got = (d.object == o) & (there == 0), (d.object == o) & (d.state == N["seen"])
                if want.sum() >= 64:
                    overlaps.append(float((want & got).sum() / (want | got).sum()))
        out[name] = {**total, "pairs": len(pairs(name)), "farthestPixel": round(off, 6),
                     "leastOverlap": round(min(overlaps), 4), "meanOverlap": round(float(np.mean(overlaps)), 4),
                     "regions": len(overlaps)}  # fmt: skip
    return {"scenes": out, "reasons": dict(sorted(reasons.items()))}


def shaken(v: View, noise: Noise, rng: np.random.Generator) -> View:
    """The view as somebody with this noise would have it: another depth and a camera that is believed to be elsewhere."""
    w = rng.normal(0, noise.camera_radians, 3)
    k = np.array([[0, -w[2], w[1]], [w[2], 0, -w[0]], [-w[1], w[0], 0]])
    u, _, t = np.linalg.svd(np.eye(3) + k + k @ k / 2)
    assert v.depth is not None
    # One error for each picture and not for each pixel, as a wrong scale of a sensor gives.
    depth = np.where(v.depth > 0, v.depth * (1 + rng.normal(0, noise.depth_share)) + rng.normal(0, noise.depth_metres), 0)
    return replace(v, turn=(u @ t) @ v.turn, place=v.place + rng.normal(0, noise.camera_metres, 3), depth=np.maximum(depth, 0), noise=noise)


def noisy(levels: Mapping[str, Noise] = NOISE, trials: int = TRIALS) -> dict[str, Any]:
    out = {}
    for level, noise in levels.items():
        rng, total, inside, count, radius = np.random.default_rng(334), Counter[str](), Counter[str](), 0, []
        for name in SCENES:
            for s, a, t, b in pairs(name):
                pixel = middles(a, 16)
                pixel = pixel[a.object[pixel[:, 1].astype(int), pixel[:, 0].astype(int)] > 0]
                lands, right = truth(t, places(s, pixel))
                for _ in range(trials):
                    c = carry(shaken(a, noise, rng), shaken(b, noise, rng), pixel + rng.normal(0, noise.pixels, pixel.shape))
                    # Near an edge the chosen pixel may show another object than the one that was meant.
                    same = c.object == a.object[pixel[:, 1].astype(int), pixel[:, 0].astype(int)]
                    add(total, tally(c.state[same], right[same], c.edge[same]))
                    use = same & (c.state == N["seen"]) & (right == 0)
                    away = (c.landed.pixel - lands)[use]
                    square = np.einsum("ni,nij,nj->n", away, np.linalg.inv(c.landed.covariance[use]), away)
                    count += len(square)
                    radius.append(c.radius[use])
                    inside.update({k: int((square <= limit).sum()) for k, limit in CIRCLES.items()})
        found = {k: round(inside[k] / count, 4) for k in CIRCLES}
        out[level] = {**total, "holds": found, "independentPairs": trials * sum(len(pairs(n)) for n in SCENES),
                      "calibrationError": round(max(abs(v - int(k) / 100) for k, v in found.items()), 4),
                      "medianRadius95Pixels": round(float(np.median(np.concatenate(radius))), 2)}  # fmt: skip
    return out


def association() -> dict[str, Any]:
    """The numbers of the second picture are shuffled, so nobody can read the answer off them."""
    ways = {k: Counter[str]() for k in ("geometry", "geometry with fair noise", "colour", "colour, always answers")}
    rng = np.random.default_rng(335)
    for name in SCENES:
        for s, a, t, b in pairs(name):
            order = np.concatenate([[0], 1 + rng.permutation(len(b.names))])
            mixed = replace(b, object=order[b.object])
            back = {int(order[i]): i for i in b.names}
            pa, pb = r.analytic(s, 320, 240), r.analytic(t, 320, 240)
            assert pa.rgb is not None
            assert pb.rgb is not None
            ca, cb = colours(pa.rgb, a.object), colours(pb.rgb, mixed.object)
            fair = NOISE["fair"]
            found = {
                "geometry": by_geometry(a, mixed),
                "geometry with fair noise": by_geometry(shaken(a, fair, rng), shaken(mixed, fair, rng)),
                "colour": by_colour(ca, cb), "colour, always answers": by_colour(ca, cb, careful=False),
            }  # fmt: skip
            pixel = middles(a, 2)
            owner = a.object[pixel[:, 1].astype(int), pixel[:, 0].astype(int)]
            _, right = truth(t, places(s, pixel))
            for way, rows in found.items():
                for i, pair in rows.items():
                    shared = int(((owner == i) & (right == 0)).sum())
                    other = back.get(pair.other, 0) if pair.other is not None else None
                    # From this many places on it must be found. Below, both answers are fair, but never a wrong one.
                    if shared >= 48:
                        ways[way]["must"] += 1
                        ways[way]["found"] += other == i
                    ways[way]["wrong"] += other is not None and other != i
                    ways[way]["regions"] += 1
                    ways[way][pair.state] += 1
    return {
        k: {**v, "accuracy": round(v["found"] / v["must"], 4), "falseShare": round(v["wrong"] / max(v["matched"], 1), 4)} for k, v in ways.items()
    }


def at(box: Mapping[str, Any], center: Sequence[float]) -> dict[str, Any]:
    return {**box, "center": list(center)}


EDITS: dict[str, tuple[str, int, Any, str]] = {
    "cube pushed 40 cm aside": ("twins", 4, lambda o: {**o, "boxes": [{**o["boxes"][0], "center": [0, 0.25, 0.4]}]}, "moved"),
    "cube turned by 30 degrees": ("twins", 6, lambda o: {**o, "boxes": [{**o["boxes"][0], "yawDeg": 30}]}, "moved"),
    "cube painted": ("twins", 4, lambda o: {**o, "color": [0.1, 0.4, 0.8]}, "same"),
    "crate from behind the wall into the open": ("doorway", 4, lambda o: {**o, "boxes": [{**o["boxes"][0], "center": [-1, 0.3, 1.5]}]}, "moved"),
    "plinth moved and painted": ("stage", 6, lambda o: {**o, "color": [0.1, 0.1, 0.6], "boxes": [at(o["boxes"][0], (1.4, 1.3, -0.4))]}, "moved"),
    "lamp made larger": ("stage", 5, lambda o: {**o, "boxes": [{**o["boxes"][0], "size": [0.6, 0.6, 0.6]}]}, "reshaped"),
    "plinth gone": ("stage", 6, lambda _: None, "gone"),
    "table whole, moved": ("tilted", 2, lambda o: {**o, "boxes": [at(b, np.add(b["center"], (0.2, 0, -0.3)).tolist()) for b in o["boxes"]]}, "moved"),
}  # fmt: skip


def revisions() -> dict[str, Any]:
    out = {}
    for label, (name, number, edit, kind) in EDITS.items():
        total = Counter[str]()
        old = scene(name)
        new = edited(old, number, edit)
        found = changes({**old, "revision": content(old)}, {**new, "revision": content(new)})
        change = found.objects[number]
        for t, _ in views(name):
            after = r.changed(new, camera=t["camera"])
            a, b = look(old), look(after)
            pixel = middles(a, 2)
            owner = a.object[pixel[:, 1].astype(int), pixel[:, 0].astype(int)]
            pixel, owner = pixel[owner > 0], owner[owner > 0]
            at = places(old, pixel)
            if change.kind == "moved" and change.turn is not None:
                # From the boxes of the two scenes: the place in the old box, put into the new one.
                x, y = old["objects"][number - 1]["boxes"][0], new["objects"][number - 1]["boxes"][0]
                turn = r._yaw(y["yawDeg"]) @ r._yaw(x["yawDeg"]).T
                own = owner == number
                at[own] = (at[own] - np.array(x["center"])) @ turn.T + np.array(y["center"])
            _, right = truth(after, at)
            if change.kind in ("gone", "reshaped"):
                right[owner == number] = N["gone"] if change.kind == "gone" else -1
            c = carry(a, b, pixel, found)
            add(total, tally(c.state, right, c.edge))
            total["silentWithoutChanges"] += int((carry(a, b, pixel).state == N["OTHER_REVISION"]).sum())
        out[label] = {"expected": kind, "found": change.kind, "repainted": change.repainted, **total}
    return out


def cost() -> dict[str, Any]:
    out = {}
    for width in (320, 640):
        s, t = (views("stage")[i][0] for i in (0, 1))
        a, b = look(s, width=width, revision="x"), look(t, width=width, revision="x")
        pixel, times = middles(a), []
        for _ in range(5):
            start = time.perf_counter()
            carry(a, b, pixel)
            times.append((time.perf_counter() - start) * 1000)
        tracemalloc.start()
        carry(a, b, pixel)
        out[str(width)] = {
            "pixels": len(pixel),
            "medianMs": round(sorted(times)[2], 1),
            "peakMiB": round(tracemalloc.get_traced_memory()[1] / 2**20, 1),
        }
        tracemalloc.stop()
    return out


def _run(part: tuple[str, str | None]) -> dict[str, Any]:
    name, level = part
    if level is not None:
        return noisy({level: NOISE[level]})
    return {"exact": exact, "association": association, "revisions": revisions}[name]()


def record() -> dict[str, Any]:
    parts: list[tuple[str, str | None]] = [("noise", k) for k in NOISE] + [("association", None), ("exact", None), ("revisions", None)]
    with ProcessPoolExecutor(3) as pool:
        *levels, matched, all_of, edits = pool.map(_run, parts)
    return {
        "schema": "scenographist.visual-correspondence-record.v1", "evidence": "synthetic", "device": "cpu", "python": platform.python_version(),
        "numpy": np.__version__, "exact": all_of, "association": matched, "noise": {k: v for one in levels for k, v in one.items()},
        "revisions": edits, "cost": cost(), "learnedEncoder": "not run: none is admitted",
    }  # fmt: skip


if __name__ == "__main__":
    print(json.dumps(record(), indent=1))
