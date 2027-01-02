"""Resolve a journey against a current frozen Experience Graph and score."""

from collections.abc import Callable, Mapping
from dataclasses import dataclass
from fractions import Fraction
from itertools import pairwise
from math import dist
from typing import Any

from ...canonical import Json, digest_of
from ...dimensions.projection.route import Branch
from ...dimensions.schema.frames import between_clocks, carry, place
from ...dimensions.schema.model import GRAPH_CONTRACT, Dimensions
from ...dimensions.schema.number import WHOLE
from ...dimensions.timeline.clock import TICKS
from ...dimensions.timeline.score import Timeline
from ...errors import Refusal, need
from ..schema import AffectTarget
from .contract import Beat, CueLink, Journey, Path, Revision, Scenario, Target, parse

MAX_GRAPH_ITEMS = 30_000
MAX_REPLAY = 8 * 60 * 60 * TICKS
type Authorize = Callable[[Revision, str], bool]
type ResolveTarget = Callable[[Revision, Target], AffectTarget | None]


@dataclass(frozen=True, slots=True)
class Context:
    """Independent, authorized inputs from Product and its timeline adapter."""

    project: str
    graph: Mapping[str, Any]
    dimensions: Dimensions
    timeline: Timeline
    wall_clock: str
    wall_end: int
    route_frames: Mapping[str, str]
    authorize: Authorize
    target: ResolveTarget


@dataclass(frozen=True, slots=True)
class Coordinate:
    status: str
    frame: str | None
    axes: tuple[tuple[str, Fraction], ...] = ()

    def to_json(self) -> dict[str, Json]:
        return {"status": self.status, "frameId": self.frame, "axes": {axis: str(value) for axis, value in self.axes}}


@dataclass(frozen=True, slots=True)
class Intent:
    target: Target
    record: AffectTarget | None


@dataclass(frozen=True, slots=True)
class BoundBeat:
    beat: Beat
    native_zone: str
    station: Coordinate
    route_segment: tuple[Fraction, Fraction] | None
    plan: Coordinate
    world: Coordinate
    cues: tuple[tuple[CueLink, str], ...]
    intents: tuple[Intent, ...]


@dataclass(frozen=True, slots=True)
class BoundPath:
    path: Path
    beats: tuple[BoundBeat, ...]


@dataclass(frozen=True, slots=True)
class BoundJourney:
    journey: Journey
    timeline: Timeline
    paths: tuple[BoundPath, ...]
    authorize: Authorize
    resolve_target: ResolveTarget

    def current(self) -> None:
        need(self.authorize(self.journey.revision, self.journey.digest()) is True, "JOURNEY_RIGHTS", "the authorized journey is no longer current")
        for path in self.paths:
            for beat in path.beats:
                for intent in beat.intents:
                    if intent.record is not None:
                        need(
                            self.resolve_target(self.journey.revision, intent.target) == intent.record,
                            "JOURNEY_RIGHTS",
                            "an authored target is no longer authorized",
                        )

    def selection(self, path_id: str, scenario_id: str) -> BoundPath:
        self.current()
        for path in self.paths:
            if path.path.id == path_id and scenario_id in path.path.scenarios:
                return path
        raise Refusal("JOURNEY_SCENARIO", "the path is not authored for this scenario")


class _Graph:
    """Lookup tables over one immutable projection, retaining its original identity."""

    def __init__(self, scope: Revision, raw: Mapping[str, Any]) -> None:
        self.scope = scope
        entities, edges = raw.get("entities"), raw.get("edges")
        if not isinstance(entities, list) or not isinstance(edges, list):
            raise Refusal("JOURNEY_GRAPH", "missing graph records")
        need(len(entities) + len(edges) <= MAX_GRAPH_ITEMS, "JOURNEY_LIMIT", "too many graph records")
        self.entities: dict[str, Mapping[str, Any]] = {}
        self.links: dict[tuple[str, str], set[str]] = {}
        self.by_native: dict[tuple[str, str], str] = {}
        for node in entities:
            if not isinstance(node, dict) or not isinstance(node.get("ref"), str):
                raise Refusal("JOURNEY_GRAPH", "invalid graph entity")
            ref = node["ref"]
            need(ref not in self.entities, "JOURNEY_GRAPH", "ambiguous graph entity")
            self.entities[ref] = node
            kind, key = node.get("kind"), node.get("nativeKey")
            if isinstance(kind, str) and isinstance(key, str):
                need((kind, key) not in self.by_native, "JOURNEY_GRAPH", "ambiguous native identity")
                self.by_native[kind, key] = ref
        for edge in edges:
            if not isinstance(edge, dict) or not all(isinstance(edge.get(k), str) for k in ("kind", "from", "to")):
                raise Refusal("JOURNEY_GRAPH", "invalid graph edge")
            if edge.get("status") == "valid" and edge.get("revision") == scope.number:
                self.links.setdefault((edge["kind"], edge["from"]), set()).add(edge["to"])

    def node(self, ref: str, kind: str) -> Mapping[str, Any]:
        node = self.entities.get(ref)
        if node is None:
            raise Refusal("JOURNEY_REFERENCE", "a named graph entity is absent or withheld")
        scope = self.scope
        grant = node.get("grant")
        need(
            (node.get("projectId"), node.get("sceneId"), node.get("revision"), node.get("kind"), node.get("status"))
            == (scope.project, scope.scene, scope.number, kind, "valid")
            and isinstance(grant, dict)
            and grant.get("status") == "granted"
            and isinstance(node.get("nativeKey"), str)
            and isinstance(node.get("properties"), dict),
            "JOURNEY_REFERENCE",
            "a named graph entity has the wrong kind, revision, or rights",
        )
        return node

    def native(self, kind: str, native_id: str) -> Mapping[str, Any]:
        return self.node(self.by_native.get((kind, native_id), ""), kind)

    def linked(self, edge: str, start: str, end: str) -> None:
        need(end in self.links.get((edge, start), ()), "JOURNEY_REFERENCE", "a required graph relationship is absent")

    def single(self, edge: str, start: str, expected: str) -> None:
        need(self.links.get((edge, start)) == {expected}, "JOURNEY_REFERENCE", "a graph relationship is missing or ambiguous")


def _scope(journey: Journey, context: Context) -> _Graph:
    r, s, d, g = journey.revision, journey.score, context.dimensions, context.graph
    need(
        (context.project, d.project, d.scene, d.revision, d.take, d.graph, d.policy, d.digest())
        == (r.project, r.project, r.scene, r.number, r.take, r.graph_digest, r.policy, r.dimensions_digest),
        "JOURNEY_REVISION",
        "the journey belongs to another dimensional projection",
    )
    need(
        (g.get("contract"), g.get("projectId"), g.get("sceneId"), g.get("revision"), g.get("takeId"), g.get("sceneDigest"), g.get("digest"))
        == (GRAPH_CONTRACT, r.project, r.scene, r.number, r.take, r.take_digest, r.graph_digest)
        and digest_of({key: value for key, value in g.items() if key != "digest"}) == r.graph_digest,
        "JOURNEY_REVISION",
        "the frozen graph or take changed",
    )
    clock = d.clocks.get(s.clock)
    need(
        s.digest == context.timeline.digest
        and s.clock == context.wall_clock
        and s.end == context.wall_end
        and 0 < s.end <= MAX_REPLAY
        and clock is not None
        and clock.unit == "tick"
        and clock.per_second == TICKS
        and clock.event is None,
        "JOURNEY_TIME",
        "the timeline, wall clock or rehearsal horizon differs",
    )
    graph = _Graph(r, g)
    scene = graph.native("scene", r.scene)
    take = graph.native("take", r.take)
    graph.linked("frozen-as", scene["ref"], take["ref"])
    need(take["properties"].get("snapshotDigest") == r.take_digest, "JOURNEY_REVISION", "take entity names another snapshot")
    authored = graph.node(s.ref, "score")["properties"]
    duration, rate = authored.get("durationTicks"), authored.get("ticksPerSecond")
    need(
        type(duration) is int and type(rate) is int and rate > 0 and Fraction(duration * TICKS, rate) == context.timeline.duration,
        "JOURNEY_TIME",
        "the normalized score has another duration or time base",
    )
    return graph


def _scenario(scene: Scenario, d: Dimensions) -> None:
    variant = d.variants.get(scene.variant)
    if variant is None or variant.status != "known":
        raise Refusal("JOURNEY_SCENARIO", "the selected variant is not available")
    if variant.bounds is None:
        need(scene.unit is None and scene.value in variant.choices, "JOURNEY_SCENARIO", "unknown authored variant choice")
    else:
        unit, low, high = variant.bounds
        need(
            scene.unit == unit
            and isinstance(scene.value, Fraction)
            and low <= scene.value <= high
            and (unit not in WHOLE or scene.value.denominator == 1),
            "JOURNEY_SCENARIO",
            "the authored variant value is outside its unit or bounds",
        )


def _coordinate(d: Dimensions, refs: tuple[str, ...], beat: Beat, kind: str, clock: str, *, subject: str | None = None) -> Coordinate:
    if not refs:
        return Coordinate("unavailable", None)
    if not all(name in d.claims for name in refs):
        raise Refusal("JOURNEY_COORDINATE", "a dimensional claim is absent")
    resolved = place(d, refs)
    frame = d.frames[resolved.frame]
    need(
        resolved.subject == (subject or beat.stop) and frame.kind == kind and resolved.clock is None and not resolved.scenario,
        "JOURNEY_COORDINATE",
        "claim axes are not the requested coordinate of this station",
    )
    values: dict[str, Fraction] = {}
    states = []
    for name in refs:
        claim = d.claims[name]
        states.append(claim.status)
        if claim.valid is not None:
            on, low, high = claim.valid
            begins = between_clocks(d, Fraction(beat.window.start), clock, on)
            ends = between_clocks(d, Fraction(beat.window.end), clock, on)
            need(low <= begins and (high is None or ends <= high), "JOURNEY_COORDINATE", "a coordinate does not cover this beat")
        if isinstance(claim.value, Fraction):
            values[claim.axis] = claim.value
    if "withheld" in states or frame.status == "withheld":
        return Coordinate("withheld", frame.id)
    if resolved.open or frame.status != "known":
        return Coordinate("unavailable", frame.id)
    need(len(values) == len(frame.axes), "JOURNEY_COORDINATE", "a metric coordinate needs all its axes")
    return Coordinate("assumed" if "assumed" in states else "known", frame.id, tuple((axis, values[axis]) for axis in frame.axes))


def _metric_route(route: Mapping[str, Any], frame: str) -> Branch:
    points = route["properties"].get("points")
    need(
        isinstance(points, list) and 2 <= len(points) <= 200 and route.get("frame") == "scene-floor",
        "JOURNEY_COORDINATE",
        "the route has no metric floor projection",
    )
    corners = tuple((float(x["x"]), float(x["z"])) for x in points)
    return Branch(str(route["nativeKey"]), frame, "scene-floor", corners, str(route["digest"]))


def _position(
    beat: Beat,
    context: Context,
    route: Mapping[str, Any],
    clock: str,
) -> tuple[Coordinate, Coordinate, Coordinate]:
    d = context.dimensions
    station = _coordinate(d, (beat.station_claim,) if beat.station_claim is not None else (), beat, "route", clock)
    plan = _coordinate(d, beat.plan_claims, beat, "plan", clock)
    world = _coordinate(d, beat.world_claims, beat, "world", clock)
    if station.frame is not None:
        need(station.frame == context.route_frames.get(route["ref"]), "JOURNEY_COORDINATE", "station frame is not bound to this route")
    if station.axes:
        branch = _metric_route(route, str(station.frame))
        along = float(station.axes[0][1])
        need(0 <= along <= branch.length + 1e-8, "JOURNEY_COORDINATE", "station lies outside its route")
        if station.status == plan.status == "known" and plan.frame is not None:
            floor = carry(d, dict(plan.axes), plan.frame, "scene-floor")
            expected, _, _ = branch.at(min(along, branch.length))
            need(
                dist(expected, (float(floor["x"]), float(floor["z"]))) <= 1e-8,
                "JOURNEY_COORDINATE",
                "plan coordinate disagrees with the route station",
            )
    if plan.status == world.status == "known" and plan.frame is not None and world.frame is not None:
        # Exact projection requires the registered world point to lie on that plan.
        need(
            carry(d, dict(world.axes), world.frame, plan.frame) == dict(plan.axes),
            "JOURNEY_COORDINATE",
            "the registered plan and world coordinates disagree",
        )
    return station, plan, world


def _segment(
    beat: Beat,
    context: Context,
    route: Mapping[str, Any],
    clock: str,
    *,
    graph: _Graph,
    station: Coordinate,
) -> tuple[Fraction, Fraction] | None:
    if not beat.route_span:
        return None
    coordinates = []
    d = context.dimensions
    frame = context.route_frames.get(route["ref"])
    for name in beat.route_span:
        claim = d.claims.get(name)
        if claim is None:
            raise Refusal("JOURNEY_COORDINATE", "a route endpoint claim is absent")
        graph.node(claim.graph_ref, "stop")
        graph.linked("visits", route["ref"], claim.graph_ref)
        coord = _coordinate(d, (name,), beat, "route", clock, subject=claim.graph_ref)
        need(coord.frame is not None and coord.frame == frame, "JOURNEY_COORDINATE", "endpoint lies on another route")
        coordinates.append(coord)
    if any(not item.axes for item in coordinates):
        return None
    start, end = (item.axes[0][1] for item in coordinates)
    branch = _metric_route(route, str(frame))
    need(
        0 <= start < end and float(end) <= branch.length + 1e-8 and (not station.axes or start <= station.axes[0][1] <= end),
        "JOURNEY_COORDINATE",
        "segment is reversed, outside the route or excludes its anchor",
    )
    return start, end


def _cue(link: CueLink, beat: Beat, journey: Journey, graph: _Graph, line: Timeline) -> tuple[CueLink, str]:
    entity = graph.node(link.ref, "cue")
    id = entity["nativeKey"]
    cue = line.cues.get(id)
    if cue is None:
        raise Refusal("JOURNEY_CUE", "authored cue is absent from the normalized score")
    p = entity["properties"]
    trigger = p.get("trigger")
    at, rate = p.get("at"), graph.node(journey.score.ref, "score")["properties"]["ticksPerSecond"]
    need(
        isinstance(trigger, dict)
        and (trigger.get("type"), p.get("order")) == (cue.trigger, cue.order)
        and ((at is None and cue.at == 0) or (type(at) is int and Fraction(at * TICKS, rate) == cue.at)),
        "JOURNEY_CUE",
        "authored cue differs from the frozen score",
    )
    graph.single("in-score", link.ref, journey.score.ref)
    stops = graph.links.get(("at-stop", link.ref))
    need(stops is None or stops == {beat.stop}, "JOURNEY_REFERENCE", "cue is attached to a different authored stop")
    if cue.trigger == "zone-entry":
        zone = graph.native("zone", cue.of)
        graph.single("triggered-by-entry", link.ref, zone["ref"])
        need(zone["ref"] == beat.zone, "JOURNEY_REFERENCE", "entry cue belongs to a different zone")
    need(beat.window.start <= link.window.start < link.window.end <= beat.window.end, "JOURNEY_TIME", "cue window is outside the beat")
    if link.track is None:
        need(
            link.channel == "interaction" and cue.trigger in ("manual", "zone-entry"), "JOURNEY_CUE", "a media or lighting cue requires a bound track"
        )
    else:
        track = graph.node(link.track, "track")
        graph.linked("changes", link.ref, link.track)
        authored_track = line.tracks.get(track["nativeKey"])
        if authored_track is None:
            raise Refusal("JOURNEY_CUE", "a referenced track is absent from the normalized score")
        target = track["properties"].get("target")
        kind = authored_track.kind
        need(
            target == {"kind": kind, "id": authored_track.target}
            and track["properties"].get("param") == authored_track.param
            and any(change.track == track["nativeKey"] for change in cue.changes),
            "JOURNEY_CUE",
            "the track differs from the frozen score or is not changed by this cue",
        )
        wanted = {"light": ("light",), "audio": ("media",), "video": ("media",), "interaction": ("object", "zone", "stop")}
        need(kind in wanted[link.channel], "JOURNEY_CUE", "the track kind cannot carry this authored channel")
        target_kind = "asset" if kind == "media" else "object" if kind == "light" else kind
        destination = graph.native(target_kind, authored_track.target)
        graph.single("targets", link.track, destination["ref"])
    return link, id


def _intent(
    target: Target,
    beat: Beat,
    journey: Journey,
    path: Path,
    scenario: Scenario,
    *,
    graph: _Graph,
    context: Context,
) -> Intent:
    need(target.scenario in path.scenarios, "JOURNEY_SCENARIO", "target is not part of this path's scenarios")
    record = context.target(journey.revision, target)
    if record is None:
        return Intent(target, None)
    need(
        isinstance(record, AffectTarget) and (record.id, record.digest()) == (target.id, target.digest),
        "JOURNEY_INTENT",
        "the resolved target differs from the authored reference",
    )
    x, r, s = record.exposure, journey.revision, journey.score
    need(
        (x.project_id, x.scene_id, x.revision, x.take_id, x.take_sha256, x.graph_sha256, x.policy_sha256)
        == (r.project, r.scene, r.number, r.take, r.take_digest, r.graph_digest, r.policy)
        and (x.clock_id, x.start, x.end) == (s.clock, Fraction(beat.window.start), Fraction(beat.window.end))
        and (x.route_id, x.station_id, x.room_id)
        == (graph.node(path.route, "route")["nativeKey"], graph.node(beat.stop, "stop")["nativeKey"], graph.node(beat.zone, "zone")["nativeKey"])
        and (x.scenario_id, x.variant_id, x.variant_value, x.variant_unit, x.modality)
        == (scenario.id, scenario.variant, scenario.value, scenario.unit, scenario.modality),
        "JOURNEY_INTENT",
        "the target belongs to another exposure",
    )
    return Intent(target, record)


def _path(journey: Journey, path: Path, scenarios: Mapping[str, Scenario], graph: _Graph, context: Context) -> BoundPath:
    need(set(path.scenarios) <= scenarios.keys(), "JOURNEY_SCENARIO", "a path names an unknown scenario")
    need(path.beats[0].phase == "entry" and path.beats[-1].phase == "exit", "JOURNEY_PATH", "each path needs authored entry and exit")
    keys = [b.key for b in path.beats if b.key is not None]
    need(len(set(keys)) == len(keys) and set(keys) <= set(journey.essential), "JOURNEY_PATH", "unknown or repeated essential beat")
    route = graph.node(path.route, "route")
    previous = (-1, -1)
    result = []
    for beat in path.beats:
        stop = graph.node(beat.stop, "stop")
        zone = graph.node(beat.zone, "zone")
        graph.linked("visits", path.route, beat.stop)
        graph.single("in-zone", beat.stop, zone["ref"])
        order = stop["properties"].get("order")
        need(
            type(order) is int and order >= previous[0] and beat.window.start >= previous[1] and beat.window.end <= journey.score.end,
            "JOURNEY_PATH",
            "route progression or time runs backwards or outside the rehearsal",
        )
        previous = (order, beat.window.start)
        for ref in beat.objects:
            graph.node(ref, "object")
        station, plan, world = _position(beat, context, route, journey.score.clock)
        segment = _segment(beat, context, route, journey.score.clock, graph=graph, station=station)
        cues = tuple(_cue(cue, beat, journey, graph, context.timeline) for cue in beat.cues)
        need(all(t.scenario in path.scenarios for t in beat.targets), "JOURNEY_SCENARIO", "target scenario is outside this path")
        intents = tuple(_intent(t, beat, journey, path, scenarios[t.scenario], graph=graph, context=context) for t in beat.targets)
        result.append(BoundBeat(beat, zone["nativeKey"], station, segment, plan, world, cues, intents))
    distances = [b.station.axes[0][1] for b in result if b.station.axes]
    need(all(a <= b for a, b in pairwise(distances)), "JOURNEY_COORDINATE", "known route stations run backwards")
    return BoundPath(path, tuple(result))


def _branches(paths: tuple[BoundPath, ...]) -> None:
    indexed = {path.path.id: {b.beat.id: b.beat for b in path.beats} for path in paths}
    parents = {path.path.id: path.path.branch.path for path in paths if path.path.branch is not None}
    for path in paths:
        branch = path.path.branch
        if branch is None:
            continue
        left = indexed.get(branch.path, {}).get(branch.decision)
        right = indexed[path.path.id].get(branch.continuation)
        need(
            left is not None and right is not None and left.zone == right.zone, "JOURNEY_BRANCH", "a branch needs two authored beats in the same room"
        )
        current, visited = path.path.id, set()
        while current in parents:
            need(current not in visited, "JOURNEY_BRANCH", "cyclic branch ancestry")
            visited.add(current)
            current = parents[current]


def bind_journey(raw: bytes | str, context: Context) -> BoundJourney:
    """Validate a candidate using current read authority and canonical revision inputs."""
    journey = parse(raw)
    graph = _scope(journey, context)
    need(context.authorize(journey.revision, journey.digest()) is True, "JOURNEY_RIGHTS", "the journey is outside current authority")
    scenarios = {scene.id: scene for scene in journey.scenarios}
    for scene in scenarios.values():
        _scenario(scene, context.dimensions)
    paths = tuple(_path(journey, path, scenarios, graph, context) for path in journey.paths)
    _branches(paths)
    bound = BoundJourney(journey, context.timeline, paths, context.authorize, context.target)
    bound.current()
    return bound
