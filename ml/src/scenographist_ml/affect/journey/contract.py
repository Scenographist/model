"""An editable authored overlay. All spatial and playback identities are references."""

from dataclasses import dataclass
from fractions import Fraction
from typing import Any

from ...canonical import Json, digest_of, parse_json
from ...dimensions.schema.number import number
from ...errors import Refusal, need
from ..schema.exposure import MODALITIES
from ..schema.wire import HEX, choice, fields, integer, items, text, token

SCHEMA = "scenographist-model.affect-journey/v1"
MAX_BYTES = 192 * 1024
MAX_PATHS = 12
MAX_BEATS = 64
PHASES = ("entry", "anticipation", "threshold", "reveal", "exploration", "dwell", "climax", "quiet", "transition", "reflection", "exit")
CHANNELS = ("light", "audio", "video", "interaction")
ALTERNATIVES = ("step-free", "quiet", "captions", "seated", "reduced-motion", "non-headset")


@dataclass(frozen=True, slots=True)
class Revision:
    project: str
    scene: str
    number: int
    take: str
    take_digest: str
    graph_digest: str
    dimensions_digest: str
    policy: str

    def to_json(self) -> dict[str, Json]:
        return {
            "projectId": self.project, "sceneId": self.scene, "revision": self.number, "takeId": self.take,
            "takeSha256": self.take_digest, "graphSha256": self.graph_digest,
            "dimensionsSha256": self.dimensions_digest, "policySha256": self.policy,
        }  # fmt: skip


@dataclass(frozen=True, slots=True)
class Score:
    ref: str
    digest: str
    clock: str
    end: int

    def to_json(self) -> dict[str, Json]:
        return {"ref": self.ref, "timelineSha256": self.digest, "clockId": self.clock, "end": self.end}


@dataclass(frozen=True, slots=True)
class Scenario:
    id: str
    variant: str
    value: str | Fraction
    unit: str | None
    modality: str

    def to_json(self) -> dict[str, Json]:
        return {"id": self.id, "variantId": self.variant, "value": str(self.value), "unit": self.unit, "modality": self.modality}


@dataclass(frozen=True, slots=True)
class Target:
    scenario: str
    id: str
    digest: str
    weight: Fraction
    priority: int
    certainty: str
    rationale: str

    def to_json(self) -> dict[str, Json]:
        return {
            "scenarioId": self.scenario, "recordId": self.id, "sha256": self.digest, "weight": str(self.weight), "priority": self.priority,
            "certainty": self.certainty, "rationale": self.rationale,
        }  # fmt: skip


@dataclass(frozen=True, slots=True)
class Window:
    start: int
    end: int

    def to_json(self) -> dict[str, Json]:
        return {"start": self.start, "end": self.end}

    def contains(self, tick: int) -> bool:
        return self.start <= tick < self.end


@dataclass(frozen=True, slots=True)
class CueLink:
    ref: str
    channel: str
    track: str | None
    window: Window
    essential: bool

    def to_json(self) -> dict[str, Json]:
        return {"ref": self.ref, "channel": self.channel, "trackRef": self.track, "window": self.window.to_json(), "essential": self.essential}


@dataclass(frozen=True, slots=True)
class Beat:
    id: str
    phase: str
    key: str | None
    stop: str
    zone: str
    window: Window
    station_claim: str | None
    route_span: tuple[str, ...]
    plan_claims: tuple[str, ...]
    world_claims: tuple[str, ...]
    objects: tuple[str, ...]
    cues: tuple[CueLink, ...]
    targets: tuple[Target, ...]

    def to_json(self) -> dict[str, Json]:
        return {
            "id": self.id, "phase": self.phase, "essentialId": self.key, "stopRef": self.stop, "zoneRef": self.zone,
            "window": self.window.to_json(), "stationClaim": self.station_claim, "routeSpanClaims": self.route_span,
            "planClaims": self.plan_claims, "worldClaims": self.world_claims,
            "objectRefs": self.objects, "cues": [cue.to_json() for cue in self.cues], "targets": [target.to_json() for target in self.targets],
        }  # fmt: skip


@dataclass(frozen=True, slots=True)
class BranchPoint:
    path: str
    decision: str
    continuation: str

    def to_json(self) -> dict[str, Json]:
        return {"pathId": self.path, "decisionBeatId": self.decision, "continuationBeatId": self.continuation}


@dataclass(frozen=True, slots=True)
class Path:
    id: str
    route: str
    modes: tuple[str, ...]
    scenarios: tuple[str, ...]
    branch: BranchPoint | None
    beats: tuple[Beat, ...]

    def to_json(self) -> dict[str, Json]:
        return {
            "id": self.id, "routeRef": self.route, "accessAlternatives": self.modes, "scenarioIds": self.scenarios,
            "branch": self.branch.to_json() if self.branch is not None else None, "beats": [beat.to_json() for beat in self.beats],
        }  # fmt: skip


@dataclass(frozen=True, slots=True)
class Journey:
    id: str
    revision: Revision
    score: Score
    scenarios: tuple[Scenario, ...]
    essential: tuple[str, ...]
    paths: tuple[Path, ...]

    def to_json(self) -> dict[str, Json]:
        return {
            "schema": SCHEMA, "id": self.id, "revision": self.revision.to_json(), "score": self.score.to_json(), "essentialIds": self.essential,
            "scenarios": [scenario.to_json() for scenario in self.scenarios], "paths": [path.to_json() for path in self.paths],
        }  # fmt: skip

    def digest(self) -> str:
        return digest_of(self.to_json())


def ref(value: object) -> str:
    return text(value, 512)


def _optional(value: object) -> str | None:
    return None if value is None else token(value)


def _distinct(values: tuple[str, ...]) -> tuple[str, ...]:
    need(len(set(values)) == len(values), "JOURNEY_DUPLICATE", "a reference occurs twice in one list")
    return values


def _window(raw: object) -> Window:
    d = fields(raw, "start end")
    start, end = integer(d["start"]), integer(d["end"], 1)
    need(start < end, "JOURNEY_TIME", "a window is nonempty and half-open")
    return Window(start, end)


def _revision(raw: object) -> Revision:
    d = fields(raw, "projectId sceneId revision takeId takeSha256 graphSha256 dimensionsSha256 policySha256")
    return Revision(
        token(d["projectId"]), token(d["sceneId"]), integer(d["revision"]), token(d["takeId"]),
        token(d["takeSha256"], HEX), token(d["graphSha256"], HEX), token(d["dimensionsSha256"], HEX), token(d["policySha256"], HEX),
    )  # fmt: skip


def _score(raw: object) -> Score:
    d = fields(raw, "ref timelineSha256 clockId end")
    return Score(ref(d["ref"]), token(d["timelineSha256"], HEX), token(d["clockId"]), integer(d["end"], 1))


def _scenario(raw: object) -> Scenario:
    d = fields(raw, "id variantId value unit modality")
    unit = _optional(d["unit"])
    return Scenario(token(d["id"]), token(d["variantId"]), text(d["value"]) if unit is None else number(d["value"]), unit,
                    choice(d["modality"], MODALITIES))  # fmt: skip


def _target(raw: object) -> Target:
    d = fields(raw, "scenarioId recordId sha256 weight priority certainty rationale")
    weight, priority = number(d["weight"]), integer(d["priority"], 1)
    need(0 <= weight <= 1 and priority <= 5, "JOURNEY_INTENT", "weight is in [0,1] and priority is 1 through 5")
    return Target(token(d["scenarioId"]), token(d["recordId"]), token(d["sha256"], HEX), weight, priority,
                  choice(d["certainty"], ("tentative", "specified", "unspecified")), text(d["rationale"], 512))  # fmt: skip


def _cue(raw: object) -> CueLink:
    d = fields(raw, "ref channel trackRef window essential")
    need(type(d["essential"]) is bool, "JOURNEY_CUE", "essential status must be explicit")
    return CueLink(ref(d["ref"]), choice(d["channel"], CHANNELS), None if d["trackRef"] is None else ref(d["trackRef"]),
                   _window(d["window"]), d["essential"])  # fmt: skip


def _beat(raw: object) -> Beat:
    d = fields(raw, "id phase essentialId stopRef zoneRef window stationClaim routeSpanClaims planClaims worldClaims objectRefs cues targets")
    span = _distinct(tuple(ref(v) for v in items(d["routeSpanClaims"], 0, 2)))
    need(len(span) in (0, 2), "JOURNEY_COORDINATE", "a route span needs two endpoints")
    plan = _distinct(tuple(ref(v) for v in items(d["planClaims"], 0, 2)))
    world = _distinct(tuple(ref(v) for v in items(d["worldClaims"], 0, 3)))
    need(len(plan) in (0, 2) and len(world) in (0, 3), "JOURNEY_COORDINATE", "a complete place or explicit absence is required")
    cues = tuple(_cue(v) for v in items(d["cues"], 0, 16))
    targets = tuple(_target(v) for v in items(d["targets"], 0, 16))
    need(len({(v.ref, v.channel, v.track) for v in cues}) == len(cues), "JOURNEY_DUPLICATE", "duplicate cue link")
    need(len({(v.scenario, v.id) for v in targets}) == len(targets), "JOURNEY_DUPLICATE", "duplicate target link")
    return Beat(
        token(d["id"]),
        choice(d["phase"], PHASES),
        _optional(d["essentialId"]),
        ref(d["stopRef"]),
        ref(d["zoneRef"]),
        _window(d["window"]),
        None if d["stationClaim"] is None else ref(d["stationClaim"]),
        span,
        plan,
        world,
        _distinct(tuple(ref(v) for v in items(d["objectRefs"], 0, 24))),
        cues,
        targets,
    )


def _branch(raw: object) -> BranchPoint | None:
    if raw is None:
        return None
    d = fields(raw, "pathId decisionBeatId continuationBeatId")
    return BranchPoint(token(d["pathId"]), token(d["decisionBeatId"]), token(d["continuationBeatId"]))


def _path(raw: object) -> Path:
    d = fields(raw, "id routeRef accessAlternatives scenarioIds branch beats")
    modes = _distinct(tuple(choice(v, ALTERNATIVES) for v in items(d["accessAlternatives"], 0, len(ALTERNATIVES))))
    scenarios = _distinct(tuple(token(v) for v in items(d["scenarioIds"], 1, 16)))
    beats = tuple(_beat(v) for v in items(d["beats"], 2, MAX_BEATS))
    _distinct(tuple(beat.id for beat in beats))
    return Path(token(d["id"]), ref(d["routeRef"]), modes, scenarios, _branch(d["branch"]), beats)


def parse(raw: bytes | str) -> Journey:
    """Parse the closed format. Call bind_journey before using its references."""
    d: Any = fields(parse_json(raw, MAX_BYTES), "schema id revision score scenarios essentialIds paths")
    need(d["schema"] == SCHEMA, "JOURNEY_VERSION", "unsupported journey schema")
    paths = tuple(_path(v) for v in items(d["paths"], 1, MAX_PATHS))
    scenarios = tuple(_scenario(v) for v in items(d["scenarios"], 1, 16))
    _distinct(tuple(v.id for v in paths))
    _distinct(tuple(v.id for v in scenarios))
    essential = _distinct(tuple(token(v) for v in items(d["essentialIds"], 0, MAX_BEATS)))
    journey = Journey(token(d["id"]), _revision(d["revision"]), _score(d["score"]), scenarios, essential, paths)
    try:
        # Bound published JSON to inputs whose canonical UTF-8 bytes exist.
        journey.digest()
    except UnicodeEncodeError:
        raise Refusal("JOURNEY_SHAPE", "the journey is not canonical UTF-8") from None
    return journey
