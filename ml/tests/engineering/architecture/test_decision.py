from __future__ import annotations

from dataclasses import replace
from typing import Final

import pytest

from scenographist_ml.engineering.architecture import INVARIANTS, Consumer, Measurement, Option, Requirement, Step, compare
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
    split = Step("isolate", (), "contract", "feature-off parity", "remove disabled feature", "existing reader still enabled")
    pair = Step("pair", ("isolate",), "consumer", "mixed-reader parity", "restore old reader", "old format retained")
    switch = Step("switch", ("pair",), "contract", "partial-state recovery", "disable new reader", "previous reader still live", cutover=True)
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
