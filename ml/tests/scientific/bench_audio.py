"""Writes two noise signals of 30 seconds, 137 samples apart, and prints how long SciPy took to find that.

cd ml && PYTHONPATH=src python -m tests.scientific.bench_audio /tmp/signals.f32
"""

from __future__ import annotations

import json
import sys
import time

import numpy as np

from scenographist_ml.scientific import audio

if __name__ == "__main__":
    random = np.random.default_rng(241)
    sound = (random.normal(size=1_440_137) * 0.1).astype(np.float32)
    a, b = sound[137:], sound[:-137]
    np.concatenate([a, b]).tofile(sys.argv[1])
    ms = []
    for _ in range(5):
        start = time.perf_counter()
        found = audio.offset(a, b, 2400)
        ms.append((time.perf_counter() - start) * 1e3)
    print(json.dumps({"samples": found[0], "fourierMs": round(sorted(ms)[2], 1)}))
