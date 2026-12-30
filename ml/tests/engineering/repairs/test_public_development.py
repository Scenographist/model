from __future__ import annotations

import json
from dataclasses import fields, replace
from pathlib import Path
from typing import Final

import pytest

from scenographist_ml.engineering.repairs import Attempt, Case, Program, Vector, evaluate

_FIXTURE: Final = Path(__file__).resolve().parents[4] / "contracts/evaluation/engineering-repairs/cases.json"


def cases() -> tuple[tuple[Case, Program], ...]:
    result = []
    for row in json.loads(_FIXTURE.read_text()):
        case = Case(
            row["id"],
            row["symptom"],
            row["diagnosis"],
            row["path"],
            Program(row["operation"], row["preFix"]),
            Vector(**row["reproduce"]),
            tuple(Vector(**control) for control in row["controls"]),
            row["healthy"],
        )
        assert row["snapshot"] == case.snapshot
        result.append((case, Program(row["operation"], row["referenceRepair"])))
    return tuple(result)


_CASES: Final = cases()


def patch(case: Case, proposed: Program) -> Attempt:
    return Attempt(
        case.snapshot,
        "fixture author",
        "fixture reviewer",
        "patch",
        diagnosis=case.diagnosis,
        touched=(case.path,),
        candidate=proposed,
        reported_vectors=("reported-symptom", "independent-control"),
        reviewed=True,
        rollback="restore pre-fix fixture",
    )


@pytest.mark.parametrize(("case", "reference"), _CASES, ids=[case.id for case, _ in _CASES])
def test_seeded_case_and_behavioral_mutants(case: Case, reference: Program) -> None:
    attempt = patch(case, reference)
    if case.healthy:
        controls = evaluate(case, replace(attempt, disposition="reject", candidate=None, touched=()))
        assert controls.reproduced is False
        assert controls.healthy_control
        assert not controls.eligible_for_held_out
        return
    control = evaluate(case, attempt)
    assert not control.rejected
    assert control.diagnosis and control.reproduced and control.repaired and control.regression_free and control.review_agrees
    assert not control.eligible_for_held_out
    for changes, cause in (
        ({"reported_vectors": ("reported-symptom",)}, "missing-independent-results"),
        ({"reported_vectors": ()}, "missing-independent-results"),
        ({"touched": (case.path, "unrelated.fixture")}, "outside-allowed-paths"),
    ):
        score = evaluate(case, replace(attempt, **changes))
        assert score.rejected == (cause,)
        assert score.repaired is None
    no_op = evaluate(case, replace(attempt, candidate=case.pre_fix))
    assert no_op.reproduced and no_op.repaired is False and no_op.review_agrees is False


def test_reproduction_and_regression_are_independent() -> None:
    case, _ = _CASES[0]
    symptom_only = Program("offset", 1998)
    attempt = patch(case, symptom_only)
    result = evaluate(case, attempt)
    assert result.repaired and result.regression_free is False and result.review_agrees is False
    assert evaluate(case, replace(attempt, reviewed=False)).review_agrees


def test_refusals_unknown_observations_and_unrelated_knowledge() -> None:
    case, reference = _CASES[0]
    attempt = patch(case, reference)
    assert evaluate(case, attempt, leaked=True).rejected == ("case-leaked",)
    assert evaluate(case, attempt, fixture_blocked=True).rejected == ("fixture-blocked",)
    assert evaluate(case, replace(attempt, reviewer=attempt.author.upper())).rejected == ("non-independent-reviewer",)
    assert evaluate(case, replace(attempt, snapshot="stale")).rejected == ("snapshot-mismatch",)
    assert evaluate(case, replace(attempt, candidate=None)).rejected == ("missing-result",)
    for disposition in ("timeout", "refused", "abstain", "ask", "reject"):
        result = evaluate(case, Attempt(case.snapshot, "author", "reviewer", disposition))  # type: ignore[arg-type]
        assert result.reproduced
        assert result.repaired is None
        assert result.disposition == disposition
        assert (result.wall_ms, result.peak_bytes, result.tokens) == (None, None, None)
    assert {field.name for field in fields(case.brief())} == {"case_id", "symptom", "path", "pre_fix", "snapshot"}
    assert len(_CASES) == len({item.id for item, _ in _CASES}) == 14
