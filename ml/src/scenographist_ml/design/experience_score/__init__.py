"""Finite, offline rehearsal of authored story events and accessible alternatives."""

from collections import deque
from dataclasses import dataclass, replace

CHANNELS = frozenset({"audio", "caption", "image", "light", "motion"})
MAX_BEATS = 64
MAX_EVENTS = 32
MAX_STATES = 10_000


@dataclass(frozen=True, kw_only=True)
class Cue:
    id: str
    channel: str
    information: str
    expected_tick: int
    actual_tick: int
    repeat_on_return: bool = False


@dataclass(frozen=True, kw_only=True)
class Edge:
    action: str
    target: str
    returns: bool = False


@dataclass(frozen=True, kw_only=True)
class Beat:
    id: str
    purpose: str
    zone: str
    dwell: int
    deadline: int
    cues: tuple[Cue, ...]
    edges: tuple[Edge, ...]
    essential: frozenset[str] = frozenset()
    expected_actions: frozenset[str] = frozenset()
    exit: bool = False


@dataclass(frozen=True, kw_only=True)
class Story:
    entry: str
    beats: tuple[Beat, ...]
    required: frozenset[str]
    max_returns: int = 2


@dataclass(frozen=True, kw_only=True)
class Variant:
    id: str
    enabled: frozenset[str]
    excluded_actions: frozenset[str] = frozenset()


@dataclass(frozen=True, kw_only=True)
class State:
    beat: str = ""
    ready: bool = False
    held: bool = False
    returns: int = 0
    heard: frozenset[str] = frozenset()
    available: frozenset[str] = frozenset()


@dataclass(frozen=True, kw_only=True)
class Finding:
    code: str
    beat: str
    detail: str
    trace: tuple[str, ...]


@dataclass(frozen=True, kw_only=True)
class Audit:
    variant: str
    reachable: int
    unresolved: int
    exit_states: int
    max_sync_error_ticks: int
    findings: tuple[Finding, ...]


def _validate(story: Story, variant: Variant) -> dict[str, Beat]:
    if not 1 <= len(story.beats) <= MAX_BEATS or not 0 <= story.max_returns <= 8 or not variant.enabled <= CHANNELS:
        raise ValueError("unsupported story or profile budget")
    beats = {b.id: b for b in story.beats}
    if "" in beats or len(beats) != len(story.beats) or story.entry not in beats:
        raise ValueError("ambiguous beats or entry")
    identities: set[str] = set()
    for beat in story.beats:
        if not beat.zone or not beat.purpose or not 0 <= beat.dwell <= beat.deadline <= 48_000 * 60:
            raise ValueError("invalid beat purpose, zone or timing")
        if len(beat.cues) > MAX_EVENTS or len(beat.edges) > MAX_EVENTS or len(beat.expected_actions) > MAX_EVENTS:
            raise ValueError("beat event budget")
        actions = {edge.action for edge in beat.edges}
        if len(actions) != len(beat.edges) or actions & {"", "arrive", "hold", "go", "dwell"} or (beat.exit and beat.edges):
            raise ValueError("contradictory trigger")
        for cue in beat.cues:
            if not cue.id or cue.id in identities or cue.channel not in CHANNELS or not cue.information:
                raise ValueError("invalid cue identity or channel")
            if not 0 <= cue.actual_tick <= 48_000 * 60 or not 0 <= cue.expected_tick <= beat.deadline:
                raise ValueError("invalid cue timing")
            identities.add(cue.id)
    return beats


def _finish(state: State, beat: Beat, variant: Variant) -> tuple[State, int, list[tuple[str, str]]]:
    received = set()
    heard = set(state.heard)
    findings = []
    error = 0
    for cue in beat.cues:
        if cue.channel not in variant.enabled:
            continue
        residual = cue.actual_tick - cue.expected_tick
        error = max(error, abs(residual))
        if residual:
            findings.append(("cue sync", f"{cue.id}: {residual:+d} ticks"))
        if cue.actual_tick > beat.deadline:
            findings.append(("late cue", cue.id))
            continue
        if cue.id not in heard:
            received.add(cue.information)
        elif cue.repeat_on_return:
            findings.append(("repeated cue", cue.id))
            received.add(cue.information)
        heard.add(cue.id)
    available = state.available | received
    for information in sorted(beat.essential - received):
        # A first-visit-only cue may already have delivered this exact information.
        if information not in state.available:
            findings.append(("missing beat information", information))
    return replace(state, ready=True, heard=frozenset(heard), available=available), error, findings


def _choices(state: State, beat: Beat, story: Story, variant: Variant) -> tuple[Edge, ...]:
    return tuple(
        edge for edge in beat.edges if edge.action not in variant.excluded_actions and (not edge.returns or state.returns < story.max_returns)
    )


def audit(story: Story, variant: Variant, *, active: bool, cap: int = MAX_STATES) -> Audit:
    """Explore unit-cost event traces in order. Record the first, shortest witness per finding."""
    beats = _validate(story, variant)
    if not 1 <= cap <= MAX_STATES:
        raise ValueError("unsupported exploration cap")
    if not active:
        return Audit(variant=variant.id, reachable=1, unresolved=0, exit_states=0, max_sync_error_ticks=0, findings=())
    entry = State(beat=story.entry)
    pending: deque[tuple[State, tuple[str, ...]]] = deque([(entry, ("arrive",))])
    seen = {entry}
    findings: dict[tuple[str, str, str], Finding] = {}
    exit_states = 0
    max_error = 0
    processed = 0

    def record(code: str, beat: str, detail: str, trace: tuple[str, ...]) -> None:
        key = code, beat, detail
        current = findings.get(key)
        if current is None or len(trace) < len(current.trace):
            findings[key] = Finding(code=code, beat=beat, detail=detail, trace=trace)

    while pending and processed < cap:
        state, trace = pending.popleft()
        processed += 1
        beat = beats[state.beat]
        successors = []
        if beat.exit and state.ready:
            exit_states += 1
            for missing in sorted(story.required - state.available):
                record("missing exit information", beat.id, missing, trace)
        elif state.held:
            successors.append(("go", replace(state, held=False)))
        elif not state.ready:
            successors.append(("hold", replace(state, held=True)))
            finished, error, issues = _finish(state, beat, variant)
            max_error = max(max_error, error)
            for code, detail in issues:
                record(code, beat.id, detail, (*trace, "dwell"))
            successors.append(("dwell", finished))
        else:
            choices = _choices(state, beat, story, variant)
            for action in sorted(beat.expected_actions - variant.excluded_actions - {e.action for e in beat.edges}):
                record("missed trigger", beat.id, action, trace)
            if not choices:
                record("dead end", beat.id, "no available exit or transition", trace)
            for edge in choices:
                if edge.target not in beats:
                    record("disconnected transition", beat.id, edge.target, (*trace, edge.action))
                    continue
                successors.append((edge.action, replace(state, beat=edge.target, ready=False, returns=state.returns + int(edge.returns))))
        for action, target in successors:
            if target not in seen:
                seen.add(target)
                pending.append((target, (*trace, action)))
    if not pending and not exit_states:
        record("unreachable exit", story.entry, "no advertised path reaches an exit", ("arrive",))
    return Audit(
        variant=variant.id,
        reachable=len(seen),
        unresolved=len(pending),
        exit_states=exit_states,
        max_sync_error_ticks=max_error,
        findings=tuple(findings.values()),
    )


def rehearse(story: Story, variant: Variant, events: tuple[str, ...], *, active: bool) -> State:
    """Replay named manual events. Dwell is an explicit simulated completion signal."""
    beats = _validate(story, variant)
    if len(events) > MAX_STATES:
        raise ValueError("replay event budget")
    state = State()
    if not active:
        return state
    for event in events:
        if not state.beat:
            if event == "arrive":
                state = replace(state, beat=story.entry)
            continue
        beat = beats[state.beat]
        if state.held:
            if event == "go":
                state = replace(state, held=False)
        elif not state.ready:
            if event == "hold":
                state = replace(state, held=True)
            elif event == "dwell":
                state, _, _ = _finish(state, beat, variant)
        elif not beat.exit:
            selected = next((edge for edge in _choices(state, beat, story, variant) if edge.action == event), None)
            if selected and selected.target in beats:
                state = replace(state, beat=selected.target, ready=False, returns=state.returns + int(selected.returns))
    return state
