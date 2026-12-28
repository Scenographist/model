"""Writes what the Rust crate is tested against. Synthetic noise and clicks, seed 241.

cd ml && PYTHONPATH=src python -m tests.scientific.make_temporal_reference ../native/crates/sceno-temporal/tests/reference.json
"""

from __future__ import annotations

import json
import sys
from fractions import Fraction
from typing import Any

import numpy as np

from scenographist_ml.scientific import audio

TICKS = 705_600_000


def exact_nearest(value: Fraction) -> int:
    return (2 * value.numerator + value.denominator) // (2 * value.denominator)


def reference() -> dict[str, Any]:
    random = np.random.default_rng(241)
    rates = [(24, 1), (25, 1), (30000, 1001), (60000, 1001), (44100, 1), (48000, 1), (11, 3), (999983, 1000)]
    ticks = []
    for num, den in rates:
        most = 4_503_599_627_370_495 * num // (den * TICKS)
        for index in [0, 1, *random.integers(0, most, 20).tolist(), most]:
            ticks.append([num, den, index, exact_nearest(Fraction(index * den * TICKS, num))])
    offsets = []
    # Offset, gain, share of other noise, and a mean that carries no information.
    made = [(0, 1.0, 0.0, 0), (137, 0.5, 0.1, 0), (-151, 2.0, 0.3, 0), (200, 0.01, 0.0, 0)]
    made += [(-200, 1.0, 0.5, 0), (190, 1.0, 0.0, 3), (-77, 0.5, 0.2, -1)]
    for later, gain, noise, mean in made:
        sound = random.normal(size=1600) * 0.1
        a = (mean + sound[200:1400]).astype(np.float32)
        b = (mean / 2 + gain * sound[200 - later : 1400 - later] + noise * 0.1 * random.normal(size=1200)).astype(np.float32)
        lag, likeness = audio.offset(a, b, 200)
        offsets.append({"a": a.tolist(), "b": b.tolist(), "made": later, "samples": lag, "likeness": likeness})
    drifts = []
    for ppm, jitter, start in ((0, 0, 5), (35, 0, 100), (-120, 40, 9000), (1000, 400, 0)):
        x = np.cumsum(random.integers(40_000, 56_000, 500))
        y = np.rint(x * (1 + ppm / 1e6) + start + random.integers(-jitter, jitter + 1, 500)).astype(np.int64)
        pairs = np.stack([x, y], axis=1)
        drifts.append({"readings": pairs.tolist(), "made": ppm, "fit": list(audio.drift(pairs))})
    return {
        "note": "Synthetic. Written by ml/tests/scientific/make_temporal_reference.py, seed 241.",
        "ticks": ticks,
        "offsets": offsets,
        "levels": [list(audio.level(np.array(o["b"], dtype=np.float32))) for o in offsets],
        "drifts": drifts,
    }


if __name__ == "__main__":
    with open(sys.argv[1], "w", encoding="utf-8") as out:
        json.dump(reference(), out, separators=(",", ":"))
        out.write("\n")
