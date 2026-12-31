"""Read-only views, exact rehearsal and editorial comparisons."""

from collections.abc import Callable, Sequence
from fractions import Fraction
from typing import Protocol

from ...canonical import Json
from ...dimensions.timeline.recording import Recording
from ...errors import Refusal, need
from .bind import BoundBeat, BoundJourney, BoundPath
from .contract import Revision, Scenario

VIEW_SCHEMA = "scenographist-model.affect-journey-view/v1"
COMPARE_SCHEMA = "scenographist-model.affect-journey-comparison/v1"
MAX_EVENTS = 4_096


def _scenario(journey: BoundJourney, id: str) -> Scenario:
    for scene in journey.journey.scenarios:
        if scene.id == id:
            return scene
    raise Refusal("JOURNEY_SCENARIO", "unknown authored scenario")


def _intents(beat: BoundBeat, scenario: str) -> tuple[list[Json], list[str], str]:
    selected = [intent for intent in beat.intents if intent.target.scenario == scenario]
    authored: list[Json] = []
    numeric: dict[tuple[str, object], set[Fraction]] = {}
    conflicts = set()
    for intent in selected:
        record = intent.record
        if record is None:
            continue
        authored.append(
            {
                **intent.target.to_json(),
                "readings": [item.to_json() for item in record.readings],
                "locale": record.locale.to_json(),
                "basis": "authored",
            }
        )
        for reading in record.readings:
            if reading.state == "contradictory":
                conflicts.add(reading.construct)
            if reading.state == "present" and isinstance(reading.value, Fraction):
                numeric.setdefault((reading.construct, reading.scale), set()).add(reading.value)
    conflicts.update(construct for (construct, _), values in numeric.items() if len(values) > 1)
    state = "missing" if not selected else "authored" if len(authored) == len(selected) else "unresolved"
    return authored, sorted(conflicts), state


def _summary(beat: BoundBeat, scenario: str) -> dict[str, Json]:
    intentions, conflicts, state = _intents(beat, scenario)
    body = beat.beat.to_json()
    # Candidate target identifiers and rationales without current evidence authorization do not leave the view.
    del body["targets"]
    return {
        **body,
        "routeStation": beat.station.to_json(),
        "routeSegmentM": None if beat.route_segment is None else [str(value) for value in beat.route_segment],
        "plan": beat.plan.to_json(),
        "world": beat.world.to_json(),
        "targetStatus": state,
        "authoredTargets": intentions,
        "authorConflicts": conflicts,
    }


def _coverage(journey: BoundJourney, path: BoundPath) -> dict[str, str]:
    expressed = {item.beat.key for item in path.beats}
    return {key: ("authored" if key in expressed else "unresolved") for key in journey.journey.essential}


def view(journey: BoundJourney, path_id: str, scenario_id: str, *, at: int | None = None) -> dict[str, Json]:
    """The gallery and creative assistant's authored presentation. Times are on the bound wall clock."""
    path = journey.selection(path_id, scenario_id)
    need(at is None or (type(at) is int and 0 <= at < journey.journey.score.end), "JOURNEY_TIME", "time is outside the journey")
    active = [b.beat.id for b in path.beats if at is not None and b.beat.window.contains(at)]
    cues: list[Json] = [
        {"beatId": beat.beat.id, **cue.to_json()} for beat in path.beats for cue, _ in beat.cues if at is not None and cue.window.contains(at)
    ]
    result: dict[str, Json] = {
        "schema": VIEW_SCHEMA,
        "journeySha256": journey.journey.digest(),
        "revision": journey.journey.revision.to_json(),
        "score": journey.journey.score.to_json(),
        "pathId": path_id,
        "routeRef": path.path.route,
        "scenario": _scenario(journey, scenario_id).to_json(),
        "accessAlternatives": path.path.modes,
        "branch": path.path.branch.to_json() if path.path.branch is not None else None,
        "basis": "authored",
        "beats": [_summary(b, scenario_id) for b in path.beats],
        "essentialCoverage": _coverage(journey, path),
        "at": at,
        "activeBeatIds": active,
        "activeCues": cues,
        "continuations": [
            {"pathId": other.path.id, "branch": other.path.branch.to_json()}
            for other in journey.paths
            if other.path.branch is not None and other.path.branch.path == path_id and scenario_id in other.path.scenarios
        ],
    }
    journey.current()
    return result


def rehearsal(
    journey: BoundJourney,
    path_id: str,
    scenario_id: str,
    recording: Recording,
) -> dict[str, Json]:
    """Check contextual cue windows against the existing replay. Recording belongs to the caller's rehearsal."""
    chosen = journey.selection(path_id, scenario_id)
    score = journey.journey.score
    need(recording.line.digest == score.digest, "JOURNEY_REVISION", "the rehearsal used another score")
    need(
        len(recording.events) <= MAX_EVENTS and all(event.at <= score.end for event in recording.events),
        "JOURNEY_LIMIT",
        "the supplied rehearsal exceeds the bounded timeline",
    )
    allowed_zones = {beat.native_zone for beat in chosen.beats}
    need(
        all(set(event.zones) <= allowed_zones for event in recording.events),
        "JOURNEY_REFERENCE",
        "the rehearsal enters a zone outside this chosen path",
    )
    # Use the authoritative timeline retained by the binding after checking the intake identity.
    selected = Recording(journey.timeline, recording.events)
    show = selected.at(score.end, fresh=True)
    by_cue: dict[str, list[tuple[int, int]]] = {}
    for fire in show.sent:
        by_cue.setdefault(fire.cue, []).append((fire.wall, fire.tick))
    beats: list[Json] = []
    coverage = _coverage(journey, chosen)
    for beat in chosen.beats:
        cues: list[Json] = []
        unresolved = False
        for link, cue_id in beat.cues:
            marks: list[Json] = [{"wallTick": wall, "scoreTick": tick} for wall, tick in by_cue.get(cue_id, ()) if link.window.contains(wall)]
            if link.essential and not marks:
                unresolved = True
            cues.append({"ref": link.ref, "channel": link.channel, "status": "emitted" if marks else "not-emitted", "marks": marks})
        if beat.beat.key is not None and unresolved:
            coverage[beat.beat.key] = "unresolved"
        beats.append({"beatId": beat.beat.id, "cues": cues})
    journey.current()
    return {
        "schema": "scenographist-model.affect-journey-rehearsal/v1",
        "basis": "replayed",
        "journeySha256": journey.journey.digest(),
        "revision": journey.journey.revision.to_json(),
        "score": score.to_json(),
        "pathId": path_id,
        "scenarioId": scenario_id,
        "beats": beats,
        "essentialCoverage": coverage,
    }


class Effect(Protocol):
    @property
    def target(self) -> str: ...


class DimensionalComparison(Protocol):
    """The relevant read-only surface of the dimensions/scenarios Comparison."""

    @property
    def axis(self) -> str: ...

    @property
    def tick(self) -> int: ...

    @property
    def trace(self) -> Sequence[Effect]: ...


type CompareDimensions = Callable[[Revision, Scenario, Scenario, int], DimensionalComparison]


def compare_paths(
    journey: BoundJourney,
    before: tuple[str, str],
    after: tuple[str, str],
    *,
    score_tick: int | None = None,
    compare_dimensions: CompareDimensions | None = None,
) -> dict[str, Json]:
    """Compare editable design choices and unresolved beats. No population or individual outcome is inferred."""
    a, b = journey.selection(*before), journey.selection(*after)
    left, right = _scenario(journey, before[1]), _scenario(journey, after[1])
    need((score_tick is None) == (compare_dimensions is None), "JOURNEY_SCENARIO", "choose a score tick and comparison provider together")
    dimensional: Json = None
    if compare_dimensions is not None and score_tick is not None:
        need(
            type(score_tick) is int and 0 <= score_tick <= journey.timeline.duration and left.variant == right.variant,
            "JOURNEY_SCENARIO",
            "the dimensional comparison needs one axis and an exact score tick",
        )
        physical = compare_dimensions(journey.journey.revision, left, right, score_tick)
        need(physical.axis == left.variant and physical.tick == score_tick, "JOURNEY_SCENARIO", "dimensions returned another axis or tick")
        dimensional = {"axis": physical.axis, "scoreTick": physical.tick, "changedDimensions": sorted({row.target for row in physical.trace})}
    old, new = (
        {("essential", beat.beat.key) if beat.beat.key is not None else ("beat", beat.beat.id): _summary(beat, scenario) for beat in path.beats}
        for path, scenario in ((a, left.id), (b, right.id))
    )
    changes: list[Json] = [
        {"identity": key[0], "id": key[1], "before": old.get(key), "after": new.get(key)}
        for key in sorted(old.keys() | new.keys())
        if old.get(key) != new.get(key)
    ]
    result: dict[str, Json] = {
        "schema": COMPARE_SCHEMA,
        "basis": "authored",
        "journeySha256": journey.journey.digest(),
        "revision": journey.journey.revision.to_json(),
        "before": {"pathId": a.path.id, "scenario": left.to_json(), "essentialCoverage": _coverage(journey, a), "accessAlternatives": a.path.modes},
        "after": {"pathId": b.path.id, "scenario": right.to_json(), "essentialCoverage": _coverage(journey, b), "accessAlternatives": b.path.modes},
        "beatChanges": changes,
        "dimensionalComparison": dimensional,
    }
    journey.current()
    return result
