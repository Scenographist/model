"""Prespecified ordinal scoring, cluster-resampled gains and selective risk."""

from collections import defaultdict
from collections.abc import Sequence
from dataclasses import dataclass
from math import ceil

import numpy as np

from ...canonical import Json
from ...errors import need
from .components import clusters
from .contract import Cohort
from .models import Matrix, cdf, histogram

COVERAGE_CUTS = (0.15, 0.25, 0.4, 0.6, 1.0)
BOOTSTRAPS = 1000


@dataclass(frozen=True, slots=True)
class Estimate:
    probability: Matrix
    radius: float


def loss(probability: Matrix, target: Matrix) -> float:
    return float(np.mean((cdf(probability) - cdf(target)) ** 2))


def paired(
    rows: Sequence[Cohort],
    candidate: Sequence[Estimate | None],
    baseline: Sequence[Estimate | None],
    *,
    seed: int,
    alpha: float,
) -> dict[str, Json]:
    groups = clusters(rows)
    # Preserve the full-set dependency components even if their connecting exposures abstain.
    gains = []
    pairs = 0
    for group in groups:
        differences = [
            loss(base.probability, histogram(rows[i])) - loss(trial.probability, histogram(rows[i]))
            for i in group
            if (trial := candidate[i]) is not None and (base := baseline[i]) is not None
        ]
        if differences:
            pairs += len(differences)
            gains.append(float(np.mean(differences)))
    interval: list[float] | None = None
    if len(gains) >= 2:
        rng = np.random.default_rng(seed)
        selected = rng.choice(gains, (BOOTSTRAPS, len(gains)), replace=True)
        interval = [float(x) for x in np.quantile(selected.mean(axis=1), (alpha / 2, 1 - alpha / 2))]
    return {"pairs": pairs, "clusters": len(gains), "gain": float(np.mean(gains)) if gains else None, "interval": interval}


def summarize(rows: Sequence[Cohort], estimates: Sequence[Estimate | None]) -> dict[str, Json]:
    need(len(rows) == len(estimates) and bool(rows), "PREDICTOR_SHAPE", "metric inputs require matching cohorts and estimates")
    groups = clusters(rows)
    cells = []
    bins: dict[int, list[tuple[float, float, float]]] = defaultdict(list)
    for group in groups:
        for i in group:
            result = estimates[i]
            if result is None:
                continue
            observed = histogram(rows[i])
            p, q = cdf(result.probability), cdf(observed)
            weight = 1 / len(group)
            for x, y in zip(p, q, strict=True):
                bins[min(9, int(x * 10))].append((float(x), float(y), weight))
            cells.append((
                result.radius, loss(result.probability, observed), float(-observed @ np.log(result.probability)),
                float(np.mean(abs(p - q))), bool(np.max(abs(p - q)) <= result.radius), weight,
            ))  # fmt: skip
    total_weight = len(groups)
    predicted = sum(cell[5] for cell in cells)
    error = sum(abs(sum((forecast - observed) * w for forecast, observed, w in b)) for b in bins.values())
    risk_points: list[Json] = []
    for cut in COVERAGE_CUTS:
        viable = [cell for cell in cells if cell[0] <= cut]
        weight = sum(cell[5] for cell in viable)
        risk_points.append(
            {"maxRadius": cut, "coverage": weight / total_weight,
             "risk": sum(cell[1] * cell[5] for cell in viable) / weight if weight else None}
        )  # fmt: skip

    def mean(index: int) -> float | None:
        return sum(float(cell[index]) * cell[5] for cell in cells) / predicted if predicted else None

    return {
        "cohorts": len(rows), "clusters": len(groups), "predicted": len(cells), "coverage": predicted / total_weight,
        "rps": mean(1), "ordinalLogLoss": mean(2), "normalizedAbsoluteError": mean(3), "intervalCoverage": mean(4),
        "cdfCalibrationError": error / (predicted * (len(rows[0].counts) - 1)) if predicted else None, "riskCoverage": risk_points,
    }  # fmt: skip


def required(count: int, fraction: float) -> int:
    return ceil(count * fraction)
