"""Sound in still, even air without walls: level, arrival, and what the air takes away."""

from __future__ import annotations

from fractions import Fraction

import numpy as np
from numpy.typing import ArrayLike

from .checked import Array, Refused, Result, numbers

ASSUMPTIONS = (
    "a point source that radiates evenly, heard outside its near field",
    "still air of one temperature and humidity; no walls, floor, people, wind or scatter",
    "sources do not interfere: their energies add",
)
T0 = 293.15
T_TRIPLE = 273.16
P0 = 101.325


def speed_of_sound(celsius: ArrayLike) -> Array:
    """Metres per second in dry air, 343.2·√(T/293.15)."""
    t = numbers("temperature", celsius, np.shape(celsius), at_least=-73.0) + 273.15
    if (t > 330).any():
        raise Refused("OUT_OF_RANGE", "the temperature has to be at most 56.85 °C")
    return np.asarray(343.2 * np.sqrt(t / T0))


def air_absorption(frequency: ArrayLike, celsius: float, humidity: float, kilopascal: float = P0) -> Array:
    """Decibels per metre for a pure tone, by the formula of ISO 9613-1, written from memory.

    Humidity is relative, in percent. See docs/gpu/simulation.md for what still has to be checked."""
    f = numbers("frequency", frequency, np.shape(frequency), above=0)
    t = float(numbers("temperature", celsius, (), at_least=-20)) + 273.15
    rh = float(numbers("humidity", humidity, (), at_least=0))
    p = float(numbers("pressure", kilopascal, (), above=0)) / P0
    if t > 323.15 or rh > 100 or p > 2 or (f / p < 50).any() or (f / p > 10_000).any():
        raise Refused("OUT_OF_RANGE", "supported: -20 to 50 °C, 0 to 100 %, up to 200 kPa, 50 Hz to 10 kHz")
    saturation = 10 ** (-6.8346 * (T_TRIPLE / t) ** 1.261 + 4.6151)
    h = rh * saturation / p
    oxygen = p * (24 + 4.04e4 * h * (0.02 + h) / (0.391 + h))
    nitrogen = p * (t / T0) ** -0.5 * (9 + 280 * h * np.exp(-4.170 * ((t / T0) ** (-1 / 3) - 1)))
    classical = 1.84e-11 / p * (t / T0) ** 0.5
    relaxing = (t / T0) ** -2.5 * (
        0.01275 * np.exp(-2239.1 / t) / (oxygen + f**2 / oxygen) + 0.1068 * np.exp(-3352.0 / t) / (nitrogen + f**2 / nitrogen)
    )
    return np.asarray(8.686 * f**2 * (classical + relaxing))


def level(level_at_reference: ArrayLike, reference_m: float, distance_m: ArrayLike, absorption_db_per_m: float = 0.0) -> Result:
    """20 log10 of the distance ratio is lost, and the absorption times the way, in decibels."""
    l0 = numbers("level", level_at_reference, np.shape(level_at_reference))
    r0 = float(numbers("reference distance", reference_m, (), above=0))
    r = numbers("distance", distance_m, np.shape(distance_m), above=0)
    a = float(numbers("absorption", absorption_db_per_m, (), at_least=0))
    return Result(np.asarray(l0 - 20 * np.log10(r / r0) - a * (r - r0)), "dB", ASSUMPTIONS)


def sum_levels(levels: ArrayLike) -> float:
    """The level of sources that do not interfere: 10·log10 Σ 10^(L/10)."""
    given = numbers("levels", levels, (None,))
    if not len(given):
        raise Refused("WRONG_SHAPE", "no levels")
    top = given.max()
    return float(top + 10 * np.log10(np.sum(10 ** ((given - top) / 10))))


def arrival(distance_m: float, speed: float, sample_rate: int) -> tuple[int, Fraction]:
    """The sample nearest to the arrival, and what rounding left out, in samples. Exact from the two floats onward."""
    d, c = numbers("distance", distance_m, (), at_least=0), numbers("speed", speed, (), above=0)
    if isinstance(sample_rate, bool) or not isinstance(sample_rate, int) or not 1 <= sample_rate <= 768_000:
        raise Refused("OUT_OF_RANGE", "the sample rate is a whole number up to 768,000")
    exact = Fraction(float(d)) / Fraction(float(c)) * sample_rate
    # Halves go up, as in the product's clock.
    nearest = (2 * exact.numerator + exact.denominator) // (2 * exact.denominator)
    return nearest, exact - nearest
