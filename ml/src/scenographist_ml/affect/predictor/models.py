"""Small CPU baselines using normalized cohort histograms and bounded linear algebra."""

from collections.abc import Sequence
from dataclasses import dataclass
from typing import Protocol

import numpy as np
from numpy.typing import NDArray

from ...canonical import Json, digest_of
from .components import clusters
from .contract import COMPACT, Cohort, Condition, Plan

type Matrix = NDArray[np.float64]
type Key = tuple[str | None, ...]
type Mask = tuple[int, ...]
MIN_FIT_CLUSTERS = 8
RIDGE = 0.05


# These ports receive only bounded arrays of environmental summaries and cohort class proportions.
# Any new estimator must be integrated and approved separately before it can enter the serving gate.
class AggregateEstimator(Protocol):
    def distribution(self, values: Matrix) -> Matrix: ...
    def wire(self) -> dict[str, Json]: ...


class AggregateTrainer(Protocol):
    def fit(self, inputs: Matrix, distributions: Matrix, weights: Matrix) -> AggregateEstimator: ...


def probabilities(values: Matrix) -> Matrix:
    bounded = np.maximum(values, 1e-8)
    return bounded / bounded.sum(axis=-1, keepdims=True)


def cdf(values: Matrix) -> Matrix:
    return np.cumsum(values, axis=-1)[..., :-1]


def from_cdf(values: Matrix) -> Matrix:
    return probabilities(np.diff(np.r_[0.0, values, 1.0]))


def sigmoid(values: Matrix) -> Matrix:
    return 1.0 / (1.0 + np.exp(-np.clip(values, -30, 30)))


def histogram(row: Cohort) -> Matrix:
    counts = np.asarray(row.counts, dtype=np.float64)
    return counts / counts.sum()


def vector(condition: Condition, mask: Mask) -> Matrix:
    return np.asarray([condition.measurements[index] for index in mask], dtype=np.float64)


def mask_for(condition: Condition, arm: str) -> Mask:
    width = len(condition.measurements) if arm == "relational" else len(COMPACT)
    return tuple(i for i, value in enumerate(condition.measurements[:width]) if value is not None)


def context_for(condition: Condition, arm: str) -> Key:
    return (*condition.stratum(), *condition.scenario()) if arm in ("context", "relational") else condition.stratum()


@dataclass(frozen=True, slots=True)
class Baseline:
    arm: str
    mean: Matrix
    scale: Matrix
    low: Matrix
    high: Matrix
    precision: Matrix
    weights: Matrix
    intercepts: Matrix

    def wire(self) -> dict[str, Json]:
        return {
            "arm": self.arm, "mean": self.mean.tolist(), "scale": self.scale.tolist(), "low": self.low.tolist(),
            "high": self.high.tolist(), "precision": self.precision.tolist(), "weights": self.weights.tolist(),
            "intercepts": self.intercepts.tolist(),
        }  # fmt: skip

    def distribution(self, values: Matrix) -> Matrix:
        normed = (values - self.mean) / self.scale
        if self.arm == "empirical":
            return self.intercepts.copy()
        if self.arm == "ridge":
            return probabilities(normed @ self.weights + self.intercepts)
        return from_cdf(sigmoid(self.intercepts - normed @ self.weights))

    def supports(self, values: Matrix) -> bool:
        # Box bounds plus a regularized covariance distance catch extrapolation within a multivariate box.
        tolerance = np.maximum(1e-9, 0.1 * (self.high - self.low))
        standardized = (values - self.mean) / self.scale
        return bool(
            np.all(values >= self.low - tolerance)
            and np.all(values <= self.high + tolerance)
            and standardized @ self.precision @ standardized <= 9 * max(1, len(standardized))
        )


def _ordinal(x: Matrix, y: Matrix, weight: Matrix) -> tuple[Matrix, Matrix]:
    """Fit a proportional-odds cumulative model by bounded projected gradient."""
    cumulative = cdf(y)
    mean = np.clip(weight @ cumulative, 0.01, 0.99)
    intercepts = np.log(mean / (1 - mean))
    slopes = np.zeros(x.shape[1])
    step = 0.7 / (1 + x.shape[1])
    for _ in range(260):
        error = (sigmoid(intercepts - (x @ slopes)[:, None]) - cumulative) * weight[:, None]
        intercepts = np.sort(intercepts - step * error.sum(axis=0))
        slopes -= step * (RIDGE * slopes - x.T @ error.mean(axis=1))
    return slopes, intercepts


def fit(rows: Sequence[Cohort], arm: str, mask: Mask) -> Baseline:
    x = np.stack([vector(row.condition, mask) for row in rows])
    y = np.stack([histogram(row) for row in rows])
    # Each connected component gets one vote, regardless of repeated takes or linked participants.
    groups = clusters(rows)
    weight = np.empty(len(rows))
    for group in groups:
        weight[list(group)] = 1 / (len(group) * len(groups))
    mean = weight @ x
    scale = np.sqrt(weight @ (x - mean) ** 2)
    scale = np.where(scale > 1e-9, scale, 1.0)
    z = (x - mean) / scale
    precision = np.linalg.inv(z.T @ (weight[:, None] * z) + RIDGE * np.eye(z.shape[1]))
    prior = weight @ y
    if arm == "empirical":
        coefficients, offset = np.empty(0), probabilities(prior)
    elif arm == "ridge":
        wx = weight[:, None] * z
        coefficients = np.linalg.solve(z.T @ wx + RIDGE * np.eye(z.shape[1]), wx.T @ (y - prior))
        offset = prior
    else:
        coefficients, offset = _ordinal(z, y, weight)
    return Baseline(arm, mean, scale, x.min(axis=0), x.max(axis=0), precision, coefficients, offset)


@dataclass(frozen=True, slots=True)
class Calibrated:
    baseline: Baseline
    temperature: float
    radius: float
    clusters: int

    def distribution(self, vector_: Matrix) -> Matrix:
        return tempered(self.baseline.distribution(vector_), self.temperature)

    def wire(self) -> dict[str, Json]:
        return {"baseline": self.baseline.wire(), "temperature": self.temperature, "radius": self.radius, "clusters": self.clusters}


TEMPERATURES = (0.65, 0.8, 1.0, 1.25, 1.6, 2.0, 3.0)


def tempered(p: Matrix, temperature: float) -> Matrix:
    return probabilities(p ** (1.0 / temperature))


def calibrate(baseline: Baseline, rows: Sequence[Cohort], mask: Mask, plan: Plan) -> Calibrated | None:
    """Temperature and conformal scoring use disjoint connected calibration components."""
    groups = clusters(rows)
    in_support = {i for i, row in enumerate(rows) if baseline.supports(vector(row.condition, mask))}
    shape_groups = [kept for indices in groups[::2] if (kept := [i for i in indices if i in in_support])]
    band_groups = [kept for indices in groups[1::2] if (kept := [i for i in indices if i in in_support])]
    band_count = len(band_groups)
    # The finite-sample quantile counts the new independent component as one unseen score.
    from_rank = int(np.ceil((band_count + 1) * (1 - plan.alpha)))
    if len(shape_groups) < 4 or band_count < 4 or from_rank > band_count:
        return None
    y = np.stack([histogram(row) for row in rows])
    raw = np.stack([baseline.distribution(vector(row.condition, mask)) for row in rows])
    losses = []
    for t in TEMPERATURES:
        loss = -(y * np.log(tempered(raw, t))).sum(axis=1)
        losses.append(float(np.mean([loss[list(g)].mean() for g in shape_groups])))
    temperature = TEMPERATURES[int(np.argmin(losses))]
    error = np.max(abs(cdf(tempered(raw, temperature)) - cdf(y)), axis=1)
    scores = sorted(float(error[list(g)].max()) for g in band_groups)
    return Calibrated(baseline, temperature, scores[from_rank - 1], band_count)


def fingerprint(models: dict[tuple[str, Key, Mask], Calibrated], plan: Plan) -> str:
    return digest_of(
        [plan.sha, [[arm, key, mask, model.wire()] for (arm, key, mask), model in sorted(models.items(), key=lambda item: digest_of(item[0]))]]
    )
