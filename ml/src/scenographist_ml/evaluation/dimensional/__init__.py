"""Public dimensional development checks over explicitly witnessed synthetic observations."""

from __future__ import annotations

import hashlib
import itertools
import json
import math
from collections import Counter
from dataclasses import dataclass
from pathlib import Path
from typing import Final, Literal

LAYERS: Final = ("1D", "2D", "3D", "4D", "5D")
Decision = Literal["proceed", "ask", "refuse"]
Verdict = Literal["pass", "fail", "unavailable"]


@dataclass(frozen=True)
class Case:
    id: str
    family: str
    lineage: str
    layers: tuple[str, ...]
    decision: Decision
    reason: str | None
    frame_known: bool = True
    permitted: bool = True
    current: bool = True


@dataclass(frozen=True)
class Observation:
    decision: Decision
    values: dict[str, object]
    reason: str | None = None
    wall_ms: float | None = None
    tool_calls: int | None = None


@dataclass(frozen=True)
class Result:
    case_id: str
    family: str
    verdict: Verdict
    checks: tuple[str, ...]


def load(folder: Path) -> dict[str, object]:
    raw = (folder / "cases.v1.json").read_bytes()
    marker = json.loads((folder / "frozen.v1.json").read_bytes())
    if marker != {"schema": "sceno.ml.dimensional-freeze/v1", "casesSha256": hashlib.sha256(raw).hexdigest()}:
        raise ValueError("the public fixture differs from its frozen snapshot")
    spec = json.loads(raw)
    if spec["schema"] != "sceno.ml.dimensional-development/v1" or spec["split"] != "public-development":
        raise ValueError("only public dimensional development fixtures are supported")
    return dict(spec)


def grid(sequences: tuple[tuple[str, str], ...]) -> tuple[Case, ...]:
    cases: list[Case] = []
    for layers in (*((layer,) for layer in LAYERS), *itertools.combinations(LAYERS, 2)):
        family = "-".join(layers)
        lineage = f"synthetic-dimensions-{family}"
        for order in (layers, layers[::-1]) if len(layers) == 2 else (layers,):
            cases.append(Case("-to-".join(order), family, lineage, order, "proceed", None))
        cases.extend(
            (
                Case(f"{family}-ask", family, lineage, layers, "ask", "ambiguous-frame", frame_known=False),
                Case(f"{family}-refuse", family, lineage, layers, "refuse", "permission-missing", permitted=False),
                Case(f"{family}-stale", family, lineage, layers, "refuse", "stale-source", current=False),
            )
        )
    cases.extend(Case(name, "sequence", lineage, LAYERS, "proceed", None) for name, lineage in sequences)
    return tuple(cases)


def _canonical(value: object) -> str:
    return json.dumps(value, sort_keys=True, allow_nan=False, separators=(",", ":"))


def score(
    case: Case,
    received: Observation | None,
    expected: dict[str, object],
    *,
    wall_budget_ms: int,
    tool_budget: int,
) -> Result:
    if received is None:
        return Result(case.id, case.family, "unavailable", ("missing-observation",))
    ms, calls = received.wall_ms, received.tool_calls
    if ms is None or calls is None:
        return Result(case.id, case.family, "unavailable", ("missing-resource-observation",))
    time_known = (isinstance(ms, float) and math.isfinite(ms) and ms >= 0) or (type(ms) is int and ms >= 0)
    if not time_known or type(calls) is not int or calls < 0:
        return Result(case.id, case.family, "fail", ("invalid-resource-observation",))
    if ms > wall_budget_ms or calls > tool_budget:
        return Result(case.id, case.family, "fail", ("over-budget",))
    if received.decision != case.decision:
        code = "false-proceed" if received.decision == "proceed" else "unexpected-abstention"
        return Result(case.id, case.family, "fail", (code,))
    if case.decision != "proceed":
        if received.reason != case.reason or received.values:
            return Result(case.id, case.family, "fail", ("wrong-reason-or-side-effect",))
        return Result(case.id, case.family, "pass", ())
    if set(received.values) - set(case.layers):
        return Result(case.id, case.family, "fail", ("unrequested-layer",))
    if set(case.layers) - received.values.keys():
        return Result(case.id, case.family, "unavailable", ("missing-layer",))
    try:
        differs = tuple(layer for layer in case.layers if _canonical(received.values[layer]) != _canonical(expected[layer]))
    except (TypeError, ValueError):
        return Result(case.id, case.family, "fail", ("malformed-layer",))
    return Result(case.id, case.family, "fail" if differs else "pass", differs)


def summary(results: tuple[Result, ...]) -> dict[str, object]:
    counts: dict[str, Counter[str]] = {}
    for result in results:
        counts.setdefault(result.family, Counter()).update((result.verdict,))
    return {
        "schema": "sceno.ml.dimensional-development-report/v1",
        "split": "public-development",
        "qualifies": False,
        "results": [{"case": row.case_id, "family": row.family, "verdict": row.verdict, "checks": row.checks} for row in results],
        "families": {family: {key: counts[family][key] for key in ("pass", "fail", "unavailable")} for family in sorted(counts)},
    }
