"""Writes the reference that the Rust crate is tested against. Synthetic, seed 238.

cd ml && PYTHONPATH=src python -m tests.scientific.make_reference ../native/crates/sceno-simulation/tests/reference.json
"""

from __future__ import annotations

import json
import sys
from typing import Any

import numpy as np

from scenographist_ml.scientific import light, motion, sound
from scenographist_ml.scientific.checked import Array


def boxes(random: np.random.Generator, count: int) -> Array:
    """Twelve triangles for each box."""
    faces = [(0, 1, 3), (0, 3, 2), (4, 6, 7), (4, 7, 5), (0, 4, 5), (0, 5, 1), (2, 3, 7), (2, 7, 6), (0, 2, 6), (0, 6, 4), (1, 5, 7), (1, 7, 3)]
    out = []
    for _ in range(count):
        low = random.uniform([0, 0, 0], [12, 3, 12])
        size = random.uniform(0.2, 2.0, 3)
        corner = np.array([[low[k] + size[k] * (i >> (2 - k) & 1) for k in range(3)] for i in range(8)])
        out += [corner[list(f)] for f in faces]
    return np.array(out)


def reference() -> dict[str, Any]:
    random = np.random.default_rng(238)
    points = random.uniform([0, 0, 0], [12, 3, 12], (200, 3))
    normals = random.normal(size=(200, 3))
    lights, candela = random.uniform([0, 3.5, 0], [12, 6, 12], (5, 3)), random.uniform(100, 20_000, 5)
    solid = boxes(random, 15)
    lux = light.illuminance(points, normals, lights, candela, solid).value
    frequencies = np.array([63, 125, 250, 500, 1000, 2000, 4000, 8000], float)
    air = [[c, h, *sound.air_absorption(frequencies, c, h)] for c, h in ((10, 70), (20, 70), (30, 70), (15, 20), (15, 80), (0, 50))]
    swings = []
    for angle, rate, length, damping, time in (
        (0.1, 0, 6, 0, 10),
        (1.2, 0, 4, 0.05, 8),
        (2.8, 0.3, 2, 0.2, 5),
        (0.5, -1, 9, 0, 20),
        (0.1, 0, 6, 0, 1920),
    ):
        end, _ = motion.swing(angle, rate, length, damping, time)
        swings.append([angle, rate, length, damping, time, *end])
    moves = []
    for distance, speed, acceleration in ((5, 1.2, 0.8), (0.4, 1.2, 0.8), (0, 1, 1), (30, 0.5, 2)):
        times = random.uniform(-1, 70, 12)
        metres = motion.position(distance, speed, acceleration, times).value
        move = {"distance": distance, "speed": speed, "acceleration": acceleration}
        moves.append(move | {"times": times.tolist(), "metres": metres.tolist()})
    touches = []
    for _ in range(300):
        pair = []
        for _ in range(2):
            low = random.uniform(-3, 3, 3)
            pair.append(motion.MovingBox(low, low + random.uniform(1, 3, 3), random.integers(-2, 3, 3).astype(float)))
        case = np.concatenate([np.asarray(x) for box in pair for x in (box.low, box.high, box.velocity)])
        touches.append({"case": case.tolist(), "time": motion.boxes_touch(pair[0], pair[1], 10)})
    scene = {"points": points, "normals": normals, "lights": lights, "candela": candela, "triangles": solid, "lux": lux}
    return {
        "note": "Synthetic. Written by ml/tests/scientific/make_reference.py, seed 238.",
        "light": {name: x.tolist() for name, x in scene.items()},
        "air": {"frequencies": frequencies.tolist(), "rows": np.array(air).tolist()},
        "swings": swings,
        "moves": moves,
        "touches": touches,
    }


if __name__ == "__main__":
    with open(sys.argv[1], "w", encoding="utf-8") as out:
        json.dump(reference(), out, separators=(",", ":"))
        out.write("\n")
