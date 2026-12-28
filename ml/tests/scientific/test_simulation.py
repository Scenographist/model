"""Closed forms, other solvers and published values. None of the expected numbers comes from the code under test."""

from __future__ import annotations

import json
import math
import unittest
from collections.abc import Callable
from fractions import Fraction
from functools import partial
from itertools import pairwise, permutations, product
from pathlib import Path
from typing import Any

import numpy as np
from scipy.integrate import dblquad, quad, simpson, solve_ivp
from scipy.optimize import brentq, minimize_scalar
from scipy.special import ellipk

from scenographist_ml.scientific import light, motion, sound
from scenographist_ml.scientific.checked import Array, Refused
from scenographist_ml.scientific.uncertainty import how_sure

from .make_reference import reference
from .make_seam import FILE as SEAM
from .make_seam import seam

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

    def test_a_beam_brings_all_its_lumens_to_the_floor(self) -> None:
        angles, candela = np.radians([0, 5, 12, 20, 30]), np.array([9000, 8000, 4000, 700, 0])
        by_quadrature = quad(lambda a: 2 * math.pi * np.interp(a, angles, candela) * math.sin(a), 0, angles[-1], points=angles[1:-1], epsabs=1e-9)[0]
        self.assertAlmostEqual(light.flux(angles, candela) / by_quadrature, 1, 12)
        # An even source: 4 pi times its candela. A cosine beam: pi times.
        self.assertAlmostEqual(light.flux([0, math.pi], [50, 50]), 200 * math.pi, 10)
        fine = np.linspace(0, math.pi / 2, 4001)
        self.assertAlmostEqual(light.flux(fine, 50 * np.cos(fine)), 50 * math.pi, 5)

        def on_floor(r: float) -> float:
            return float(light.beam([[r, 0, 0]], [[0, 1, 0]], ([[0, 4, 0]], [[0, -2, 0]]), (angles, candela), NONE).value[0, 0]) * 2 * math.pi * r

        rings = (4 * np.tan(angles)).tolist()
        lumens = quad(on_floor, 0, rings[-1], points=rings[1:-1], epsabs=1e-7, limit=200)[0]
        self.assertAlmostEqual(lumens / by_quadrature, 1, 9)

    def test_a_beam_turns_with_its_axis_and_ends_with_its_table(self) -> None:
        table = ([0, math.radians(10), math.radians(20)], [1000, 600, 0])
        lamp, down = [[0, 3, 0]], [[0, 1, 0]]
        # At 45 degrees along the axis, and 5 and 25 degrees beside it.
        lux = [
            light.beam([[3 * math.tan(math.radians(45 + by)), 0, 0]], down, (lamp, [[1, -1, 0]]), table, NONE).value[0, 0] for by in (0, 5, -5, 25)
        ]
        far = [9 / math.cos(math.radians(45 + by)) ** 3 for by in (0, 5, -5)]
        for got, want in zip(lux, [1000 * 3 / 3 / far[0], 800 / far[1], 800 / far[2], 0], strict=True):
            self.assertAlmostEqual(got, want, 10)
        wall = [[[-9, 1, -9], [9, 1, -9], [0, 1, 9]]]
        self.assertEqual(light.beam([[0, 0, 0]], down, (lamp, [[0, -1, 0]]), table, wall).value[0, 0], 0)
        for bad in (([0], [1]), ([0.1, 1], [1, 1]), ([0, 1, 1], [1, 1, 1]), ([0, 4], [1, 1]), ([0, 1], [1, -1])):
            self.refused("OUT_OF_RANGE", light.flux, *bad)
        self.refused("NO_DIRECTION", light.beam, [[0, 0, 0]], down, (lamp, [[0, 0, 0]]), table, NONE)

    def test_the_half_shadow_of_a_wall_is_the_share_of_the_lamp_that_shows(self) -> None:
        # A lamp of 5 cm radius 4 m up, as many small lamps, and the edge of a screen half way. Seen from the floor the
        # edge moves over the lamp by as much as the point moves to the other side.
        side = (np.arange(60) + 0.5) / 30 - 1
        x, z = np.meshgrid(side, side)
        inside = x**2 + z**2 < 1
        lamps = np.stack([0.05 * x[inside], np.full(inside.sum(), 4.0), 0.05 * z[inside]], axis=1)
        screen = [[[-50, 2, -50], [0, 2, -50], [0, 2, 50]], [[-50, 2, -50], [0, 2, 50], [-50, 2, 50]]]
        for cut in (-1.2, -0.7, -0.2, 0.31, 0.8, 1.1):
            point = [[-0.05 * cut, 0, 0]]
            seen = [light.illuminance(point, [[0, 1, 0]], lamps, np.ones(len(lamps)), what).value.sum() for what in (screen, NONE)]
            self.assertAlmostEqual(seen[0] / seen[1], float(light.share_of_disc(cut)), delta=0.012)
        self.assertEqual(light.share_of_disc([-1, 0, 1, 2]).tolist(), [1, 0.5, 0, 0])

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

    def test_level_equals_the_intensity_followed_outwards(self) -> None:
        # dI/dr = -2I/r - I·a·ln(10)/10: the same energy over a larger ball, less what the air takes.
        for air in (0.0, 0.005, 0.1):
            run = solve_ivp(lambda r, i, air=air: -2 * i / r - i * air * math.log(10) / 10, (1, 60), [1.0], method="DOP853", rtol=1e-12, atol=1e-30)
            self.assertAlmostEqual(float(sound.level(94, 1, 60, air).value), 94 + 10 * math.log10(run.y[0, -1]), 9)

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

    def test_a_swing_keeps_its_energy_and_damping_takes_it_in_step(self) -> None:
        def energy(state: Array) -> float:
            return float((6 * state[1]) ** 2 / 2 + motion.GRAVITY * 6 * (1 - math.cos(state[0])))

        before = energy(np.array([1.2, 0]))
        for time in (3, 40):
            self.assertAlmostEqual(energy(motion.swing(1.2, 0, 6, 0, time)[0]) / before, 1, 9)
        # Lost energy is the work of the damping, c·(L·rate)², summed over the way.
        times = np.linspace(0, 5, 401)
        rates = np.array([0.0, *(motion.swing(1.2, 0, 6, 0.1, t)[0][1] for t in times[1:])])
        self.assertAlmostEqual(before - energy(motion.swing(1.2, 0, 6, 0.1, 5)[0]), float(simpson(0.1 * (6 * rates) ** 2, x=times)), 6)

    def test_falling_spheres_against_an_integrator_that_watches_the_gap(self) -> None:
        ball = motion.MovingSphere
        drop = motion.falling_touch(ball([0, 10, 0], 0.5, [0, 0, 0]), ball([0, 0, 0], 0.5, [0, 0, 0]), [0, -motion.GRAVITY, 0], [0, 0, 0], 5)
        self.assertAlmostEqual(drop or 0, math.sqrt(18 / motion.GRAVITY), 12)
        random, found, turned = np.random.default_rng(3), 0, 0
        for _ in range(400):
            (a, b, va, vb), (ga, gb) = random.uniform(-3, 3, (4, 3)), random.uniform(-2, 2, (2, 3))

            def gap(_: float, y: Array) -> float:
                return float(np.linalg.norm(y[:3])) - 1.5

            gap.terminal, gap.direction = True, -1  # type: ignore[attr-defined]
            pull = ga - gb
            run = solve_ivp(
                lambda _, y, pull=pull: [*y[3:], *pull], (0, 10), [*(a - b), *(va - vb)], events=gap, max_step=0.04, rtol=1e-10, atol=1e-12
            )
            want = 0.0 if gap(0, a - b) <= 0 else run.t_events[0][0] if len(run.t_events[0]) else None
            got = motion.falling_touch(ball(a, 1, va), ball(b, 0.5, vb), ga, gb, 10)
            self.assertEqual(got is None, want is None)
            if got is not None:
                found += 1
                self.assertAlmostEqual(got, float(want or 0), 6)
                turned += got > 0 and motion.spheres_touch(ball(a, 1, va), ball(b, 0.5, vb), 10) is None
        self.assertGreater(found, 35)
        self.assertGreater(turned, 5, "some touch only because they are pulled")
        for i in range(50):
            a, b, va, vb = random.uniform(-3, 3, (4, 3))
            straight, bent = (
                motion.spheres_touch(ball(a, 1, va), ball(b, 0.5, vb), 10),
                motion.falling_touch(ball(a, 1, va), ball(b, 0.5, vb), [i, 1, 2], [i, 1, 2], 10),
            )
            self.assertEqual(straight is None, bent is None)
            self.assertAlmostEqual(straight or 0, bent or 0, 9)
        self.assertIsNone(motion.falling_touch(ball([5, 0, 0], 1, [0, 0, 0]), ball([0, 0, 0], 1, [0, 0, 0]), [0, 0, 0], [0, 0, 0], 10))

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

    def test_a_wall_of_two_triangles_has_no_seam(self) -> None:
        self.assertEqual(json.loads(json.dumps(seam())), json.loads(SEAM.read_text(encoding="utf-8")))
        orders = list(permutations(range(3)))
        for wall in seam()["walls"]:
            a, b, c, d = wall["corners"]
            start, end = (np.array([r[k] for r in wall["rays"]]) for k in ("from", "to"))
            reach = np.linalg.norm(end - start, axis=1)
            want = [r["blocked"] for r in wall["rays"]]
            for one, two in product(orders, orders):
                solid = np.array([[[a, b, c][k] for k in one], [[a, c, d][k] for k in two]])
                self.assertEqual(light.blocked(start, (end - start) / reach[:, None], reach, solid).tolist(), want, (one, two))


class HowSureItIs(Case):
    """Expected spreads are closed forms: products add relative variances, and a normal input stays normal in a sum."""

    def test_a_sum_and_a_product(self) -> None:
        plain = how_sure(lambda a, b: 3 * a - 4 * b, {"a": (10, 0.4), "b": (1, 0.4)}, draws=40_000)
        self.assertAlmostEqual(plain.value or 0, 26, 12)
        self.assertAlmostEqual(plain.share["a"], 9 / 25, 9)
        self.assertAlmostEqual(plain.share["b"], 16 / 25, 9)
        # 40,000 draws know a deviation to 0.35%, and the ends of the 95% to about 1%.
        self.assertLess(abs((plain.deviation or 0) - 2), 4 * 2 / math.sqrt(80_000))
        self.assertLess(abs((plain.high or 0) - 26 - 1.95996 * 2), 0.08)
        self.assertTrue(plain.linear)
        lux = how_sure(light_below, {"cd": (900, 45), "m": (3, 0.06)}, draws=20_000)
        # E = I/d², so (dE/E)² = 0.05² + (2·0.02)².
        self.assertLess(abs((lux.deviation or 0) / 100 / math.hypot(0.05, 0.04) - 1), 0.03)
        self.assertAlmostEqual(lux.share["cd"], 25 / 41, 2)

    def test_the_spread_settles_with_more_draws(self) -> None:
        """The error of the deviation falls with the root of the number of draws."""

        def off(draws: int) -> float:
            found = [how_sure(lambda a: a, {"a": (0, 1)}, draws=draws, seed=k).deviation or 0 for k in range(60)]
            return float(np.sqrt(np.mean((np.array(found) - 1) ** 2)))

        few, many = off(200), off(3200)
        self.assertAlmostEqual(few * math.sqrt(400), 1, delta=0.35)
        self.assertAlmostEqual(few / many, 4, delta=1.4)

    def test_a_bent_formula_is_not_called_straight(self) -> None:
        # The middle is the lowest point of a square, so the straight-line rule sees no spread at all.
        bowl = how_sure(lambda x: x * x, {"x": (0, 1)}, draws=20_000)
        self.assertFalse(bowl.linear)
        self.assertEqual(bowl.share, {})
        self.assertAlmostEqual(bowl.deviation or 0, math.sqrt(2), delta=0.06)

    def test_pieces_that_may_miss_each_other(self) -> None:
        """Two spheres of 0.5 m pass with their middles 1 m apart, give or take 0.1 m: in half of the cases they touch."""

        def touch(aside: float) -> float | None:
            still = motion.MovingSphere([0, 0, 0], 0.5, [0, 0, 0])
            return motion.spheres_touch(still, motion.MovingSphere([5, aside, 0], 0.5, [-1, 0, 0]), 10)

        near = how_sure(touch, {"aside": (1.0, 0.1)})
        self.assertAlmostEqual(near.without_answer, 0.5, delta=4 * 0.5 / math.sqrt(near.draws))
        self.assertFalse(near.linear)
        far = how_sure(touch, {"aside": (3.0, 0.1)})
        self.assertEqual((far.value, far.deviation, far.low, far.without_answer), (None, None, None, 1))

    def test_what_is_refused(self) -> None:
        self.refused("OUT_OF_RANGE", partial(how_sure, abs, {}))
        self.refused("OUT_OF_RANGE", partial(how_sure, lambda a: a, {"a": (1, -1)}))
        self.refused("OUT_OF_RANGE", partial(how_sure, lambda a: a, {"a": (1, 1)}, draws=5))
        self.refused("NOT_FINITE", partial(how_sure, lambda _: math.inf, {"_": (1, 1)}))
        # 49 °C give or take 2 leaves the range of the formula, so no number is given for the part that is inside.
        self.refused("OUT_OF_RANGE", partial(how_sure, lambda t: float(sound.air_absorption(1000, t, 50)), {"t": (49, 2)}))
        exact = how_sure(lambda a: a, {"a": (2, 0)})
        self.assertEqual((exact.value, exact.deviation, exact.low, exact.high, exact.linear), (2, 0, 2, 2, True))
        self.assertEqual(how_sure(lambda a: a, {"a": (2, 1)}), how_sure(lambda a: a, {"a": (2, 1)}))


def light_below(cd: float, m: float) -> float:
    return float(light.illuminance([[0, 0, 0]], [[0, 1, 0]], [[0, m, 0]], [cd], NONE).value[0, 0])


if __name__ == "__main__":
    unittest.main()
