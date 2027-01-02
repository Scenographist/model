"""Empirical ordinal quantiles and preregistered cluster resampling."""

from collections import defaultdict
from collections.abc import Callable, Mapping, Sequence
from fractions import Fraction
from math import ceil
from random import Random

from ...canonical import Json, digest_of

QUARTILES = (Fraction(1, 4), Fraction(1, 2), Fraction(3, 4))
PERCENTILES = (Fraction(1, 40), Fraction(39, 40))
MIN_FAMILIES = 4


def quantiles(values: Sequence[Fraction], probabilities: Sequence[Fraction]) -> tuple[Fraction, ...]:
    """Inverse empirical CDF. All returned values are observed category points."""
    ordered = sorted(values)
    return tuple(ordered[ceil(q * len(ordered)) - 1] for q in probabilities)


def dominance(values: Sequence[Fraction]) -> Fraction:
    """Net share of upward versus downward moves. Ties remain in the denominator."""
    return sum(values, start=Fraction()) / len(values)


def clusters(rows: Sequence[tuple[str, str, Fraction]]) -> dict[str, tuple[Fraction, ...]]:
    """One contribution per subject. Lineage and disagreement must be handled before this step."""
    groups: dict[str, list[Fraction]] = defaultdict(list)
    for _, family, value in sorted(rows):
        groups[family].append(value)
    return {family: tuple(values) for family, values in sorted(groups.items())}


def interval(
    groups: Mapping[str, Sequence[Fraction]],
    statistic: Callable[[Sequence[Fraction]], Fraction],
    *,
    rounds: int,
    seed: int,
    fixed: bool,
) -> dict[str, Json] | None:
    """Draw subjects within a fixed exposure or within resampled whole scene families."""
    if not groups or (not fixed and len(groups) < MIN_FAMILIES):
        return None
    samples = tuple(groups[family] for family in sorted(groups))
    rng = Random(seed)  # noqa: S311 - prespecified reproducible inference, not credentials
    results = []
    for _ in range(rounds):
        selected = samples if fixed else tuple(rng.choice(samples) for _ in samples)
        draw = [rng.choice(subjects) for subjects in selected for _ in subjects]
        results.append(statistic(draw))
    lo, hi = quantiles(results, PERCENTILES)
    return {
        "method": "participant-percentile" if fixed else "scene-family-then-participant-percentile",
        "coverage": "19/20", "rounds": rounds, "low": str(lo), "high": str(hi),
    }  # fmt: skip


def seed_from(preregistered: str, *parts: str) -> int:
    return int(digest_of([preregistered, *parts]), 16)
