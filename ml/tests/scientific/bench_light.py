"""Writes one synthetic scene with its answer, and prints how long NumPy took. The Rust and product benchmarks read the same file.

cd ml && PYTHONPATH=src python -m tests.scientific.bench_light /tmp/scene.json
"""

from __future__ import annotations

import json
import sys
import time

import numpy as np

from scenographist_ml.scientific import light

if __name__ == "__main__":
    random = np.random.default_rng(238)
    centres = random.uniform([0, 0.5, 0], [12, 4.5, 12], (2000, 3))
    scene = {
        "points": random.uniform([0, 0, 0], [12, 0, 12], (1000, 3)),
        "normals": np.tile([0.0, 1.0, 0.0], (1000, 1)),
        "lights": random.uniform([0, 5, 0], [12, 6, 12], (10, 3)),
        "candela": np.full(10, 5e3),
        "triangles": centres[:, None, :] + random.uniform(-0.15, 0.15, (2000, 3, 3)),
    }
    start = time.perf_counter()
    lux = light.illuminance(**dict(zip(("points", "normals", "lights", "intensities", "triangles"), scene.values(), strict=True))).value
    print(json.dumps({"numpyMs": round((time.perf_counter() - start) * 1e3, 1)}))
    with open(sys.argv[1], "w", encoding="utf-8") as out:
        json.dump({"light": {name: x.tolist() for name, x in (scene | {"lux": lux}).items()}}, out)
