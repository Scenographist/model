"""Aggregate estimator evaluation and a fail-closed serving gate."""

from collections import Counter, defaultdict
from collections.abc import Iterable, Mapping, Sequence
from dataclasses import dataclass, field
from types import MappingProxyType

import numpy as np

from ...canonical import Json, canonical, digest_of, parse_json
from ...errors import Refusal
from .components import clusters, disjoint
from .contract import ARMS, PARTITIONS, Authority, Cohort, Condition, Packet, Plan, read_condition, read_packet, read_plan, require
from .metrics import Estimate, paired, required, summarize
from .models import MIN_FIT_CLUSTERS, Calibrated, Key, Mask, calibrate, cdf, context_for, fingerprint, fit, histogram, mask_for, vector

REPORT = "scenographist-model.affect-predictor-evaluation/v1"
PREDICTION = "scenographist-model.affect-cohort-estimate/v1"
type ModelKey = tuple[str, Key, Mask]
type Check = tuple[str, str]


def _release(authority: Authority, plan: Plan, checks: Iterable[Check]) -> None:
    for purpose, subject in checks:
        require(authority, purpose, plan, subject)


def _key(arm: str, point: Condition) -> ModelKey:
    return arm, context_for(point, arm), mask_for(point, arm)


def _group(arm: str, rows: Sequence[Cohort]) -> dict[ModelKey, list[Cohort]]:
    groups: dict[ModelKey, list[Cohort]] = defaultdict(list)
    for row in rows:
        groups[_key(arm, row.condition)].append(row)
    return groups


def _fit(plan: Plan, development: Packet, calibration: Packet) -> dict[ModelKey, Calibrated]:
    models = {}
    for arm in ARMS:
        available = _group(arm, calibration.cohorts)
        for key, rows in _group(arm, development.cohorts).items():
            if len(clusters(rows)) < MIN_FIT_CLUSTERS or key not in available:
                continue
            mask = key[2]
            if model := calibrate(fit(rows, arm, mask), available[key], mask, plan):
                models[key] = model
    return models


def _estimate(arm: str, point: Condition, models: Mapping[ModelKey, Calibrated], plan: Plan) -> tuple[Estimate | None, str | None]:
    candidates = _key(arm, point)
    if (model := models.get(candidates)) is None:
        reasons = {name for method, name, _ in models if method == arm}
        return None, "MISSING_OR_UNCALIBRATED_CHANNELS" if candidates[1] in reasons else "OUTSIDE_COMPARABLE_CONTEXT"
    values = vector(point, candidates[2])
    if not model.baseline.supports(values):
        return None, "OUTSIDE_FEATURE_SUPPORT"
    if model.radius > plan.max_band:
        return None, "UNCERTAINTY_TOO_WIDE"
    probabilities = model.distribution(values)
    return Estimate(probabilities, model.radius), None


def _enough(number: Json, boundary: float) -> bool:
    return type(number) in (float, int) and isinstance(number, int | float) and number >= boundary


def _qualifies(
    plan: Plan,
    rows: Sequence[Cohort],
    metrics: Mapping[str, Json],
    improvement: Mapping[str, Json],
    scored: Sequence[Estimate | None],
) -> tuple[str, ...]:
    reasons = []
    if not _enough(metrics["clusters"], plan.min_clusters) or not _enough(improvement["clusters"], plan.min_clusters):
        reasons.append("INSUFFICIENT_INDEPENDENT_CLUSTERS")
    if not _enough(metrics["coverage"], plan.min_coverage) or not _enough(improvement["pairs"], required(len(rows), plan.min_coverage)):
        reasons.append("INSUFFICIENT_COVERAGE")
    # Requiring coverage of entire independent components is conservative for repeated exposures.
    if not _enough(metrics["intervalCoverage"], 1 - plan.alpha) or not _enough(_component_interval(rows, scored), 1 - plan.alpha):
        reasons.append("INTERVAL_COVERAGE_FAILED")
    ece = metrics["cdfCalibrationError"]
    if not isinstance(ece, float) or ece > plan.max_ece:
        reasons.append("CALIBRATION_FAILED")
    band = improvement["interval"]
    if not isinstance(band, list) or not band or not _enough(band[0], plan.margin):
        reasons.append("NO_CONFIDENT_IMPROVEMENT")
    return tuple(reasons)


def _component_interval(rows: Sequence[Cohort], scores: Sequence[Estimate | None]) -> float:
    assessed = []
    for group in clusters(rows):
        measurements = [
            bool(np.max(np.abs(cdf(point.probability) - cdf(histogram(rows[i])))) <= point.radius) for i in group if (point := scores[i]) is not None
        ]
        if measurements:
            assessed.append(all(measurements))
    return sum(assessed) / len(assessed) if assessed else 0.0


def _report(plan: Plan, held: Packet, models: Mapping[ModelKey, Calibrated], model_sha: str) -> tuple[dict[str, Json], frozenset[ModelKey]]:
    rows = held.cohorts
    scored = {arm: tuple(_estimate(arm, row.condition, models, plan) for row in rows) for arm in ARMS}
    estimates = {arm: tuple(result for result, _ in entries) for arm, entries in scored.items()}
    withheld = {arm: dict(Counter(reason for _, reason in entries if reason)) for arm, entries in scored.items()}
    improvements = {against: paired(rows, estimates["relational"], estimates[against], seed=plan.seed, alpha=plan.alpha) for against in ARMS[:-1]}
    groups: dict[ModelKey, list[int]] = defaultdict(list)
    for i, row in enumerate(rows):
        groups[_key("relational", row.condition)].append(i)
    eligible = set()
    strata: list[Json] = []
    for key, indices in sorted(groups.items(), key=lambda entry: digest_of(entry[0])):
        selected = tuple(rows[i] for i in indices)
        by_model = {arm: tuple(estimates[arm][i] for i in indices) for arm in ARMS}
        summary = {arm: summarize(selected, predictions) for arm, predictions in by_model.items()}
        gain = paired(selected, by_model["relational"], by_model[plan.baseline], seed=plan.seed, alpha=plan.alpha)
        reasons = _qualifies(plan, selected, summary["relational"], gain, by_model["relational"])
        if not reasons and not plan.synthetic:
            eligible.add(key)
        # Human results for underpowered cells expose no counts, statistics or context identifiers.
        if plan.synthetic or len(clusters(selected)) >= plan.min_clusters:
            strata.append(
                {"stratumSha256": digest_of([plan.sha, key]), "modality": selected[0].condition.exposure.modality,
                 "scenario": selected[0].condition.exposure.scenario_id, "metrics": summary, "improvement": gain, "gateReasons": reasons}
            )  # fmt: skip
    evidence = "synthetic-regression" if plan.synthetic else "custodian-authorized-human-evaluation"
    ready = bool(eligible)
    sufficient = len(clusters(rows)) >= plan.min_clusters
    body: dict[str, Json] = {
        "schema": REPORT, "evidence": evidence, "primaryMetric": "ranked-probability-score", "baseline": plan.baseline,
        "preregistrationSha256": plan.sha, "holdoutSha256": held.sha, "modelSha256": model_sha,
        "state": "awaiting-release-approval" if ready else "blocked",
        "reason": "SYNTHETIC_EVIDENCE_ONLY" if plan.synthetic else (None if ready else "NO_QUALIFIED_CONTEXT"),
        "arms": {arm: summarize(rows, values) for arm, values in estimates.items()} if sufficient else None,
        "improvements": improvements if sufficient else None, "abstentions": withheld if sufficient else None,
        "contexts": strata, "aggregateOnly": True,
    }  # fmt: skip
    return body, frozenset(eligible)


@dataclass(frozen=True, slots=True)
class Evaluation:
    """Live-gated handle; private fitted state and participant identities never serialize."""

    _plan: Plan = field(repr=False)
    _models: Mapping[ModelKey, Calibrated] = field(repr=False)
    _authority: Authority = field(repr=False)
    _checks: tuple[Check, ...] = field(repr=False)
    _approved_contexts: frozenset[ModelKey] = field(repr=False)
    _body: str = field(repr=False)
    sha256: str

    def report(self) -> dict[str, Json]:
        _release(self._authority, self._plan, self._checks)
        output: dict[str, Json] = parse_json(self._body, 4 * 1024 * 1024)
        return output

    def predict(self, raw: bytes | str) -> dict[str, Json]:
        """Only release a fresh cohort estimate after independent human qualification and live authority."""
        output: dict[str, Json] = {"schema": PREDICTION, "status": "unknown", "aggregateOnly": True, "reason": "NO_APPROVED_HUMAN_HOLDOUT"}
        if self._plan.synthetic:
            return output
        if not self._approved_contexts:
            return {**output, "reason": "NO_QUALIFIED_CONTEXT"}
        try:
            _release(self._authority, self._plan, self._checks)
            require(self._authority, "independent-review", self._plan, self.sha256)
            require(self._authority, "release", self._plan, self.sha256)
            point = read_condition(parse_json(raw, 64 * 1024), self._plan)
            require(self._authority, "features", self._plan, point.sha)
            estimate, reason = _estimate("relational", point, self._models, self._plan)
            if estimate is None:
                return {**output, "reason": reason}
            if _key("relational", point) not in self._approved_contexts:
                return {**output, "reason": "CONTEXT_NOT_QUALIFIED"}
            distribution = estimate.probability
            cumulative = np.cumsum(distribution)[:-1]
            _release(self._authority, self._plan, self._checks)
            require(self._authority, "independent-review", self._plan, self.sha256)
            require(self._authority, "release", self._plan, self.sha256)
            require(self._authority, "features", self._plan, point.sha)
            return {
                "schema": PREDICTION, "status": "estimated", "reason": None, "aggregateOnly": True, "exposureSha256": point.exposure.digest(),
                "qualificationSha256": self.sha256, "levels": self._plan.levels, "probabilities": distribution.tolist(),
                "cdfIntervals": [[max(0.0, x - estimate.radius), min(1.0, x + estimate.radius)] for x in cumulative.tolist()],
                "nominalCoverage": 1 - self._plan.alpha,
            }  # fmt: skip
        except Refusal as fault:
            return {**output, "reason": fault.code}


def evaluate(
    preregistration: bytes | str,
    development: bytes | str,
    calibration: bytes | str,
    holdout: bytes | str,
    *,
    authorize: Authority,
) -> Evaluation:
    """Fit on development, calibrate on independent components then score the reserved holdout once."""
    plan = read_plan(preregistration)
    registration = ("preregister", plan.sha)
    _release(authorize, plan, (registration,))
    packets = tuple(read_packet(raw, plan, split) for split, raw in zip(PARTITIONS, (development, calibration, holdout), strict=True))
    disjoint(packets)
    train, calibrator, held = packets
    checks = [
        registration,
        ("synthetic-fit" if plan.synthetic else "approved-training", train.sha),
        ("calibrate", calibrator.sha),
        ("held-out", held.sha),
        ("independent-custody", digest_of([plan.sha, train.sha, calibrator.sha, held.sha, held.custody])),
    ]
    _release(authorize, plan, checks)
    features = tuple(("features", row.condition.sha) for packet in packets for row in packet.cohorts)
    ratings = tuple(("rating-provenance", row.rating_sha) for packet in packets for row in packet.cohorts)
    _release(authorize, plan, (*features, *ratings))
    models = _fit(plan, train, calibrator)
    stamp = fingerprint(models, plan)
    body, contexts = _report(plan, held, models, stamp)
    sha256 = digest_of(body)
    _release(authorize, plan, checks)
    _release(authorize, plan, (*features, *ratings))
    return Evaluation(
        plan, MappingProxyType(models), authorize, (*checks, *features, *ratings), contexts, canonical({**body, "sha256": sha256}), sha256
    )
