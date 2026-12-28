"""Ranking measures, each defined in one place and tested against numbers worked out by hand."""

import math
from collections.abc import Sequence
from random import Random


def ndcg(grades: Sequence[int], k: int) -> float | None:
    """Grades in ranked order, gain 2^g - 1. None when nothing has a grade above 0, so that it cannot count as good."""

    def gain(order: Sequence[int]) -> float:
        return math.fsum((2.0**g - 1) / math.log2(i + 2) for i, g in enumerate(order[:k]))

    best = gain(sorted(grades, reverse=True))
    return gain(grades) / best if best else None


def share(flags: Sequence[bool]) -> float | None:
    return sum(flags) / len(flags) if flags else None


def mean(values: Sequence[float]) -> float | None:
    return math.fsum(values) / len(values) if values else None


def quantile(values: Sequence[float], q: float) -> float | None:
    """The smallest value that at least `q` of all values do not exceed."""
    if not values:
        return None
    return sorted(values)[max(0, math.ceil(q * len(values)) - 1)]


def wilson(successes: int, total: int, z: float = 1.959963984540054) -> tuple[float, float] | None:
    """95 percent interval of a share. Zero failures in few trials does not give a share of exactly one."""
    if total == 0:
        return None
    p, n = successes / total, total
    middle = (p + z * z / (2 * n)) / (1 + z * z / n)
    half = z * math.sqrt(p * (1 - p) / n + z * z / (4 * n * n)) / (1 + z * z / n)
    return max(0.0, middle - half), min(1.0, middle + half)


def family_bootstrap(differences: Sequence[tuple[str, float]], rounds: int = 2000, seed: int = 0) -> tuple[float, float, float] | None:
    """Mean paired difference with a 95 percent interval. Families are drawn, not samples: variants of one room are
    not independent."""
    families: dict[str, list[float]] = {}
    for family, d in differences:
        families.setdefault(family, []).append(d)
    if len(families) < 2:
        return None
    groups = [families[f] for f in sorted(families)]
    r = Random(seed)  # noqa: S311 - not for secrets
    found = []
    for _ in range(rounds):
        drawn = [groups[int(r.random() * len(groups))] for _ in groups]
        found.append(math.fsum(map(math.fsum, drawn)) / sum(map(len, drawn)))
    found.sort()
    middle = math.fsum(d for _, d in differences) / len(differences)
    return middle, found[int(0.025 * rounds)], found[int(0.975 * rounds) - 1]
