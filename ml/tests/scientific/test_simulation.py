"""Closed forms, other solvers and published values. None of the expected numbers comes from the code under test."""

from __future__ import annotations

import json
import math
import unittest
from collections.abc import Callable
from fractions import Fraction
from functools import partial
from itertools import pairwise
from pathlib import Path
from typing import Any

import numpy as np
from scipy.integrate import dblquad
from scipy.optimize import brentq, minimize_scalar
from scipy.special import ellipk

from scenographist_ml.scientific import light, motion, sound
from scenographist_ml.scientific.checked import Array, Refused

from .make_reference import reference

NONE = np.empty((0, 3, 3))
REFERENCE = Path(__file__).parents[3] / "native/crates/sceno-simulation/tests/reference.json"


def gap_between(apart: Array, velocity: Array, t: float) -> float:
    return float(np.linalg.norm(apart + velocity * t)) - 1.5


class Case(unittest.TestCase):
    def refused(self, code: str, call: Callable[..., object], *args: Any) -> None:
        with self.assertRaises(Refused) as caught:
            call(*args)
        self.assertEqual(caught.exception.code, code)


class Light(Case):
    def test_inverse_square_and_incidence(self) -> None:
        # 900 cd, 3 m up and 4 m across: 900·(3/5)/25.
        self.assertAlmostEqual(light.illuminance([[0, 0, 0]], [[0, 2, 0]], [[4, 3, 0]], [900], NONE).value[0, 0], 21.6, 12)
        near, far = light.illuminance([[0, 0, 0], [0, -3, 0]], [[0, 1, 0]] * 2, [[0, 3, 0]], [100], NONE).value[:, 0]
        self.assertAlmostEqual(near / far, 4, 12)
        self.assertEqual(light.illuminance([[0, 0, 0]], [[0, -1, 0]], [[0, 3, 0]], [100], NONE).value[0, 0], 0)

    def test_a_wall_blocks_and_its_edge_is_where_it_should_be(self) -> None:
        # A screen from x = -1 to 1 at half height. Its shadow on the floor ends at x = 2.
        wall = [[[-1, 1.5, -1], [1, 1.5, -1], [1, 1.5, 1]], [[-1, 1.5, -1], [1, 1.5, 1], [-1, 1.5, 1]]]
        x = np.array([0, 1.999, 2.001, 5])
        lux = light.illuminance(np.stack([x, 0 * x, 0 * x], 1), [[0, 1, 0]] * 4, [[0, 3, 0]], [100], wall).value[:, 0]
        self.assertEqual((lux > 0).tolist(), [False, False, True, True])
        flat = [[[0, 1, 0], [1, 1, 0], [2, 1, 0]]]
        lit = light.illuminance([[0, 0, 0]], [[0, 1, 0]], [[0, 3, 0]], [100], flat).value[0, 0]
        self.assertGreater(lit, 0, "a triangle without area hides nothing")

    def test_only_what_stands_between_makes_a_shadow(self) -> None:
        # Below the point, on it, between, on the lamp, above the lamp.
        for y, want in ((-1, 10), (0, 10), (1.5, 0), (3, 10), (4, 10)):
            plate = [[[-1, y, -1], [1, y, -1], [0, y, 2]]]
            self.assertAlmostEqual(light.illuminance([[0, 0, 0]], [[0, 1, 0]], [[0, 3, 0]], [90], plate).value[0, 0], want, 12)

    def test_no_light_passes_between_the_two_triangles_of_a_wall(self) -> None:
        # Rays aimed at the diagonal of a slab, well inside its edges. Whatever the numbers round to, all are blocked.
        y, low, high = 2.0999999999999996, np.array([0.12, 1.2799999999999998]), np.array([1.12, 2.28])
        a, b, c, d = [low[0], y, low[1]], [high[0], y, low[1]], [high[0], y, high[1]], [low[0], y, high[1]]
        aim = low + np.linspace(0.01, 0.99, 400)[:, None] * (high - low)
        for lamp in ([0.8, 3, 2.2], [-1.3, 3.1, 0.7], [0.1, 9, 5.3]):
            floor = aim - (np.array([lamp[0], lamp[2]]) - aim) * y / (lamp[1] - y)
            points = np.stack([floor[:, 0], 0 * aim[:, 0], floor[:, 1]], axis=1)
            lux = light.illuminance(points, [[0, 1, 0]] * 400, [lamp], [100], [[a, b, c], [a, c, d]]).value
            self.assertEqual(int((lux > 0).sum()), 0)

    def test_rings_approach_the_disc_at_second_order(self) -> None:
        exact = light.disc_illuminance(1000, 0.5, 2)
        by_scipy = dblquad(lambda r, _: 1000 * r * 4 / (4 + r * r) ** 2, 0, 2 * math.pi, 0, 0.5)[0]
        self.assertAlmostEqual(exact / float(by_scipy), 1.0, 10)
        errors = [abs(light.disc_by_rings(1000, 0.5, 2, n) - exact) for n in (8, 16, 32, 64)]
        for a, b in pairwise(errors):
            self.assertAlmostEqual(math.log2(a / b), 2, delta=0.02)

    def test_refusals(self) -> None:
        good = ([[0, 0, 0]], [[0, 1, 0]], [[0, 3, 0]], [100], NONE)

        def put(i: int, x: Any) -> tuple[Any, ...]:
            return (*good[:i], x, *good[i + 1 :])

        self.refused("SINGULAR", light.illuminance, *put(2, [[0, 0, 0]]))
        self.refused("NO_DIRECTION", light.illuminance, *put(1, [[0, 0, 0]]))
        self.refused("OUT_OF_RANGE", light.illuminance, *put(3, [-1]))
        self.refused("NOT_FINITE", light.illuminance, *put(0, [[math.nan, 0, 0]]))
        self.refused("WRONG_SHAPE", light.illuminance, *put(1, [[0, 1]]))
        self.refused("NOT_NUMBERS", light.illuminance, *put(0, [["a", 0, 0]]))
        self.refused("OUT_OF_RANGE", light.illuminance, *put(2, [[0, 1e10, 0]]))
        self.refused("OUT_OF_RANGE", light.disc_illuminance, 1000, 0.5, 0)


class Sound(Case):
    def test_levels(self) -> None:
        self.assertAlmostEqual(float(sound.level(94, 1, 2).value), 94 - 6.020599913, 9)
        self.assertAlmostEqual(float(sound.level(94, 1, 11, 0.1).value), 94 - 20 * math.log10(11) - 1, 12)
        self.assertAlmostEqual(sound.sum_levels([80, 80]), 83.010299957, 9)
        self.assertAlmostEqual(sound.sum_levels([5000, 5000]), 5003.010299957, 6)
        self.refused("OUT_OF_RANGE", sound.level, 94, 1, 0)
        self.refused("NOT_FINITE", sound.level, math.inf, 1, 2)
        self.refused("WRONG_SHAPE", sound.sum_levels, [])

    def test_air_takes_what_the_standard_s_table_says(self) -> None:
        # Decibels per kilometre at 1000·10^(3k/10) Hz. Written from memory of ISO 9613-2, table 2: no copy was at hand. Check it against one.
        exact = 1000 * 10 ** (0.3 * np.arange(-4, 4))
        table = {
            (10, 70): "0.1 0.4 1.0 1.9 3.7 9.7 32.8 117",
            (20, 70): "0.1 0.3 1.1 2.8 5.0 9.0 22.9 76.6",
            (30, 70): "0.1 0.3 1.0 3.1 7.4 12.7 23.1 59.3",
            (15, 20): "0.3 0.6 1.2 2.7 8.2 28.2 88.8 202",
            (15, 50): "0.1 0.5 1.2 2.2 4.2 10.8 36.2 129",
            (15, 80): "0.1 0.3 1.1 2.4 4.1 8.3 23.7 82.8",
        }
        for (celsius, humidity), row in table.items():
            got = 1000 * sound.air_absorption(exact, celsius, humidity)
            for value, printed in zip(got, row.split(), strict=True):
                unit = 0.1 if "." in printed else 1.0
                self.assertLessEqual(abs(value - float(printed)), unit / 2 + 0.02 * unit, f"{celsius} °C, {humidity} %: {value} for {printed}")

    def test_air_is_refused_outside_its_range(self) -> None:
        for bad in ((49, 20, 50), (10_001, 20, 50), (1000, 51, 50), (1000, 20, 101)):
            self.refused("OUT_OF_RANGE", sound.air_absorption, *bad)

    def test_arrival(self) -> None:
        self.assertEqual(sound.arrival(343, 343, 48_000), (48_000, 0))
        self.assertEqual(sound.arrival(1, 2, 1), (1, Fraction(-1, 2)), "halves go up")
        self.assertAlmostEqual(float(sound.speed_of_sound(20)), 343.2, 12)
        self.refused("OUT_OF_RANGE", sound.arrival, 1, 0, 48_000)
        self.refused("OUT_OF_RANGE", sound.arrival, 1, 343, 44_100.5)


class Motion(Case):
    def test_a_move_matches_its_area_under_the_speed(self) -> None:
        for distance, speed, acceleration in ((5, 1.2, 0.8), (0.4, 1.2, 0.8)):
            ramp, cruise, top = motion.profile(distance, speed, acceleration)
            self.assertAlmostEqual(top * (ramp + cruise), distance, 12)
            t = np.linspace(0, 2 * ramp + cruise, 20_001)
            x = motion.position(distance, speed, acceleration, t).value
            v, a = np.gradient(x, t), np.diff(x, 2) / (t[1] - t[0]) ** 2
            self.assertLessEqual(v.max(), speed + 1e-9)
            self.assertLessEqual(np.abs(a).max(), acceleration + 1e-4)
            self.assertAlmostEqual(x[-1], distance, 12)
        self.assertEqual(motion.position(0, 1, 1, [-1, 0, 1]).value.tolist(), [0, 0, 0])

    def test_a_swing_has_the_period_of_the_elliptic_integral(self) -> None:
        period = 4 * math.sqrt(6 / motion.GRAVITY) * ellipk(math.sin(1.2 / 2) ** 2)
        end, _ = motion.swing(1.2, 0, 6, 0, period)
        np.testing.assert_allclose(end, [1.2, 0], atol=1e-10)

    def test_touching_against_a_search_that_does_not_use_the_formula(self) -> None:
        random, found = np.random.default_rng(1), 0
        for _ in range(1000):
            a, b, va, vb = random.uniform(-3, 3, (4, 3))
            gap = partial(gap_between, a - b, va - vb)
            low = minimize_scalar(gap, bounds=(0, 10), method="bounded", options={"xatol": 1e-12})
            want = 0.0 if gap(0) <= 0 else brentq(gap, 0, low.x, xtol=1e-13) if gap(low.x) < 0 else None
            got = motion.spheres_touch(motion.MovingSphere(a, 1, va), motion.MovingSphere(b, 0.5, vb), 10)
            self.assertEqual(got is None, want is None)
            if got is not None:
                found += 1
                self.assertAlmostEqual(got, float(want or 0), 9)
        self.assertGreater(found, 100)

    def test_boxes_touch(self) -> None:
        a, still = motion.MovingBox([0, 0, 0], [1, 1, 1], [1, 0, 0]), [0, 0, 0]
        ahead = motion.MovingBox([3, 0, 0], [4, 1, 1], still)
        self.assertEqual(motion.boxes_touch(a, ahead, 10), 2)
        self.assertEqual(motion.boxes_touch(a, motion.MovingBox([3, 1, 0], [4, 2, 1], still), 10), 2, "sliding along an edge touches")
        self.assertIsNone(motion.boxes_touch(a, motion.MovingBox([3, 1.001, 0], [4, 2, 1], still), 10))
        self.assertIsNone(motion.boxes_touch(a, ahead, 1.999))
        self.refused("OUT_OF_RANGE", motion.boxes_touch, motion.MovingBox([2, 0, 0], [1, 1, 1], still), a, 1)


class Reference(unittest.TestCase):
    def test_the_file_for_rust_is_what_this_code_writes(self) -> None:
        def same(a: Any, b: Any, at: str = "reference") -> None:
            if isinstance(a, dict):
                self.assertEqual(a.keys(), b.keys(), at)
                for k in a:
                    same(a[k], b[k], f"{at}.{k}")
            elif isinstance(a, list):
                self.assertEqual(len(a), len(b), at)
                for i, (x, y) in enumerate(zip(a, b, strict=True)):
                    same(x, y, f"{at}[{i}]")
            elif isinstance(a, float) and isinstance(b, float):
                self.assertTrue(math.isclose(a, b, rel_tol=1e-9, abs_tol=1e-12), f"{at}: {a} {b}")
            else:
                self.assertEqual(a, b, at)

        same(json.loads(json.dumps(reference())), json.loads(REFERENCE.read_text(encoding="utf-8")))


if __name__ == "__main__":
    unittest.main()
