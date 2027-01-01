"""Independent route-choice fixtures over the existing gallery catalogue."""

from collections.abc import Callable, Sequence
from copy import deepcopy
from dataclasses import replace
from typing import Any

import pytest

from scenographist_ml.canonical import Json, digest_of
from scenographist_ml.design.layouts.programme import Block, RouteChoice
from scenographist_ml.design.layouts.search import study
from scenographist_ml.design.layouts.venue import bind
from scenographist_ml.errors import Refusal
from scenographist_ml.planner.solver import CONFIRM, Solver

from .fixtures import authored
from .test_study import still
from .test_venue import PORTALS, ROOMS, evaluate, receipt_scope, surveyed

CHOICE = RouteChoice("audience-passage", ("circulation", "alternate-clear"))


def test_accessible_alternate_can_pass_when_the_primary_path_is_blocked(worker: Solver) -> None:
    plain = authored("gallery")
    # The 600 mm obstacle straddles the primary centreline x=2 m.
    # Its farthest edge x=2.3 m cannot reach the alternate corridor at x=10 m.
    screen = Block("screen", "fixture-fill", (2000, 4500), 600, 600, 1800, True)
    programme = replace(plain, blocks=(*plain.blocks, screen))
    required = study(programme, worker, expected_revision=7, seed=14, cap=16, stop=still)
    assert required.status == "exhausted"
    assert required.coverage is not None and required.coverage.geometric == 0
    selected = study(replace(programme, route_choices=(CHOICE,)), worker, expected_revision=7, seed=14, cap=16, stop=still)
    assert selected.coverage is not None
    assert (selected.coverage.catalogue, selected.coverage.native_confirmed, selected.coverage.native_trials) == (8, 8, 8)
    assert selected.coverage.route_budget_misses == 0
    assert len(selected.options) == 3
    assert all(o.plan["confirmedRoutes"] == ("alternate-clear",) and o.native_confirmation for o in selected.options)
    assert all(any(b["id"] == "screen" and b["locked"] is True for b in o.blockout) for o in selected.options)
    assert all(all(op["id"] != "screen" for op in o.operations) for o in selected.options)

    primary, alternate = programme.openings
    uncertain = replace(alternate, width=1200, width_bounds=(1190, 1210))
    unknown = replace(programme, openings=(primary, uncertain), route_choices=(CHOICE,))
    unconfirmed = study(unknown, worker, expected_revision=7, seed=14, cap=16, stop=still)
    assert unconfirmed.status == "exhausted" and unconfirmed.coverage is not None
    assert unconfirmed.coverage.native_trials == 0
    assert unconfirmed.witness[0].rule == "route-choice-undecided"


def test_group_ceiling_and_jamb_claims_distinguish_undecided_from_proof(worker: Solver) -> None:
    p = replace(authored("gallery"), route_choices=(CHOICE,))
    primary, alternate = p.openings
    narrow = replace(primary, width=800)
    possible = replace(alternate, width=1200, width_bounds=(1190, 1210))
    unknown = study(replace(p, openings=(narrow, possible)), worker, expected_revision=7, seed=14, cap=1, stop=still)
    assert unknown.status == "unmeasured"
    assert unknown.witness[0].rule == "route-choice-undecided"
    impossible = study(replace(p, openings=(narrow, replace(alternate, width=1100))), worker, expected_revision=7, seed=14, cap=1, stop=still)
    assert impossible.status == "infeasible"
    assert impossible.witness[0].rule == "no-route-choice-fits"
    assert {w.measured_mm for w in impossible.witness[1:]} == {800, 1100}
    assert unknown.evaluated == impossible.evaluated == 0
    wrong = RouteChoice("incompatible", ("circulation", "circulation"))
    with pytest.raises(Refusal, match="BRIEF_REFUSED"):
        replace(p, route_choices=(wrong,)).validate()


def test_native_doubt_can_try_another_route_within_the_same_budget(worker: Solver) -> None:
    class WithholdFirst:
        name, sha256 = worker.name, worker.sha256

        def __init__(self) -> None:
            self.confirmations = 0

        def ask(self, operation: int, texts: Sequence[bytes], check: Callable[[], None]) -> bytes:
            if operation == CONFIRM:
                self.confirmations += 1
                if self.confirmations == 1:
                    # An unavailable first confirmation is an independent failure
                    # control. Any successful confirmation comes from the worker.
                    raise Refusal("SOLVER_REFUSED", "synthetic unavailable confirmation")
            return worker.ask(operation, texts, check)

    p = replace(authored("gallery"), route_choices=(CHOICE,))
    small = study(p, WithholdFirst(), expected_revision=7, seed=14, cap=1, stop=still)
    assert small.status == "exhausted" and small.coverage is not None
    assert small.coverage.native_trials == small.coverage.route_budget_misses == 1
    assert small.witness[0].rule == "native-route-budget"
    larger = study(p, WithholdFirst(), expected_revision=7, seed=14, cap=2, stop=still)
    assert larger.status == "alternatives"
    assert larger.coverage is not None and larger.coverage.native_trials == 2
    assert larger.options[0].plan["confirmedRoutes"] == ("alternate-clear",)


def revise(proposal: dict[str, Json], feature: str, bounds: tuple[float, float]) -> dict[str, Json]:
    body: dict[str, Any] = deepcopy(proposal)
    body.pop("sha256")
    body["rooms"][0][feature]["bounds_m"] = bounds
    return {**body, "sha256": digest_of(body)}


def test_section_uncertainty_survives_binding_and_never_uses_nominal_headroom(worker: Solver) -> None:
    proposal = revise(surveyed(), "height", (2.0, 4.3))
    binding, report = evaluate(proposal, worker)
    assert binding.programme.ceiling == 4200
    # The other room has a qualified upper bound of 4.2 m.
    assert binding.programme.ceiling_range == (2000, 4200)
    assert report.status == "unmeasured" and report.evaluated == 0
    assert any(w.rule == "ceiling-undecided" and w.measured_mm == 2000 for w in report.witness)
    datum = revise(surveyed(), "floor", (-0.001, 0.001))
    with pytest.raises(Refusal, match="VENUE_GEOMETRY"):
        bind(authored("gallery"), datum, receipt_scope(datum), room_ids=ROOMS, portal_ids=PORTALS, max_wall_error_m=0.01)
