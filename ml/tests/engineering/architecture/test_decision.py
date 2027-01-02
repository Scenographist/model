from __future__ import annotations

from collections.abc import Callable
from dataclasses import replace
from typing import Final

import pytest

from scenographist_ml.engineering.architecture import INVARIANTS, Consumer, Decision, EffortEstimate, Measurement, Option, Requirement, Step, compare
from scenographist_ml.engineering.impact import Analyzer, Change, Edge, Index, Kind, Locator, Node, Packet, Revisions, Scope, Source

REV: Final = Revisions("13c412411b4db3b34c678cb6600a85e8e80a36af", "0c3769060f444938eb1e9a7a3e7d8a85b444665f")
CASES: Final = {
    "visual inputs": (
        "keep image evidence scoped",
        "visual input adapter",
        (
            "keep exact source citations attached to each image",
            "isolate deterministic crop metadata behind the existing adapter",
            "pair the image descriptor reader with a versioned visual-input sidecar",
        ),
    ),
    "native geometry reuse": (
        "preserve geometry results",
        "geometry corpus reader",
        (
            "keep deterministic per-request geometry computation",
            "isolate a deterministic batch path through the existing kernel",
            "pair readers while migrating to a versioned geometry results record",
        ),
    ),
    "product API compatibility": (
        "preserve immutable revision identity across the TypeScript response and Python reader",
        "older product client",
        (
            "keep the supported response and Rust decoder",
            "add optional trace information through the existing response envelope",
            "pair the response schema and all consumers before switching",
        ),
    ),
    "database migration": (
        "preserve tenant-key identity across the old and new SQL readers",
        "existing database reader",
        (
            "keep the tenant-key index and existing column",
            "isolate reading the new field behind a feature switch",
            "pair readers while keeping the old column available for rollback",
        ),
    ),
    "native worker lifecycle": (
        "preserve cancellation semantics across Python and Rust messages",
        "existing native message reader",
        (
            "keep the synchronous failure response",
            "add a deterministic request receipt without changing cancellation",
            "pair the Python and Rust readers before a new message version",
        ),
    ),
    "infrastructure binding": (
        "preserve job identity across queue bindings and recover partial rollout",
        "existing job controller",
        (
            "keep the existing queue mapping",
            "stage an isolated binding for the controlled preview",
            "pair the Worker and job-controller bindings before switching",
        ),
    ),
    "cue edits": (
        "preserve cue revision and order",
        "cue event reader",
        (
            "keep exact-tick edit proposals with the current cue reader",
            "isolate a deterministic preview through the edit contract",
            "pair readers while staging a versioned cue event representation",
        ),
    ),
}


class FixtureAccess:
    def generation(self, scope: Scope) -> str | None:
        return "public-1" if scope == Scope("fixture-reader", "public") else None

    def allows(self, scope: Scope, locator: Locator) -> bool:
        return self.generation(scope) is not None and locator.path == "fixture/constraints.txt"


def evidence(case: str) -> tuple[Packet, tuple[Requirement, ...], tuple[Option, ...]]:
    target, consumer, approaches = CASES[case]
    requirements = tuple(Requirement(name, f"requirement-{idx}") for idx, name in enumerate(sorted(INVARIANTS | {target})))
    statements: dict[str, tuple[Kind, str]] = {
        **{claim.witness: ("requirement", claim.name) for claim in requirements},
        "contract": ("contract", f"test fixture isolates the {case} contract"),
        "consumer": ("consumer", f"older {consumer} consumes the unchanged form"),
        "cost": ("test", "synthetic cost observation: 0 USD/fixture"),
        "parity": ("test", f"independent old/new reader parity checks for {case}"),
        "failure": ("test", f"rollback check for a partially applied {case}"),
        "effort": ("requirement", f"only the current {consumer} and its fixture are in scope"),
        "stop": ("test", f"stop and roll back on a failed {consumer} parity test"),
    }

    def source(row: int, quote: str) -> Source:
        return Source(Locator("model", REV.model, "fixture/constraints.txt", "a" * 40, row, row), quote)

    root = Node("subject", source(1, case))
    nodes = tuple(Node(key, source(row, claim)) for row, (key, (_, claim)) in enumerate(statements.items(), 2))
    edges = tuple(Edge(node.id, root.id, node.id, statements[node.id][0], "bound", node.source) for node in nodes)
    contents = {node.source.locator: node.source.quote for node in (root, *nodes)}
    packet = Analyzer(FixtureAccess(), contents.get).analyze(
        Index(REV, (root, *nodes), edges), Scope("fixture-reader", "public"), Change((root.id,), tuple(statements), 20)
    )
    old_reader = Consumer("consumer", compatible=True)
    split = Step("isolate", (), "contract", "feature-off parity", "remove disabled feature", "existing reader still enabled", test_witness="parity")
    pair = Step("pair", ("isolate",), "consumer", "mixed-reader parity", "restore old reader", "old format retained", test_witness="parity")
    switch = Step(
        "switch",
        ("pair",),
        "contract",
        "partial-state recovery",
        "disable new reader",
        "previous reader still live",
        cutover=True,
        test_witness="failure",
    )
    stop = Requirement("reader parity failure", "stop")
    options = (
        Option("A", approaches[0], True, True, requirements, ("contract",), (old_reader,), (), ()),
        Option("B", approaches[1], False, True, requirements, ("contract",), (old_reader,), (split,), (stop,)),
        Option(
            "C",
            approaches[2],
            False,
            False,
            requirements,
            ("contract",),
            (Consumer("consumer", compatible=False, paired_step="pair"),),
            (switch, pair, split),
            (stop,),
        ),
    )
    return packet, requirements, options


@pytest.mark.parametrize("case", CASES)
def test_replay_and_recover_one_consumer_failure(case: str) -> None:
    packet, requirements, options = evidence(case)
    first = compare(packet=packet, requirements=requirements, options=options, author="author", reviewer="fixture-reviewer")
    second = compare(packet=packet, requirements=requirements, options=options, author="author", reviewer="fixture-reviewer")
    assert packet.state == "ready"
    assert first == second
    assert first.preferred == "A"
    assert all(not plan.blockers for plan in first.plans)
    assert all(not plan.option.measurements for plan in first.plans)
    migration = first.plans[-1]
    assert [step.name for step in migration.ordered] == ["isolate", "pair", "switch"]
    assert [(step.undo, step.undo_precondition) for step in migration.rollback(("isolate", "pair"))] == [
        ("restore old reader", "old format retained"),
        ("remove disabled feature", "existing reader still enabled"),
    ]
    with pytest.raises(ValueError, match="recorded prefix"):
        migration.rollback(("switch",))
    with pytest.raises(ValueError, match="recorded prefix"):
        migration.rollback(("isolate", "pair", "switch", "unknown"))


@pytest.mark.parametrize("missing", sorted(INVARIANTS))
def test_cheaper_alternative_cannot_omit_invariant(missing: str) -> None:
    packet, required, (incumbent, cheap, paired) = evidence("cue edits")
    cheap = replace(
        cheap,
        requirements=tuple(item for item in required if item.name != missing),
        measurements=(Measurement("cost", 0, "USD/fixture", "cost"),),
    )
    result = compare(packet=packet, requirements=required, options=(incumbent, cheap, paired), author="author", reviewer="reviewer")
    assert result.preferred == "A"
    assert result.plans[1].blockers == ("unmet-requirements",)


def test_refuses_unpaired_cycle_invented_api_and_self_review() -> None:
    packet, requirements, (incumbent, paired, third) = evidence("native geometry reuse")
    paired = replace(
        paired,
        contracts=("invented-api",),
        consumers=(Consumer("consumer", compatible=False),),
        steps=(replace(paired.steps[0], after=("isolate",)),),
    )
    result = compare(packet=packet, requirements=requirements, options=(incumbent, paired, third), author="Author", reviewer=" author ")
    assert not result.reviewable
    assert result.preferred is None
    assert result.plans[1].blockers == ("invalid-migration-order", "unpaired-consumer", "unwitnessed-interface")


def test_conflicting_requirements_incomplete_impact_and_unmeasured_cost() -> None:
    packet, requirements, options = evidence("visual inputs")
    with_extra = (*requirements, replace(requirements[0], witness="stop"))
    options = (replace(options[0], measurements=(Measurement("cost", 0, "USD", "unavailable"),)), *options[1:])
    decision = compare(packet=replace(packet, state="incomplete"), requirements=with_extra, options=options, author="author", reviewer="reviewer")
    assert decision.preferred is None
    assert decision.plans[0].blockers == ("conflicting-requirements", "incomplete-impact", "invalid-measurement", "unmet-requirements")


@pytest.mark.parametrize("case", CASES)
def test_record_disagreement_with_a_cost_only_single_pass(case: str) -> None:
    packet, requirements, (incumbent, cheap, paired) = evidence(case)
    cheap = replace(
        cheap,
        requirements=tuple(item for item in requirements if item.name != "tenant isolation"),
        measurements=(Measurement("cost", 0, "USD/fixture", "cost"),),
    )
    options = (incumbent, cheap, paired)
    single_pass = next(option.name for option in options if option.measurements)
    decision = compare(packet=packet, requirements=requirements, options=options, author="author", reviewer="fixture-reviewer")
    assert (single_pass, decision.preferred) == ("B", "A")
    assert decision.plans[1].blockers == ("unmet-requirements",)


def test_cutover_must_depend_on_the_paired_consumer() -> None:
    packet, requirements, (incumbent, isolated, paired) = evidence("cue edits")
    cutover, pair, isolate = paired.steps
    paired = replace(paired, steps=(replace(cutover, after=("isolate",)), pair, isolate))
    decision = compare(packet=packet, requirements=requirements, options=(incumbent, isolated, paired), author="author", reviewer="reviewer")
    assert decision.requirements == requirements
    assert decision.plans[-1].blockers == ("cutover-before-paired-consumer",)


def test_measured_value_needs_confirmation_for_the_pinned_revisions() -> None:
    packet, requirements, (incumbent, option, alternate) = evidence("native geometry reuse")
    observed = Measurement("cost", 0, "USD/fixture", "cost")
    claimed = replace(incumbent, measurements=(observed,))

    def result(item: Option, confirm: Callable[[Revisions, Measurement], bool] | None = None) -> Decision:
        return compare(packet=packet, requirements=requirements, options=(item, option, alternate), author="author",
                       reviewer="reviewer", confirm_measurement=confirm)  # fmt: skip

    assert result(claimed).plans[0].blockers == ("measurement-unconfirmed",)
    confirmed = result(claimed, lambda rev, measurement: rev == REV and measurement == observed)
    assert confirmed.preferred == "A"
    invented = replace(claimed, measurements=(replace(observed, unit="EUR/fixture"),))
    assert result(invented, lambda rev, measurement: rev == REV and measurement == observed).preferred is None


def test_effort_is_a_witnessed_range_and_stays_separate_from_measurement() -> None:
    packet, requirements, (incumbent, option, alternate) = evidence("visual inputs")
    estimate = EffortEstimate(2, 5, "effort")
    backed = replace(option, effort=estimate, assumptions=(Requirement("only one reader is in scope", "effort"),))
    for plan, wanted in (
        (backed, ()),
        (replace(backed, assumptions=()), ("invalid-effort-estimate",)),
        (replace(backed, effort=replace(estimate, lower_hours=6)), ("invalid-effort-estimate",)),
    ):
        result = compare(packet=packet, requirements=requirements, options=(incumbent, plan, alternate), author="author", reviewer="reviewer")
        assert result.plans[1].blockers == wanted
        assert result.plans[1].option.measurements == ()


@pytest.mark.parametrize("case", CASES)
@pytest.mark.parametrize("condition, reason", [(None, "unavailable"), (False, "contradicted")])
def test_precondition_blocks_older_undo_steps(case: str, condition: bool | None, reason: str) -> None:
    packet, requirements, options = evidence(case)
    migration = compare(packet=packet, requirements=requirements, options=options, author="author", reviewer="reviewer").plans[-1]
    visited = []

    def observation(step: Step) -> bool | None:
        visited.append(step.name)
        return condition if step.name == "pair" else True

    assessment = migration.assess_rollback(("isolate", "pair", "switch"), observation)
    assert [step.name for step in assessment.steps] == ["switch"]
    assert visited == ["switch", "pair"]
    assert (assessment.blocked_step, assessment.reason) == ("pair", reason)


def test_cutover_tests_cannot_cite_contract_or_missing_witness() -> None:
    packet, requirements, (incumbent, option, alternate) = evidence("cue edits")
    for test_witness in (None, "contract", "no-test"):
        changed = replace(alternate, steps=tuple(replace(step, test_witness=test_witness) if step.cutover else step for step in alternate.steps))
        result = compare(packet=packet, requirements=requirements, options=(incumbent, option, changed), author="author", reviewer="reviewer")
        assert result.plans[2].blockers == ("unwitnessed-migration-test",)
