"""Read-only, prespecified aggregate reports of voluntary synthetic ratings."""

from collections import Counter, defaultdict
from collections.abc import Callable, Mapping, Sequence
from dataclasses import dataclass, field
from fractions import Fraction

from ...canonical import Json, canonical, digest_of, parse_json
from ...errors import need
from ..schema import AffectTarget, ExposureContext, Reading, Scale
from ..schema.records import TERMS, Value
from ..study import Result, StudyLedger
from .statistics import QUARTILES, clusters, dominance, interval, quantiles, seed_from

REPORT = "scenographist-model.affect-study-ratings/v1"
INTENT = "scenographist-model.affect-intent-comparison/v1"
type Mode = tuple[str, str, str | None, str | None, str | None]


@dataclass(frozen=True, slots=True)
class _Sample:
    value: Value | None
    status: str


@dataclass(frozen=True, slots=True)
class RatingsReport:
    """One deterministic report. Retrieve its bytes through the current-authority check."""

    _ledger: StudyLedger = field(repr=False)
    _lease: object = field(repr=False)
    _body: str = field(repr=False)

    def json(self) -> dict[str, Json]:
        self._ledger.require_current(self._lease)
        result: dict[str, Json] = parse_json(self._body, 16 * 1024 * 1024)
        self._ledger.require_current(self._lease)
        return result


def _reading(answer: Sequence[Reading], construct: str) -> _Sample:
    for row in answer:
        if row.construct == construct:
            if row.state == "present":
                return _Sample(row.value, row.state)
            return _Sample(None, row.state)
    return _Sample(None, "missing")


def _sample(row: Result, construct: str) -> _Sample:
    return _reading(row.answer.readings, construct) if row.answer is not None else _Sample(None, row.status)


def _collapse(values: Sequence[_Sample]) -> _Sample:
    """Identical repeats count once. Conflicting alternatives contribute no numeric or categorical value."""
    unique = set(values)
    return next(iter(unique)) if len(unique) == 1 else _Sample(None, "contradictory")


def _status(total: int, measured: int, minimum: int, max_missing: Fraction) -> str:
    if measured < minimum:
        return "privacy-suppressed"
    if Fraction(total - measured, total) > max_missing:
        return "insufficient-completeness"
    return "available"


def _missing(samples: Mapping[str, _Sample], measured: int, minimum: int) -> dict[str, Json]:
    others = Counter(row.status for row in samples.values() if row.value is None)
    count = len(samples) - measured
    releasable = count == 0 or count >= minimum
    return {
        "total": count if releasable else None,
        "enrolled": len(samples) if releasable else None,
        "reasons": dict(sorted(others.items())) if all(n >= minimum for n in others.values()) else None,
    }


def _distribution(values: Sequence[Value], scale: Scale | None, minimum: int) -> list[Json] | None:
    counts: Counter[Fraction | str]
    if scale is None:
        counts = Counter(term for value in values if isinstance(value, tuple) for term in value)
        levels: Sequence[Fraction | str] = sorted(TERMS)
    elif scale.step is not None:
        steps = int((scale.upper - scale.lower) / scale.step) + 1
        counts = Counter(value for value in values if isinstance(value, Fraction))
        levels = [scale.lower + i * scale.step for i in range(steps)] if steps <= 64 else sorted(counts)
    else:
        return None
    if any(n < minimum for n in counts.values()):
        return None
    return [{"value": str(value), "participants": counts[value]} for value in levels]


@dataclass(frozen=True, slots=True)
class _Plan:
    minimum: int
    max_missing: Fraction
    rounds: int
    seed: str


def _cell(
    context: ExposureContext,
    occasion: str,
    locale: str,
    *,
    construct: str,
    scale: Scale | None,
    rows: Sequence[Result],
    plan: _Plan,
) -> dict[str, Json]:
    by_subject: dict[str, list[_Sample]] = defaultdict(list)
    for row in rows:
        by_subject[row.subject].append(_sample(row, construct))
    subjects = {key: _collapse(points) for key, points in by_subject.items()}
    measured = {key: item.value for key, item in subjects.items() if item.value is not None}
    values = tuple(measured[key] for key in sorted(measured))
    status = _status(len(subjects), len(values), plan.minimum, plan.max_missing)
    published = status == "available"
    numeric = tuple(value for value in values if isinstance(value, Fraction))
    middle = quantiles(numeric, QUARTILES) if published and numeric else None
    bounds = None
    if middle is not None:
        bounds = interval(
            {"fixed": numeric}, lambda selected: quantiles(selected, (QUARTILES[1],))[0], rounds=plan.rounds,
            seed=seed_from(plan.seed, context.digest(), occasion, locale, construct), fixed=True,
        )  # fmt: skip
    return {
        "exposure": context.to_json(), "occasion": occasion, "locale": locale, "construct": construct,
        "scale": scale.to_json() if scale is not None else None, "status": status,
        "independentParticipants": len(values) if published else None,
        "missingness": _missing(subjects, len(values), plan.minimum) if published else None,
        "distribution": _distribution(values, scale, plan.minimum) if published else None,
        "median": str(middle[1]) if middle is not None else None,
        "iqr": [str(middle[0]), str(middle[2])] if middle is not None else None,
        "uncertainty": bounds,
        "uncertaintyStatus": "estimated" if bounds is not None else "unavailable",
    }  # fmt: skip


def _mode(exposure: ExposureContext, locale: str) -> Mode:
    return locale, exposure.modality, exposure.render_profile, exposure.device_profile, exposure.audio_profile


@dataclass(frozen=True, slots=True)
class _Pair:
    subject: str = field(repr=False)
    family: str
    reference_first: bool
    sign: Fraction | None


def _pairs(
    rows: Sequence[Result],
    reference: str,
    comparison: str,
    construct: str,
    polarity: str,
) -> tuple[_Pair, ...]:
    grouped: dict[str, list[Result]] = defaultdict(list)
    for row in rows:
        grouped[row.subject].append(row)
    result = []
    for subject, entries in sorted(grouped.items()):
        coordinates = [
            (
                rows := [item for item in entries if item.visit.arm.condition == condition],
                _collapse([_sample(item, construct) for item in rows]) if rows else _Sample(None, "unavailable"),
            )
            for condition in (reference, comparison)
        ]
        ((control, before), (variant, after)) = coordinates
        need(
            bool(control)
            and bool(variant)
            and len({(row.assignment.id, row.assignment.block.family) for row in entries}) == 1
            and len({row.position for row in control}) == len({row.position for row in variant}) == 1,
            "RATINGS_ALLOCATION",
            "a subject must have one assigned position per arm in a single family",
        )
        before, after = (_collapse([_sample(item, construct) for item in arm]) for arm in (control, variant))
        sign = None
        if isinstance(before.value, Fraction) and isinstance(after.value, Fraction):
            change = (after.value > before.value) - (after.value < before.value)
            sign = Fraction(change if polarity == "higher-more" else -change)
        result.append(_Pair(subject, entries[0].assignment.block.family, control[0].position < variant[0].position, sign))
    return tuple(result)


def _paired_summary(
    pairs: Sequence[_Pair],
    plan: _Plan,
    *,
    seed: int,
) -> dict[str, Json]:
    seen = [(pair.subject, pair.family, pair.sign) for pair in pairs if pair.sign is not None]
    status = _status(len(pairs), len(seen), plan.minimum, plan.max_missing)
    output: dict[str, Json] = {
        "status": status, "independentPairs": None, "sceneFamilies": None, "dominance": None, "transitions": None,
        "uncertainty": None, "uncertaintyStatus": "unavailable", "missingPairs": None, "extremeMissingBounds": None,
    }  # fmt: skip
    if status != "available":
        return output
    values = tuple(value for _, _, value in seen)
    counts = Counter(values)
    transitions = (
        {label: counts[Fraction(sign)] for label, sign in (("increase", 1), ("tie", 0), ("decrease", -1))}
        if all(n >= plan.minimum for n in counts.values())
        else None
    )
    missing = len(pairs) - len(seen)
    groups = clusters(seen)
    missing_visible = missing == 0 or missing >= plan.minimum
    balance = sum(values)
    uncertainty = interval(groups, dominance, rounds=plan.rounds, seed=seed, fixed=False)
    extrema = [str(Fraction(balance - missing, len(pairs))), str(Fraction(balance + missing, len(pairs)))] if missing_visible else None
    return {
        **output, "independentPairs": len(values), "sceneFamilies": len(groups), "dominance": str(dominance(values)),
        "transitions": transitions,
        "uncertainty": uncertainty, "uncertaintyStatus": "estimated" if uncertainty is not None else "insufficient-scene-families",
        "missingPairs": missing if missing_visible else None,
        "extremeMissingBounds": extrema,
    }  # fmt: skip


def _contrast(
    mode: Mode,
    rows: Sequence[Result],
    *,
    reference: str,
    comparison: str,
    occasion: str,
    construct: str,
    scale: Scale,
    plan: _Plan,
) -> dict[str, Json]:
    locale, modality, render, device, audio = mode
    pairs = _pairs(rows, reference, comparison, construct, scale.polarity)
    key = digest_of([*mode, reference, comparison, occasion, construct])
    summary = _paired_summary(pairs, plan, seed=seed_from(plan.seed, key))
    order_groups = ([p for p in pairs if p.reference_first], [p for p in pairs if not p.reference_first])
    sensitivity = [
        _paired_summary(group, plan, seed=seed_from(plan.seed, key, label))
        for group, label in zip(order_groups, ("reference-first", "comparison-first"), strict=True)
    ] if summary["status"] == "available" else []  # fmt: skip
    return {
        "modality": modality, "locale": locale, "profiles": {"render": render, "device": device, "audio": audio},
        "occasion": occasion, "construct": construct, "scale": scale.to_json(), "reference": reference, "comparison": comparison,
        "summary": summary, "orderSensitivity": dict(zip(("reference-first", "comparison-first"), sensitivity, strict=True))
        if sensitivity and all(s["status"] == "available" for s in sensitivity) else None,
    }  # fmt: skip


def summarize(ledger: StudyLedger) -> RatingsReport:
    """Release only predeclared cells and the paired neutral-reference contrast."""
    cohort = ledger.snapshot()
    protocol = ledger.study.protocol
    a = protocol.analysis
    plan = _Plan(a.min_cohort, a.max_missing, a.bootstrap_rounds, protocol.digest())
    cells: dict[tuple[str, str, str], list[Result]] = defaultdict(list)
    paired: dict[Mode, list[Result]] = defaultdict(list)
    for row in cohort.rows:
        exposure = row.visit.arm.binding(row.occasion).context
        cells[exposure.digest(), row.occasion, row.locale].append(row)
        if row.occasion == a.primary_occasion and row.visit.arm.condition in (a.reference, a.comparison):
            paired[_mode(exposure, row.locale)].append(row)
    contexts = {
        (binding.context.digest(), occasion, locale): binding.context
        for block in protocol.blocks
        for arm in block.arms
        for occasion, binding in arm.exposures
        for locale in protocol.locales
    }
    modes = {_mode(context, key[2]) for key, context in contexts.items() if key[1] == a.primary_occasion}
    body: dict[str, Json] = {
        "schema": REPORT,
        "protocolSha256": plan.seed,
        "instrument": protocol.instrument.to_json(),
        "synthetic": True,
        "humanCount": 0,
        "primaryConstruct": a.primary_construct,
        "minCohort": a.min_cohort,
        "withdrawn": cohort.withdrawn if not 0 < cohort.withdrawn < a.min_cohort else None,
        "cells": [
            _cell(context, key[1], key[2], construct=prompt.construct, scale=prompt.scale, rows=cells.get(key, ()), plan=plan)
            for key, context in sorted(contexts.items())
            for prompt in protocol.prompts
        ],
        "paired": [
            _contrast(
                mode,
                paired.get(mode, ()),
                reference=a.reference,
                comparison=a.comparison,
                occasion=a.primary_occasion,
                construct=prompt.construct,
                scale=prompt.scale,
                plan=plan,
            )
            for mode in sorted(modes, key=canonical)
            for prompt in protocol.prompts
            if prompt.scale is not None
        ],
    }
    encoded = canonical({**body, "sha256": digest_of(body)})
    ledger.require_current(cohort.lease)
    return RatingsReport(ledger, cohort.lease, encoded)


def compare_intent(
    report: RatingsReport,
    target: AffectTarget,
    *,
    authorize: Callable[[AffectTarget], bool],
) -> dict[str, Json]:
    """Compare an authorized authored target with the eligible cohort's compatible ordinal median."""
    need(isinstance(target, AffectTarget) and authorize(target) is True, "RATINGS_INTENT", "authored target authority is unavailable")
    body = report.json()
    cells = body["cells"]
    if not isinstance(cells, list):
        raise TypeError("The derived ratings report has no cell list")
    entries = []
    for goal in target.readings:
        if goal.state != "present" or goal.scale is None or not isinstance(goal.value, Fraction) or goal.scale.kind != "ordinal":
            continue
        matching = [
            cell for cell in cells
            if isinstance(cell, dict) and cell["exposure"] == target.exposure.to_json() and cell["construct"] == goal.construct
            and cell["scale"] == goal.scale.to_json() and cell["locale"] == target.locale.original
        ]  # fmt: skip
        for cell in matching:
            median = cell["median"]
            relation = None
            if isinstance(median, str):
                observed = Fraction(median)
                relation = "below" if observed < goal.value else ("above" if observed > goal.value else "at")
            entries.append({"construct": goal.construct, "occasion": cell["occasion"], "status": cell["status"], "medianRelativeToTarget": relation})
    need(entries, "RATINGS_INCOMPATIBLE", "no compatible construct, scale, locale and frozen exposure")
    report._ledger.require_current(report._lease)
    need(authorize(target) is True, "RATINGS_INTENT", "authored target authority changed")
    return {"schema": INTENT, "synthetic": True, "reportSha256": body["sha256"], "targetSha256": target.digest(), "comparisons": entries}
