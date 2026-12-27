"""Signals whose level, offset and drift are known before anything is measured."""

from __future__ import annotations

import json
import math
import unittest
from pathlib import Path
from typing import Any

import numpy as np

from scenographist_ml.scientific import audio

from .make_temporal_reference import reference

REFERENCE = Path(__file__).parents[3] / "native/crates/sceno-temporal/tests/reference.json"


class Audio(unittest.TestCase):
    def test_levels_of_known_waves(self) -> None:
        sine = np.sin(2 * np.pi * np.arange(48_000) * 1000 / 48_000)
        peak, rms = audio.level(sine)
        self.assertAlmostEqual(peak or 0, 0, 12)
        self.assertAlmostEqual(rms or 0, -10 * math.log10(2), 12)
        square = audio.level([0.5, -0.5] * 100)
        self.assertEqual([round(x or 0, 9) for x in square], [round(20 * math.log10(0.5), 9)] * 2)
        self.assertEqual(audio.level([0, 0]), (None, None))
        for bad in ([], [math.nan]):
            with self.assertRaises(ValueError):
                audio.level(bad)

    def test_a_click_is_found_where_it_was_put(self) -> None:
        a, b = np.zeros(1000), np.zeros(1000)
        a[300], b[417] = 1, -0.0
        b[417] = 0.25
        self.assertEqual(audio.offset(a, b, 200)[0], 117)
        self.assertAlmostEqual(audio.offset(a, b, 200)[1], 1, 12)
        self.assertEqual(audio.offset(b, a, 200)[0], -117)

    def test_offset_equals_a_plain_comparison_of_every_offset(self) -> None:
        random = np.random.default_rng(7)
        for size_a, size_b, mean in ((90, 90, 0.0), (120, 80, 5.0), (61, 100, -0.5)):
            a = random.random(size_a) + mean
            b = random.random(size_b) + 2 * mean
            shared = min(size_a, size_b - 13)
            b[13 : 13 + shared] = 3 * a[:shared] + 1
            likeness = {}
            for lag in range(-30, 31):
                pairs = [(a[i], b[i + lag]) for i in range(size_a) if 0 <= i + lag < size_b]
                likeness[lag] = float(np.corrcoef(np.array(pairs).T)[0, 1])
            best = max(likeness, key=lambda lag: likeness[lag])
            found = audio.offset(a, b, 30)
            self.assertEqual((best, found[0]), (13, 13))
            self.assertAlmostEqual(found[1], likeness[best], 10)

    def test_drift_that_was_put_in_is_found(self) -> None:
        x = np.arange(100) * 1_000_000
        ppm, start, worst = audio.drift(np.stack([x, x + x // 20_000 + 12], axis=1))
        self.assertAlmostEqual(ppm, 50, 9)
        self.assertAlmostEqual(start, 12, 6)
        self.assertLess(worst, 1e-6)

    def test_the_file_for_rust_is_what_this_code_writes(self) -> None:
        def same(a: Any, b: Any) -> None:
            if isinstance(a, dict):
                self.assertEqual(a.keys(), b.keys())
                for k in a:
                    same(a[k], b[k])
            elif isinstance(a, list):
                self.assertEqual(len(a), len(b))
                for x, y in zip(a, b, strict=True):
                    same(x, y)
            elif isinstance(a, float) and isinstance(b, float):
                self.assertTrue(math.isclose(a, b, rel_tol=1e-9, abs_tol=1e-6), f"{a} {b}")
            else:
                self.assertEqual(a, b)

        same(json.loads(json.dumps(reference())), json.loads(REFERENCE.read_text(encoding="utf-8")))


if __name__ == "__main__":
    unittest.main()
