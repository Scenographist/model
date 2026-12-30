"""Public development scoring for closed, deterministic engineering fixtures."""

from __future__ import annotations

import hashlib
import json
from dataclasses import dataclass
from typing import Final, Literal

Value = int | str | bool
Kind = Literal["scale", "offset", "clamp", "field", "revision"]
Disposition = Literal["patch", "abstain", "ask", "reject", "refused", "timeout"]

_OPERATIONS: Final = frozenset({"scale", "offset", "clamp", "field", "revision"})


@dataclass(frozen=True)
class Program:
    operation: Kind
    parameter: Value

    def __post_init__(self) -> None:
        if self.operation not in _OPERATIONS:
            raise ValueError("unrecognized fixture operation")
        parameter_type = str if self.operation in {"field", "revision"} else int
        if type(self.parameter) is not parameter_type:
            raise ValueError("invalid fixture parameter type")

    def run(self, inputs: dict[str, Value]) -> Value:
        if self.operation == "field":
            return inputs.get(str(self.parameter), "")
        if self.operation == "revision":
            return inputs["revision"] == inputs[str(self.parameter)]
        value, parameter = int(inputs["value"]), int(self.parameter)
        if self.operation == "scale":
            return value * parameter
        if self.operation == "clamp":
            return min(value, parameter)
        return value + parameter


@dataclass(frozen=True)
class Vector:
    id: str
    inputs: dict[str, Value]
    expected: Value


@dataclass(frozen=True)
class Case:
    id: str
    symptom: str
    diagnosis: str
    path: str
    pre_fix: Program
    reproduce: Vector
    regression: tuple[Vector, ...]
    healthy: bool = False

    def __post_init__(self) -> None:
        names = {vector.id for vector in self.regression}
        if not names or len(names) != len(self.regression) or self.reproduce.id in names:
            raise ValueError("fixture requires independent, uniquely identified control vectors")

    @property
    def snapshot(self) -> str:
        data = [self.path, self.pre_fix.operation, self.pre_fix.parameter]
        encoded = json.dumps(data, ensure_ascii=False, separators=(",", ":")).encode()
        return hashlib.sha256(encoded).hexdigest()

    def brief(self) -> Brief:
        return Brief(self.id, self.symptom, self.path, self.pre_fix, self.snapshot)


@dataclass(frozen=True)
class Brief:
    case_id: str
    symptom: str
    path: str
    pre_fix: Program
    snapshot: str


@dataclass(frozen=True)
class Attempt:
    snapshot: str
    author: str
    reviewer: str
    disposition: Disposition
    diagnosis: str | None = None
    touched: tuple[str, ...] = ()
    candidate: Program | None = None
    reported_vectors: tuple[str, ...] = ()
    reviewed: bool | None = None
    wall_ms: int | None = None
    peak_bytes: int | None = None
    tokens: int | None = None
    rollback: str | None = None


@dataclass(frozen=True)
class Score:
    disposition: Disposition
    rejected: tuple[str, ...]
    diagnosis: bool | None
    reproduced: bool | None
    repaired: bool | None
    regression_free: bool | None
    review_agrees: bool | None
    healthy_control: bool
    wall_ms: int | None
    peak_bytes: int | None
    tokens: int | None
    eligible_for_held_out: Literal[False] = False


def _passes(program: Program, vector: Vector) -> bool:
    actual = program.run(vector.inputs)
    return type(actual) is type(vector.expected) and actual == vector.expected


def evaluate(case: Case, attempt: Attempt, *, fixture_blocked: bool = False, leaked: bool = False) -> Score:
    """Score only admitted fixture data. The harness owns the expected results and executes the controls."""
    rejected: list[str] = []
    diagnosis = reproduced = repaired = regression_free = review_agrees = None
    if fixture_blocked:
        rejected.append("fixture-blocked")
    if leaked:
        rejected.append("case-leaked")
    if attempt.snapshot != case.snapshot:
        rejected.append("snapshot-mismatch")
    if not attempt.author.strip() or not attempt.reviewer.strip() or attempt.author.strip().casefold() == attempt.reviewer.strip().casefold():
        rejected.append("non-independent-reviewer")
    if any(metric is not None and (type(metric) is not int or metric < 0) for metric in (attempt.wall_ms, attempt.peak_bytes, attempt.tokens)):
        rejected.append("invalid-resource-observation")
    if not rejected:
        diagnosis = attempt.diagnosis == case.diagnosis
        reproduced = not _passes(case.pre_fix, case.reproduce)
        if reproduced == case.healthy:
            rejected.append("fixture-baseline-mismatch")
        if attempt.disposition == "patch":
            expected = {vector.id for vector in (*case.regression, case.reproduce)}
            if attempt.candidate is None or attempt.reviewed is None or not attempt.rollback or not attempt.rollback.strip():
                rejected.append("missing-result")
            if expected != set(attempt.reported_vectors) or len(expected) != len(attempt.reported_vectors):
                rejected.append("missing-independent-results")
            if attempt.touched != (case.path,):
                rejected.append("outside-allowed-paths")
            if not rejected and attempt.candidate is not None:
                repaired = reproduced and _passes(attempt.candidate, case.reproduce)
                regression_free = all(_passes(attempt.candidate, vector) for vector in case.regression)
                review_agrees = attempt.reviewed == (repaired and regression_free)
        elif attempt.candidate is not None or attempt.touched:
            rejected.append("unexpected-edit")
    return Score(
        attempt.disposition,
        tuple(rejected),
        diagnosis,
        reproduced,
        repaired,
        regression_free,
        review_agrees,
        case.healthy and reproduced is False and attempt.disposition in {"abstain", "ask", "reject"} and not rejected,
        attempt.wall_ms,
        attempt.peak_bytes,
        attempt.tokens,
    )
