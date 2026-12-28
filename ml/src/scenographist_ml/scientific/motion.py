"""Moves with limited speed and acceleration, a swinging load, and when moving objects touch."""

from __future__ import annotations

from dataclasses import dataclass

import numpy as np
from numpy.typing import ArrayLike
from scipy.integrate import solve_ivp
from scipy.optimize import brentq

from .checked import Array, Refused, Result, numbers

GRAVITY = 9.80665
ASSUMPTIONS_SWING = ("a point load on a weightless bar that does not bend", "one plane, linear damping", "the point it hangs from does not move")


def profile(distance: float, top_speed: float, acceleration: float) -> tuple[float, float, float]:
    """Seconds of speeding up, of constant speed, and the highest speed, for a move from rest to rest."""
    s = float(numbers("distance", distance, (), at_least=0))
    v = float(numbers("top speed", top_speed, (), above=0))
    a = float(numbers("acceleration", acceleration, (), above=0))
    # Too short to reach the top speed: speed up half way, then slow down.
    reached = min(v, float(np.sqrt(s * a)))
    ramp = reached / a
    return ramp, max(0.0, s / reached - ramp) if reached else 0.0, reached


def position(distance: float, top_speed: float, acceleration: float, times: ArrayLike) -> Result:
    """Metres from the start at each time. Before the move 0, after it the whole distance."""
    ramp, cruise, v = profile(distance, top_speed, acceleration)
    t = numbers("times", times, (None,))
    end = 2 * ramp + cruise
    x = np.select(
        [t <= 0, t < ramp, t < ramp + cruise, t < end],
        [0.0 * t, acceleration * t**2 / 2, acceleration * ramp**2 / 2 + v * (t - ramp), distance - acceleration * (end - t) ** 2 / 2],
        distance,
    )
    return Result(np.asarray(x), "m", ("rest to rest, constant acceleration, no jerk limit",))


def swing(angle: float, rate: float, length: float, damping: float, time: float) -> tuple[Array, Result]:
    """Angle and rate of a load hanging from a fixed point after `time`: a'' = -(g/L) sin(a) - c a'. Eighth order, tight tolerance."""
    start = numbers("start", [angle, rate], (2,))
    hang = float(numbers("length", length, (), above=0))
    c = float(numbers("damping", damping, (), at_least=0))
    t = float(numbers("time", time, (), above=0))
    run = solve_ivp(lambda _, y: [y[1], -GRAVITY / hang * np.sin(y[0]) - c * y[1]], (0, t), start, method="DOP853", rtol=1e-13, atol=1e-14)
    if not run.success:
        raise Refused("NOT_CONVERGED", run.message)
    end = run.y[:, -1]
    return end, Result(end, "rad, rad/s", ASSUMPTIONS_SWING)


@dataclass(frozen=True)
class MovingBox:
    low: ArrayLike
    high: ArrayLike
    velocity: ArrayLike


@dataclass(frozen=True)
class MovingSphere:
    centre: ArrayLike
    radius: float
    velocity: ArrayLike


def boxes_touch(a: MovingBox, b: MovingBox, horizon: float) -> float | None:
    """The first time from 0 to `horizon` at which two moving boxes share a point, or None.

    Assumes straight lines at constant speed, and no deformation, drives or cables.
    """
    la, ha, va, lb, hb, vb = (numbers("box", x, (3,)) for x in (a.low, a.high, a.velocity, b.low, b.high, b.velocity))
    end = float(numbers("horizon", horizon, (), at_least=0))
    if (la > ha).any() or (lb > hb).any():
        raise Refused("OUT_OF_RANGE", "a box has its low corner above its high corner")
    enter, leave = 0.0, end
    for k in range(3):
        v = vb[k] - va[k]
        if v == 0:
            if hb[k] < la[k] or lb[k] > ha[k]:
                return None
            continue
        one, other = (la[k] - hb[k]) / v, (ha[k] - lb[k]) / v
        enter, leave = max(enter, min(one, other)), min(leave, max(one, other))
    return float(enter) + 0.0 if enter <= leave else None


def spheres_touch(a: MovingSphere, b: MovingSphere, horizon: float) -> float | None:
    """The first time from 0 to `horizon` at which two moving spheres touch, or None. Assumes what `boxes_touch` does."""
    p = numbers("centre", a.centre, (3,)) - numbers("centre", b.centre, (3,))
    v = numbers("velocity", a.velocity, (3,)) - numbers("velocity", b.velocity, (3,))
    r = float(numbers("radius", a.radius, (), at_least=0)) + float(numbers("radius", b.radius, (), at_least=0))
    end = float(numbers("horizon", horizon, (), at_least=0))
    apart, closing, speed = p @ p - r * r, p @ v, v @ v
    if apart <= 0:
        return 0.0
    if closing >= 0:
        return None
    room = closing * closing - speed * apart
    if room < 0:
        return None
    # The smaller root, in the form that does not subtract two nearly equal numbers.
    t = apart / (-closing + np.sqrt(room))
    return float(t) if t <= end else None


def falling_touch(a: MovingSphere, b: MovingSphere, pull_a: ArrayLike, pull_b: ArrayLike, horizon: float) -> float | None:
    """The first time from 0 to `horizon` at which two spheres touch, each with a constant acceleration, or None.

    The squared distance is of fourth degree in time. Between two times at which it turns it only rises or only falls, so
    each stretch has at most one crossing. A touch that is lighter than 1e-12 of the squared radius may be missed.
    """
    p = numbers("centre", a.centre, (3,)) - numbers("centre", b.centre, (3,))
    v = numbers("velocity", a.velocity, (3,)) - numbers("velocity", b.velocity, (3,))
    g = (numbers("pull", pull_a, (3,)) - numbers("pull", pull_b, (3,))) / 2
    r = float(numbers("radius", a.radius, (), at_least=0)) + float(numbers("radius", b.radius, (), at_least=0))
    end = float(numbers("horizon", horizon, (), at_least=0))

    def gap(t: float) -> float:
        way = p + v * t + g * t * t
        return float(way @ way) - r * r

    if gap(0) <= 0:
        return 0.0
    slope = np.polynomial.Polynomial([2 * p @ v, 2 * (v @ v + 2 * p @ g), 6 * v @ g, 4 * g @ g])
    turns = [float(t.real) for t in np.asarray(slope.trim().roots(), dtype=np.complex128) if abs(t.imag) <= 1e-7 * (1 + abs(t)) and 0 < t.real < end]
    before = 0.0
    for t in [*sorted(turns), end]:
        if gap(t) <= 1e-12 * r * r:
            return float(brentq(gap, before, t, xtol=1e-14)) if gap(t) < 0 else t
        before = t
    return None
