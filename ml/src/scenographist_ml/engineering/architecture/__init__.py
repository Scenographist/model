"""Advisory architecture decisions backed by a revision-bound impact packet."""

from __future__ import annotations

import math
from collections.abc import Callable
from dataclasses import dataclass
from graphlib import CycleError, TopologicalSorter
from typing import Literal

from scenographist_ml.engineering.impact import Packet, Revisions

INVARIANTS = frozenset({"tenant isolation", "exact time", "reversibility"})


@dataclass(frozen=True)
class Requirement:
    name: str
    witness: str


@dataclass(frozen=True)
class Step:
    name: str
    after: tuple[str, ...]
    witness: str
    test: str
    undo: str
    undo_precondition: str
    cutover: bool = False
    test_witness: str | None = None


@dataclass(frozen=True)
class Consumer:
    witness: str
    compatible: bool
    paired_step: str | None = None


@dataclass(frozen=True)
class Measurement:
    kind: Literal["cost", "latency", "resource"]
    value: float
    unit: str
    witness: str


@dataclass(frozen=True)
class EffortEstimate:
    lower_hours: float
    upper_hours: float
    assumption_witness: str


@dataclass(frozen=True)
class Option:
    name: str
    approach: str
    incumbent: bool
    deterministic: bool
    requirements: tuple[Requirement, ...]
    contracts: tuple[str, ...]
    consumers: tuple[Consumer, ...]
    steps: tuple[Step, ...]
    stop_conditions: tuple[Requirement, ...]
    assumptions: tuple[Requirement, ...] = ()
    measurements: tuple[Measurement, ...] = ()
    effort: EffortEstimate | None = None


@dataclass(frozen=True)
class Rollback:
    steps: tuple[Step, ...]
    blocked_step: str | None = None
    reason: Literal["unavailable", "contradicted"] | None = None


@dataclass(frozen=True)
class Plan:
    option: Option
    ordered: tuple[Step, ...]
    blockers: tuple[str, ...]

    def rollback(self, completed: tuple[str, ...]) -> tuple[Step, ...]:
        applied = self.ordered[: len(completed)]
        if self.blockers or tuple(step.name for step in applied) != completed:
            raise ValueError("rollback requires a recorded prefix of an eligible plan")
        return tuple(reversed(applied))

    def assess_rollback(self, completed: tuple[str, ...], observed: Callable[[Step], bool | None]) -> Rollback:
        """Return the prefix whose undo preconditions have independent observations."""
        verified: list[Step] = []
        for step in self.rollback(completed):
            condition = observed(step)
            if condition is not True:
                return Rollback(tuple(verified), step.name, "contradicted" if condition is False else "unavailable")
            verified.append(step)
        return Rollback(tuple(verified))


@dataclass(frozen=True)
class Decision:
    revisions: Revisions
    requirements: tuple[Requirement, ...]
    plans: tuple[Plan, ...]
    preferred: str | None
    reviewable: bool


def _order(steps: tuple[Step, ...]) -> tuple[Step, ...]:
    by_name = {step.name: step for step in steps}
    if len(steps) != len(by_name) or any(set(step.after) - by_name.keys() for step in steps):
        raise ValueError("invalid step dependency")
    graph = {name: tuple(sorted(by_name[name].after)) for name in sorted(by_name)}
    return tuple(by_name[name] for name in TopologicalSorter(graph).static_order())


def _plan(
    option: Option,
    requirements: tuple[Requirement, ...],
    packet: Packet,
    confirm_measurement: Callable[[Revisions, Measurement], bool] | None,
) -> Plan:
    blockers: set[str] = set()
    bound = {edge.id: edge.kind for edge in packet.edges if edge.proof == "bound"}
    if packet.state != "ready" or packet.truncated or packet.unresolved or packet.blocked or len(bound) != len(packet.edges):
        blockers.add("incomplete-impact")
    claims = (*requirements, *option.requirements, *option.stop_conditions, *option.assumptions)
    if not option.approach.strip() or any(not claim.name.strip() or claim.witness not in bound for claim in claims):
        blockers.add("unwitnessed-claim")
    expected = {claim.name: claim.witness for claim in requirements}
    offered = {claim.name: claim.witness for claim in option.requirements}
    if len(expected) != len(requirements) or len(offered) != len(option.requirements) or INVARIANTS - expected.keys():
        blockers.add("conflicting-requirements")
    if any(offered.get(name) != witness for name, witness in expected.items()):
        blockers.add("unmet-requirements")
    if any(bound.get(witness) not in {"contract", "ipc", "call"} for witness in option.contracts):
        blockers.add("unwitnessed-interface")
    consumer_edges = {witness for witness, kind in bound.items() if kind == "consumer"}
    consumers = {consumer.witness: consumer for consumer in option.consumers}
    steps = {step.name: step for step in option.steps}
    if consumer_edges != consumers.keys() or len(consumers) != len(option.consumers):
        blockers.add("missing-consumer")
    paired_steps: set[str] = set()
    for consumer in option.consumers:
        if not consumer.compatible:
            step = steps.get(consumer.paired_step or "")
            if step is None or step.witness != consumer.witness:
                blockers.add("unpaired-consumer")
            else:
                paired_steps.add(step.name)
    if option.steps and not option.stop_conditions:
        blockers.add("missing-stop-condition")
    if any(
        step.witness not in bound or not all(value.strip() for value in (step.name, step.test, step.undo, step.undo_precondition))
        for step in option.steps
    ):
        blockers.add("unwitnessed-step")
    if any(step.test_witness is None or bound.get(step.test_witness) != "test" for step in option.steps):
        blockers.add("unwitnessed-migration-test")
    estimate = option.effort
    if estimate is not None and (
        not all(math.isfinite(hours) for hours in (estimate.lower_hours, estimate.upper_hours))
        or not 0 <= estimate.lower_hours <= estimate.upper_hours
        or estimate.assumption_witness not in {claim.witness for claim in option.assumptions if claim.witness in bound}
    ):
        blockers.add("invalid-effort-estimate")
    kinds = {measurement.kind for measurement in option.measurements}
    if len(kinds) != len(option.measurements) or any(
        measurement.kind not in {"cost", "latency", "resource"}
        or bound.get(measurement.witness) != "test"
        or not measurement.unit.strip()
        or not math.isfinite(measurement.value)
        or measurement.value < 0
        for measurement in option.measurements
    ):
        blockers.add("invalid-measurement")
    elif (
        not blockers
        and option.measurements
        and (confirm_measurement is None or any(confirm_measurement(packet.revisions, value) is not True for value in option.measurements))
    ):
        blockers.add("measurement-unconfirmed")
    try:
        ordered = _order(option.steps)
    except (CycleError, ValueError):
        blockers.add("invalid-migration-order")
        ordered = ()
    predecessors: dict[str, set[str]] = {}
    for step in ordered:
        predecessors[step.name] = set(step.after).union(*(predecessors[name] for name in step.after))
        if step.cutover and paired_steps - predecessors[step.name]:
            blockers.add("cutover-before-paired-consumer")
    return Plan(option, ordered, tuple(sorted(blockers)))


def compare(
    *,
    packet: Packet,
    requirements: tuple[Requirement, ...],
    options: tuple[Option, ...],
    author: str,
    reviewer: str,
    confirm_measurement: Callable[[Revisions, Measurement], bool] | None = None,
) -> Decision:
    """Compare anonymous options. Supply measurement confirmation from the independent evidence reader."""
    names = {option.name for option in options}
    if len(names) != len(options) or len(options) < 3 or sum(option.incumbent for option in options) != 1:
        raise ValueError("comparison requires unique options, one incumbent and at least two alternatives")
    reviewable = bool(author.strip() and reviewer.strip() and author.strip().casefold() != reviewer.strip().casefold())
    plans = tuple(_plan(option, requirements, packet, confirm_measurement) for option in options)
    preferred = tuple(
        option.name for option, plan in zip(options, plans, strict=True) if option.incumbent and option.deterministic and not plan.blockers
    )
    return Decision(packet.revisions, requirements, plans, preferred[0] if preferred and reviewable else None, reviewable)
