"""Opt-in verification of authored obligations on a proposed after-scene."""

from __future__ import annotations

import math
from collections.abc import Mapping
from dataclasses import dataclass, replace
from fractions import Fraction
from typing import Any, Literal, cast

from ..brief.reader import Reading
from ..brief.world import World, exact, gap
from ..canonical import digest_of, sha256_hex
from ..data.candidates import Candidate, make
from ..data.scene import KINDS, TICKS_PER_SECOND, Scene, SceneObject, apply_ops, half_extents, in_the_way, read_op, unknown_constraints
from ..data.schema import Task, judge
from ..errors import Refusal
from .baseline import Response, Revision, revision_of
from .pipeline import Context, Live, Outside, Proposal, Request, run
from .tools import Budget

type Kind = Literal[
    "coordinate", "lower-edge", "height-delta", "centre-distance", "edge-gap", "facing", "yaw", "unchanged", "cue-at", "sightline", "hidden", "manual"
]
type Frame = Literal["scene", "parent"]
type Relation = Literal["exact", "at-most", "at-least"]


@dataclass(frozen=True, slots=True)
class Obligation:
    kind: Kind
    target: str
    span: tuple[int, int]
    value: Fraction | None = None
    unit: str | None = None
    tolerance: Fraction = Fraction(0)
    reference: str | None = None
    frame: Frame = "scene"
    axis: Literal["x", "y", "z"] | None = None
    relation: Relation = "exact"
    field: Literal["object", "position", "rotation", "size", "material", "parent"] | None = None
    tolerance_source: str | None = None


@dataclass(frozen=True, slots=True)
class Contract:
    project: str
    scene: Revision
    document: str
    epoch: int
    brief: str
    timing: str
    obligations: tuple[Obligation, ...]

    @classmethod
    def bind(cls, request: Request, obligations: tuple[Obligation, ...]) -> Contract:
        return cls(
            request.project,
            revision_of(request.task),
            request.document_sha256,
            request.epoch,
            sha256_hex(request.task.brief),
            digest_of(request.task.timing.to_json()),
            obligations,
        )


@dataclass(frozen=True, slots=True)
class Finding:
    obligation: Obligation
    reason: str
    measured: Fraction | None = None


@dataclass(frozen=True, slots=True)
class Decision:
    status: Literal["proposed", "satisfied", "manual", "ask", "abstained", "refused", "cancelled"]
    reason: str | None
    findings: tuple[Finding, ...] = ()
    proposal: Proposal | None = None
    after_scene_sha256: str | None = None


_LENGTH = {"m": Fraction(1), "cm": Fraction(1, 100), "mm": Fraction(1, 1_000)}
_TIME = {"ticks": Fraction(1), "s": Fraction(TICKS_PER_SECOND)}
AXES: tuple[Literal["x", "y", "z"], ...] = ("x", "y", "z")
_AXES = {"x": 0, "y": 1, "z": 2}


def _same_parent_frame(original: SceneObject, current: SceneObject, before: Mapping[str, SceneObject], after: Mapping[str, SceneObject]) -> bool:
    parent, visited = original.parent, set()
    if parent != current.parent:
        return False
    while parent is not None:
        a, b = before.get(parent), after.get(parent)
        if a is None or b is None or parent in visited or (a.position, a.rotation, a.size, a.parent) != (b.position, b.rotation, b.size, b.parent):
            return False
        visited.add(parent)
        parent = a.parent
    return True


def _measure(task: Task, candidate: Candidate, scene: Scene, rules: tuple[Obligation, ...]) -> tuple[Finding, ...]:
    before, after = task.scene.by_id(), scene.by_id()
    failures = []
    for rule in rules:
        target, ref = after.get(rule.target), after.get(rule.reference or "")
        if rule.kind == "unchanged" and target is not None:
            original = before[rule.target]
            same = (
                target == original
                if rule.field == "object"
                else rule.field is not None and getattr(target, rule.field) == getattr(original, rule.field)
            )
            if not same:
                failures.append(Finding(rule, "protected-field-changed"))
            elif (
                rule.frame == "scene"
                and rule.field in ("object", "position", "rotation", "size")
                and not _same_parent_frame(original, target, before, after)
            ):
                failures.append(Finding(rule, "protected-frame-changed"))
            continue
        if rule.kind == "cue-at":
            got = Fraction(candidate.cues.get(rule.target, task.timing.cues[rule.target]))
            factor = _TIME[rule.unit or ""]
        elif target is None:
            failures.append(Finding(rule, "unknown-target"))
            continue
        else:
            if rule.frame == "scene" and (target.parent is not None or (ref is not None and ref.parent is not None)):
                failures.append(Finding(rule, "world-transform-unavailable"))
                continue
            if rule.kind in ("sightline", "hidden"):
                if rule.frame != "scene" or ref is None or any(o.parent is not None and KINDS[o.kind][0] for o in scene.objects):
                    failures.append(Finding(rule, "measurement-unavailable"))
                elif bool(in_the_way(scene, target, ref)) == (rule.kind == "sightline"):
                    failures.append(Finding(rule, "requirement-not-met"))
                continue
            if rule.frame == "parent" and ref is not None and (target.parent is None or target.parent != ref.parent):
                failures.append(Finding(rule, "incompatible-parent-frame"))
                continue
            if rule.kind == "coordinate" and rule.axis:
                got = exact(target.position[_AXES[rule.axis]])
            elif rule.kind == "lower-edge":
                got = exact(target.position[1]) - exact(half_extents(target)[1])
            elif rule.kind == "height-delta" and target.parent == before[target.id].parent:
                got = exact(target.position[1]) - exact(before[target.id].position[1])
            elif rule.kind == "centre-distance" and ref is not None:
                got = exact(math.dist(target.position, ref.position))
            elif (
                rule.kind == "edge-gap"
                and ref is not None
                and (target.rotation[0], target.rotation[2], ref.rotation[0], ref.rotation[2]) == (0, 0, 0, 0)
            ):
                got = exact(gap(target, ref))
            elif rule.kind == "yaw" and target.rotation[0] == target.rotation[2] == 0:
                got = exact(target.rotation[1])
            elif (
                rule.kind == "facing"
                and ref is not None
                and target.position[::2] != ref.position[::2]
                and target.rotation[0] == target.rotation[2] == 0
            ):
                x, _, z = (b - a for a, b in zip(target.position, ref.position, strict=True))
                yaw = math.degrees(math.atan2(x, z))
                got = exact(abs((target.rotation[1] - yaw + 180) % 360 - 180))
            else:
                failures.append(Finding(rule, "measurement-unavailable"))
                continue
            factor = Fraction(1) if rule.kind in {"facing", "yaw"} else _LENGTH[rule.unit or ""]
        if rule.value is None:
            failures.append(Finding(rule, "missing-value"))
            continue
        delta = got - rule.value * factor
        if rule.kind == "yaw":
            delta = (delta + 180) % 360 - 180
        error = abs(delta) if rule.relation == "exact" else delta if rule.relation == "at-most" else -delta
        if error > rule.tolerance * factor:
            failures.append(Finding(rule, "requirement-not-met", got / factor))
    return tuple(failures)


def _unresolved(request: Request, contract: Contract) -> Finding | None:
    task = request.task
    names, size = task.scene.by_id(), len(task.brief)
    for rule in contract.obligations:
        a, b = rule.span
        if not (0 <= a < b <= size):
            return Finding(rule, "invalid-source-span")
        if rule.kind == "manual":
            return Finding(rule, "unsupported-requirement")
        if rule.target not in (task.timing.cues if rule.kind == "cue-at" else names):
            return Finding(rule, "unknown-target")
        if rule.reference is not None and rule.reference not in names:
            return Finding(rule, "unknown-reference")
        if rule.kind in {"facing", "centre-distance", "edge-gap", "sightline", "hidden"} and (
            rule.reference is None or rule.reference == rule.target
        ):
            return Finding(rule, "missing-reference")
        if rule.kind in ("sightline", "hidden"):
            continue
        if rule.kind == "unchanged":
            if rule.field is None:
                return Finding(rule, "missing-field")
            continue
        if rule.value is None:
            return Finding(rule, "missing-value")
        allowed = _TIME if rule.kind == "cue-at" else {"deg": Fraction(1)} if rule.kind in {"facing", "yaw"} else _LENGTH
        if rule.unit not in allowed:
            return Finding(rule, "unsupported-unit")
        if rule.tolerance < 0 or (rule.tolerance and not rule.tolerance_source):
            return Finding(rule, "missing-tolerance-source")
        if rule.kind == "coordinate" and rule.axis is None:
            return Finding(rule, "missing-axis")
    return None


def verify(request: Request, contract: Contract, outside: Outside, *, context: Context | None = None, budget: Budget = Budget()) -> Decision:  # noqa: B008
    """Filter candidates before the picker and check the actual proposal before releasing it."""
    task = request.task
    started = outside.clock()
    if contract != Contract.bind(request, contract.obligations) or outside.live() != Live(contract.scene, contract.document, contract.epoch):
        return Decision("refused", "STALE_OBLIGATIONS")
    if outside.cancelled():
        return Decision("cancelled", "CANCELLED")
    if issue := _unresolved(request, contract):
        return Decision("ask", issue.reason, (issue,))
    rejected: dict[str, tuple[Finding, ...]] = {}

    def rank(whole: Task, current: Revision) -> Response:
        viable = []
        for candidate in whole.candidates:
            if outside.cancelled() or outside.clock() - started >= budget.max_seconds:
                raise Refusal("CANCELLED" if outside.cancelled() else "BUDGET_EXCEEDED", "obligation checks stopped")
            try:
                failures = _measure(whole, candidate, apply_ops(whole.scene, candidate.ops), contract.obligations)
            except Refusal:
                # The planner also checks the applicability of offered scene operations.
                continue
            if failures:
                rejected[candidate.id] = failures
            else:
                viable.append(candidate)
        response = outside.ranking.rank(replace(whole, candidates=tuple(viable)), current)
        if any(r.candidate not in viable for r in response.ranked):
            raise Refusal("UNKNOWN_CANDIDATE", "the ranker returned an unverified edit")
        return response

    proposed = run(request, replace(outside, ranking=replace(outside.ranking, rank=rank)), context=context, budget=budget)
    handoff = proposed.body.get("handoff")
    manual = proposed.reason == "cue-needs-a-person" and isinstance(handoff, dict) and isinstance(handoff.get("candidateId"), str)
    already = (
        proposed.status == "abstained"
        and proposed.reason == "no-candidates"
        and bool(contract.obligations)
        and not (task.candidates or request.may_change or request.shifts or request.slides)
    )
    if proposed.status != "proposed" and not manual and not already:
        findings = next(iter(rejected.values()), ())
        return Decision(proposed.status, "REQUIREMENT_UNMET" if findings and proposed.status == "abstained" else proposed.reason, findings)

    edit = handoff["heldEdit"] if manual and isinstance(handoff, dict) else proposed.body.get("edit")
    operations: object
    if already or (manual and edit is None):
        operations = []
    elif isinstance(edit, dict) and isinstance(edit.get("body"), dict):
        body = cast(dict[str, Any], edit["body"])
        operations = body.get("actions")
    else:
        return Decision("refused", "MISSING_EDIT")
    times = proposed.body.get("cues")
    if not isinstance(operations, list) or not isinstance(times, list):
        return Decision("refused", "INVALID_EDIT")
    try:
        # The existing pipeline produces closed action and cue rows.
        selected = make(tuple(read_op(o["op"]) for o in operations), {c["cueId"]: c["toTick"] for c in cast(list[dict[str, Any]], times)})
        scene = apply_ops(task.scene, selected.ops)
        findings = _measure(task, selected, scene, contract.obligations)
    except (Refusal, KeyError, TypeError):
        return Decision("refused", "INVALID_EDIT")
    if findings:
        return Decision("abstained", "REQUIREMENT_UNMET", findings)
    if already:
        if unknown_constraints(task.constraints):
            return Decision("ask", "unknown-requirement")
        if not judge(task, selected).feasible or any(
            goal.kind == "cue" and task.timing.cues.get(goal.refs[0]) != goal.value for goal in task.objectives
        ):
            return Decision("abstained", "REQUIREMENT_UNMET")
    if outside.cancelled():
        return Decision("cancelled", "CANCELLED")
    if outside.clock() - started >= budget.max_seconds:
        return Decision("refused", "BUDGET_EXCEEDED")
    if outside.live() != Live(contract.scene, contract.document, contract.epoch):
        return Decision("refused", "STALE_OBLIGATIONS")
    if context is not None and outside.now_ms() >= context.expires_at:
        return Decision("refused", "CONTEXT_EXPIRED")
    if not outside.permitted(request.project, task.scene.id, sorted({*(o.target for o in selected.ops), *selected.cues})):
        return Decision("refused", "NOT_PERMITTED")
    if outside.live() != Live(contract.scene, contract.document, contract.epoch):
        return Decision("refused", "STALE_OBLIGATIONS")
    if already:
        return Decision("satisfied", None, after_scene_sha256=scene.digest())
    # A handoff is a checked hypothetical scene. The caller still owns applying it.
    return Decision("manual" if manual else "proposed", proposed.reason, proposal=proposed, after_scene_sha256=scene.digest())


def from_brief(reading: Reading, world: World, request: Request) -> Contract:
    """Preserve the incumbent's exact axes, cue times and protection. Hold unrepresented relations for review."""
    if (
        reading.status != "proceed"
        or reading.world != world.digest()
        or reading.text != request.task.brief
        or world.scene != request.task.scene
        or world.timing != request.task.timing
    ):
        raise Refusal("STALE_BRIEF", "this reading is not bound to the planner request")
    obligations: list[Obligation] = []
    positions: dict[str, tuple[Fraction, Fraction, Fraction]] = {}
    spans: dict[str, tuple[int, int]] = {}
    turned: set[str] = set()
    for want in reading.wants:
        if want.kind == "protect":
            for target in want.ids:
                if target in world.timing.cues:
                    obligations.append(Obligation("cue-at", target, want.span, Fraction(world.timing.cues[target]), "ticks"))
                else:
                    obligations.append(Obligation("unchanged", target, want.span, field="object"))
        elif want.kind == "move" and want.by is not None:
            target = want.ids[0]
            x, y, z = world.scene.by_id()[target].position
            x0, y0, z0 = positions.get(target, (exact(x), exact(y), exact(z)))
            dx, dy, dz = want.by
            positions[target] = (x0 + dx, y0 + dy, z0 + dz)
            start, _ = spans.get(target, want.span)
            spans[target] = (start, want.span[1])
        elif want.kind == "gap" and want.value is not None:
            target, reference = want.ids
            obligations.append(
                Obligation(
                    "edge-gap",
                    target,
                    want.span,
                    want.value,
                    "m",
                    reference=reference,
                    relation="exact" if want.frame == "exact" else "at-least",
                )
            )
        elif want.kind in ("sees", "hides"):
            target, reference = want.ids
            obligations.append(Obligation("sightline" if want.kind == "sees" else "hidden", target, want.span, reference=reference))
        elif want.kind == "turn" and want.value is not None and want.ids[0] not in turned:
            target = want.ids[0]
            turned.add(target)
            facing_ref = want.frame.removeprefix("faces:") if want.frame and want.frame.startswith("faces:") else None
            if facing_ref is None:
                obligations.append(Obligation("yaw", target, want.span, want.value, "deg"))
            elif facing_ref in world.scene.by_id():
                obligations.append(Obligation("facing", target, want.span, Fraction(0), "deg", reference=facing_ref))
            else:
                obligations.append(Obligation("manual", target, want.span))
        elif want.kind == "cue" and want.value is not None:
            obligations.append(Obligation("cue-at", want.ids[0], want.span, want.value, "s"))
        else:
            obligations.append(Obligation("manual", want.ids[0], want.span))
    for target, values in positions.items():
        for axis, value in zip(AXES, values, strict=True):
            obligations.append(Obligation("coordinate", target, spans[target], value, "m", axis=axis))
    return Contract.bind(request, tuple(obligations))
