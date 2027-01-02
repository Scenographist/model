"""Read-only comparisons on one authored scene, score time and visitor axis."""

import math
from collections.abc import Callable, Mapping
from dataclasses import dataclass, replace
from fractions import Fraction
from typing import Literal

from ...canonical import Json
from ...data.scene import TICKS_PER_SECOND
from ...errors import Refusal, need
from ...planner.baseline import Revision
from ..projection.chain import Chain, Point, Rigid
from ..projection.route import Branch
from ..schema.model import Variant

MAX_TICK = 2**53 - 1
MAX_MM = 10_000_000
INPUTS = frozenset({
    "route", "pace", "partition", "plan-frame", "section-frame", "probe", "arrival", "eye-height", "grade", "cue", "visitor-mode", "score-time",
})  # fmt: skip
type Edit = Literal["partition", "arrival", "eye-height", "grade", "cue"]


@dataclass(frozen=True, slots=True)
class Access:
    """The caller's current read and proposal scope. It carries no authority to write a scene."""

    project: str
    purpose: str
    take: str
    revision: Revision
    policy: str
    expires_ms: int
    readable: frozenset[str]
    editable: frozenset[str]


@dataclass(frozen=True, slots=True)
class Gate:
    expected: Access
    live: Callable[[], Access]
    now_ms: Callable[[], int]

    def check(self) -> None:
        need(self.live() == self.expected, "STALE_SCOPE", "project, purpose, revision or permissions changed")
        need(self.now_ms() < self.expected.expires_ms, "SCOPE_EXPIRED", "the read permission has expired")


@dataclass(frozen=True, slots=True)
class Cue:
    tick: int
    essential: bool
    standard: str
    quiet: str | None
    allowed: tuple[str, ...]


@dataclass(frozen=True, slots=True)
class SightProbe:
    """A synthetic 2D sight segment to an authored target across a vertical partition."""

    target_x_mm: int
    target_height_mm: int
    bottom_mm: int
    top_mm: int


@dataclass(frozen=True, slots=True)
class Authored:
    revision: Revision
    project: str
    take: str
    route: Branch
    plan: Rigid | None
    partition_mm: int
    pace_mm_s: int
    eye_height_mm: int
    arrival_tick: int
    grade: str
    cue: Cue
    probe: SightProbe | None = None
    section: Rigid | None = None
    partition_yz_mm: tuple[int, int] = (0, 0)


@dataclass(frozen=True, slots=True)
class Change:
    field: Edit
    value: int | str


@dataclass(frozen=True, slots=True)
class VariantChoice:
    choice: str
    change: Change | None = None


@dataclass(frozen=True, slots=True)
class Observation:
    status: Literal["authored", "computed", "unavailable", "withheld"]
    value: Json
    unit: str | None
    sources: tuple[str, ...]
    uncertainty: float | None = None
    reason: str | None = None


@dataclass(frozen=True, slots=True)
class Effect:
    target: str
    inputs: tuple[str, ...]
    before: Observation
    after: Observation


@dataclass(frozen=True, slots=True)
class Comparison:
    axis: str
    tick: int
    before: Mapping[str, Observation]
    after: Mapping[str, Observation]
    trace: tuple[Effect, ...]
    computed: int


@dataclass(frozen=True, slots=True)
class Rule:
    name: str
    inputs: tuple[str, ...]
    unit: str


RULES = (
    Rule("route-length", ("route",), "mm"),
    Rule("route-time", ("route-length", "pace"), "tick"),
    Rule("world", ("partition",), "mm"),
    Rule("plan", ("world", "plan-frame"), "mm"),
    Rule("section", ("world", "section-frame"), "mm"),
    Rule("volume", ("partition",), "m3"),
    Rule("sightline", ("partition", "eye-height", "probe"), "visible"),
    Rule("camera", ("world",), "px"),
    Rule("acoustics", ("partition",), "unknown"),
    Rule("occupancy", ("arrival", "score-time"), "count"),
    Rule("visitor-time", ("arrival", "score-time"), "tick"),
    Rule("absolute-cue", ("cue",), "tick"),
    Rule("cue-channel", ("cue", "visitor-mode"), "channel"),
    Rule("media-grade", ("grade",), "grade"),
)
MAX_WORK = 2 * len(RULES)
WITHHELD = Observation("withheld", None, None, ())
_EDIT_FIELDS = frozenset({"partition", "arrival", "eye-height", "grade", "cue"})


def _edit(scene: Authored, change: Change | None, allowed: frozenset[str]) -> Authored:
    if change is None:
        return scene
    name, v = change.field, change.value
    need(name in allowed and name in _EDIT_FIELDS, "EDIT_REFUSED", "the proposed field is outside scope")
    if name == "grade":
        need(isinstance(v, str) and v in {"neutral", "warm", "cool"}, "EDIT_REFUSED", "choose an authored grade")
    else:
        limits = {"partition": (-MAX_MM, MAX_MM), "eye-height": (1, 3_000), "arrival": (0, MAX_TICK), "cue": (0, MAX_TICK)}
        lo, hi = limits[name]
        need(type(v) is int and lo <= v <= hi, "EDIT_REFUSED", "the proposed value is outside its authored range")
    match name, v:
        case "partition", int(mm):
            return replace(scene, partition_mm=mm)
        case "arrival", int(tick):
            return replace(scene, arrival_tick=tick)
        case "eye-height", int(mm):
            return replace(scene, eye_height_mm=mm)
        case "grade", str(grade):
            return replace(scene, grade=grade)
        case "cue", int(tick):
            return replace(scene, cue=replace(scene.cue, tick=tick))
        case _:
            raise Refusal("EDIT_REFUSED", "the value and field have different types")


def _inputs(scene: Authored, mode: str, tick: int) -> Mapping[str, object]:
    return {
        "route": scene.route.digest, "pace": scene.pace_mm_s, "partition": scene.partition_mm, "plan-frame": scene.plan,
        "section-frame": scene.section, "probe": scene.probe, "arrival": scene.arrival_tick, "eye-height": scene.eye_height_mm, "grade": scene.grade,
        "cue": scene.cue, "visitor-mode": mode, "score-time": tick,
    }  # fmt: skip


def _channel(cue: Cue, mode: str) -> str | None:
    if mode == "quiet" and cue.quiet in cue.allowed and (cue.quiet != "silent" or not cue.essential):
        return cue.quiet
    return cue.standard if cue.standard in cue.allowed else None


def _visible(scene: Authored, probe: SightProbe) -> bool:
    need(probe.target_x_mm != 0 and probe.bottom_mm < probe.top_mm, "SIGHTLINE_REFUSED", "invalid authored sight segment")
    at = Fraction(scene.partition_mm, probe.target_x_mm)
    if not 0 <= at <= 1:
        return True
    y = scene.eye_height_mm + at * (probe.target_height_mm - scene.eye_height_mm)
    return not probe.bottom_mm <= y <= probe.top_mm


def _unavailable(rule: Rule, reason: str) -> Observation:
    return Observation("unavailable", None, rule.unit, rule.inputs, reason=reason)


def _drawing(rule: Rule, scene: Authored, access: Access, sheet: Rigid | None) -> Observation:
    if sheet is None:
        return _unavailable(rule, "SCALE_NEEDED" if rule.name == "plan" else "SECTION_NEEDED")
    try:
        need(sheet.flat and sheet.target == scene.route.target, "WRONG_FRAME", "the drawing must use the authored world frame")
        anchor = tuple(value / 1_000 for value in (scene.partition_mm, *scene.partition_yz_mm))
        point = Chain([sheet]).carry(Point(scene.route.target, anchor), sheet.source, access.purpose)
    except Refusal as refusal:
        return _unavailable(rule, refusal.code)
    return Observation("computed", tuple(x * 1_000 for x in point.at), rule.unit, rule.inputs, point.error * 1_000)


def _evaluate(rule: Rule, scene: Authored, mode: str, tick: int, access: Access, *, prior: Mapping[str, Observation]) -> Observation:
    for key in rule.inputs:
        dependency = prior.get(key)
        if (dependency is not None and dependency.status == "withheld") or (key in INPUTS and key not in access.readable):
            return WITHHELD
    kind: Literal["computed", "authored"] = "computed"
    uncertainty: float | None = None
    value: Json
    match rule.name:
        case "route-length":
            if scene.route.purposes and access.purpose not in scene.route.purposes:
                return _unavailable(rule, "PURPOSE_REFUSED")
            value = scene.route.length * 1_000
            uncertainty = scene.route.error * 2 * (len(scene.route.corners) - 1) * 1_000
            uncertainty += math.ulp(value) * len(scene.route.corners)
        case "route-time":
            if type(scene.pace_mm_s) is not int or scene.pace_mm_s <= 0:
                return _unavailable(rule, "PACE_NEEDED")
            length = prior["route-length"].value
            if not isinstance(length, float):
                return _unavailable(rule, "ROUTE_NEEDED")
            ticks = Fraction(str(length)) * TICKS_PER_SECOND / scene.pace_mm_s
            if ticks.denominator != 1 or ticks > MAX_TICK:
                return _unavailable(rule, "TICK_UNRESOLVED")
            value = int(ticks)
            uncertainty = (prior["route-length"].uncertainty or 0) * TICKS_PER_SECOND / scene.pace_mm_s
        case "world":
            value = (scene.partition_mm, *scene.partition_yz_mm)
        case "plan":
            return _drawing(rule, scene, access, scene.plan)
        case "section":
            return _drawing(rule, scene, access, scene.section)
        case "volume":
            return _unavailable(rule, "SOLID_EVIDENCE_NEEDED")
        case "sightline":
            if scene.probe is None:
                return _unavailable(rule, "PROBE_NEEDED")
            try:
                value = _visible(scene, scene.probe)
            except Refusal as refusal:
                return _unavailable(rule, refusal.code)
        case "camera":
            return _unavailable(rule, "CAMERA_NEEDED")
        case "acoustics":
            return _unavailable(rule, "ACOUSTIC_EVIDENCE_NEEDED")
        case "occupancy":
            return _unavailable(rule, "OCCUPANCY_EVIDENCE_NEEDED")
        case "visitor-time":
            value = tick - scene.arrival_tick
        case "absolute-cue":
            value, kind = scene.cue.tick, "authored"
        case "cue-channel":
            value, kind = _channel(scene.cue, mode), "authored"
            if value is None:
                return _unavailable(rule, "CUE_NOT_PERMITTED")
        case "media-grade":
            value, kind = scene.grade, "authored"
        case _:
            raise AssertionError(f"unregistered rule {rule.name}")
    return Observation(kind, value, rule.unit, rule.inputs, uncertainty if uncertainty is not None else 0)


def compare(
    scene: Authored,
    axis: Variant,
    left: VariantChoice,
    right: VariantChoice,
    tick: int,
    *,
    gate: Gate,
    budget: int = MAX_WORK,
    incremental: bool = True,
    stop: Callable[[], None] = lambda: None,
) -> Comparison:
    """Evaluate the same fixed score time under each permitted choice. Cache only within this call."""
    gate.check()
    access = gate.expected
    need(access.revision == scene.revision and access.project == scene.project and access.take == scene.take, "WRONG_REVISION", "not the scoped take")
    need(
        {"visitor-mode", "score-time"} <= access.readable and axis.status == "known",
        "VARIANT_REFUSED",
        "the visitor axis is outside scope",
    )
    need(axis.id == "visitor-mode" and {left.choice, right.choice} <= set(axis.choices), "VARIANT_REFUSED", "choose an authored visitor mode")
    need(type(budget) is int and budget >= MAX_WORK, "SCENARIO_BUDGET", "the full comparison exceeds its rule budget")
    times = (("score-time", tick), ("arrival", scene.arrival_tick), ("cue", scene.cue.tick))
    need(all(type(v) is int and 0 <= v <= MAX_TICK for key, v in times if key in access.readable), "TICK_REFUSED", "use exact score ticks")
    if "partition" in access.readable:
        anchor = (scene.partition_mm, *scene.partition_yz_mm)
        need(len(anchor) == 3 and all(type(value) is int and abs(value) <= MAX_MM for value in anchor), "SPACE_REFUSED", "invalid authored partition")
    allowed = access.readable & access.editable
    a, b = _edit(scene, left.change, allowed), _edit(scene, right.change, allowed)
    av, bv = _inputs(a, left.choice, tick), _inputs(b, right.choice, tick)
    dirty = {key for key in access.readable & INPUTS if av[key] != bv[key]}
    before: dict[str, Observation] = {}
    after: dict[str, Observation] = {}
    trace: list[Effect] = []
    computed = len(RULES)
    for rule in RULES:
        stop()
        old = before[rule.name] = _evaluate(rule, a, left.choice, tick, access, prior=before)
        invalidated = any(key in dirty for key in rule.inputs)
        # A rule that depends on a withheld source has no visible invalidation.
        if old.status != "withheld" and invalidated:
            dirty.add(rule.name)
        if incremental and (not invalidated or old.status == "withheld"):
            new = old
        else:
            new = _evaluate(rule, b, right.choice, tick, access, prior=after)
            computed += 1
        after[rule.name] = new
        if invalidated and old.status != "withheld":
            trace.append(Effect(rule.name, rule.inputs, old, new))
    gate.check()
    return Comparison(axis.id, tick, before, after, tuple(trace), computed)
