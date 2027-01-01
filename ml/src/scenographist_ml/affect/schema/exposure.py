"""Bind affect interpretation to an already authorized, disposable Experience Graph."""

from collections.abc import Mapping
from dataclasses import dataclass
from fractions import Fraction
from typing import Any

from ...canonical import Json, digest_of, parse_json
from ...dimensions.schema.model import GRAPH_CONTRACT, Dimensions
from ...dimensions.schema.number import WHOLE, number
from ...errors import need
from .wire import HEX, MAX_BYTES, choice, fields, integer, optional_digest, text, token

EXPOSURE_SCHEMA = "scenographist-model.affect-exposure/v1"
MODALITIES = ("physical", "render", "desktop", "VR", "AR")


@dataclass(frozen=True, slots=True)
class InstrumentRef:
    id: str
    version: str
    sha256: str

    def to_json(self) -> dict[str, Json]:
        return {"id": self.id, "version": self.version, "sha256": self.sha256}


@dataclass(frozen=True, slots=True)
class ExposureContext:
    project_id: str
    scene_id: str
    revision: int
    take_id: str
    take_sha256: str
    graph_sha256: str
    route_id: str
    station_id: str
    room_id: str
    clock_id: str
    start: Fraction
    end: Fraction
    scenario_id: str
    variant_id: str
    variant_value: str | Fraction
    variant_unit: str | None
    modality: str
    render_profile: str | None
    device_profile: str | None
    audio_profile: str | None
    instrument: InstrumentRef
    policy_sha256: str

    def to_json(self) -> dict[str, Json]:
        return {
            "schema": EXPOSURE_SCHEMA,
            "projectId": self.project_id, "sceneId": self.scene_id, "revision": self.revision,
            "takeId": self.take_id, "takeSha256": self.take_sha256, "graphSha256": self.graph_sha256,
            "routeId": self.route_id, "stationId": self.station_id, "roomId": self.room_id,
            "clock": {"id": self.clock_id, "start": str(self.start), "end": str(self.end)},
            "scenario": {"id": self.scenario_id, "variantId": self.variant_id, "value": str(self.variant_value), "unit": self.variant_unit},
            "modality": self.modality,
            "profiles": {"render": self.render_profile, "device": self.device_profile, "audio": self.audio_profile},
            "instrument": self.instrument.to_json(), "policySha256": self.policy_sha256,
        }  # fmt: skip

    def digest(self) -> str:
        return digest_of(self.to_json())


def _exposure(value: object) -> ExposureContext:
    data = fields(
        value,
        "schema projectId sceneId revision takeId takeSha256 graphSha256 routeId stationId roomId "
        "clock scenario modality profiles instrument policySha256",
    )
    need(data["schema"] == EXPOSURE_SCHEMA, "AFFECT_VERSION", "unsupported exposure version")
    clock = fields(data["clock"], "id start end")
    start, end = number(clock["start"]), number(clock["end"])
    need(0 <= start < end, "AFFECT_CLOCK", "expected a nonempty half-open interval")
    scenario = fields(data["scenario"], "id variantId value unit")
    unit = None if scenario["unit"] is None else token(scenario["unit"])
    profiles = fields(data["profiles"], "render device audio")
    render, device, audio = (optional_digest(profiles[key]) for key in ("render", "device", "audio"))
    modality = choice(data["modality"], MODALITIES)
    need(modality not in ("render", "desktop") or render is not None, "AFFECT_PRESENTATION", "a rendered presentation needs a render profile")
    need(modality not in ("VR", "AR") or device is not None, "AFFECT_PRESENTATION", "an XR presentation needs a device profile")
    need(modality != "physical" or render is None, "AFFECT_PRESENTATION", "physical exposure has no render profile")
    instrument = fields(data["instrument"], "id version sha256")
    return ExposureContext(
        token(data["projectId"]), token(data["sceneId"]), integer(data["revision"]), token(data["takeId"]), token(data["takeSha256"], HEX),
        token(data["graphSha256"], HEX), token(data["routeId"]), token(data["stationId"]), token(data["roomId"]), token(clock["id"]), start, end,
        token(scenario["id"]), token(scenario["variantId"]), text(scenario["value"]) if unit is None else number(scenario["value"]), unit, modality,
        render, device, audio, InstrumentRef(token(instrument["id"]), token(instrument["version"]), token(instrument["sha256"], HEX)),
        token(data["policySha256"], HEX),
    )  # fmt: skip


def read_exposure(raw: bytes | str) -> ExposureContext:
    """Read wire shape. Use bind_exposure before treating it as an authorized exposure."""
    return _exposure(parse_json(raw, MAX_BYTES))


@dataclass(frozen=True, slots=True)
class ExposureBinding:
    """Opened by the trusted caller from its selected presentation and authorized projection."""

    context: ExposureContext


def _entity(graph: Mapping[str, Any], ctx: ExposureContext, kind: str, native_id: str) -> Mapping[str, Any]:
    picked: list[Mapping[str, Any]] = [item for item in graph["entities"] if (item.get("kind"), item.get("nativeKey")) == (kind, native_id)]
    need(len(picked) == 1, "AFFECT_COORDINATE", "an exposure entity is absent or ambiguous")
    item = picked[0]
    need(
        (item.get("projectId"), item.get("sceneId"), item.get("revision")) == (ctx.project_id, ctx.scene_id, ctx.revision)
        and item.get("status") == "valid"
        and item.get("grant", {}).get("status") == "granted",
        "AFFECT_COORDINATE",
        "an exposure entity is stale, unresolved or withheld",
    )
    return item


def _edge(graph: Mapping[str, Any], ctx: ExposureContext, kind: str, start: str, end: str) -> None:
    matches = sum(
        (edge.get("kind"), edge.get("from"), edge.get("to"), edge.get("revision"), edge.get("status")) == (kind, start, end, ctx.revision, "valid")
        for edge in graph["edges"]
    )
    need(matches == 1, "AFFECT_COORDINATE", "the expected graph link is absent or ambiguous")


def bind_exposure(
    context: ExposureContext,
    *,
    project_id: str,
    dimensions: Dimensions,
    graph: Mapping[str, Any],
    clock_end: Fraction,
) -> ExposureBinding:
    """Check a caller-selected presentation against its trusted graph and dimensional projection.

    The authenticated caller supplies the graph under current policy, independently selected context,
    and exact end of that presentation's named clock. A caller must not derive these from an incoming rating.
    """
    ctx = _exposure(context.to_json())
    need(ctx.project_id == project_id == dimensions.project == graph.get("projectId"), "AFFECT_SCOPE", "another project")
    need(ctx.scene_id == dimensions.scene == graph.get("sceneId"), "AFFECT_SCOPE", "another scene")
    need(
        ctx.revision == dimensions.revision == graph.get("revision")
        and ctx.take_id == dimensions.take == graph.get("takeId")
        and ctx.take_sha256 == graph.get("sceneDigest"),
        "AFFECT_REVISION",
        "another revision or frozen take",
    )
    need(
        graph.get("contract") == GRAPH_CONTRACT
        and ctx.graph_sha256 == dimensions.graph == graph.get("digest")
        and digest_of({key: value for key, value in graph.items() if key != "digest"}) == ctx.graph_sha256,
        "AFFECT_REVISION",
        "another Experience Graph",
    )
    need(ctx.policy_sha256 == dimensions.policy, "AFFECT_POLICY", "another evidence policy")
    scene = _entity(graph, ctx, "scene", ctx.scene_id)
    take = _entity(graph, ctx, "take", ctx.take_id)
    need(take.get("properties", {}).get("snapshotDigest") == ctx.take_sha256, "AFFECT_REVISION", "the take node names another snapshot")
    _edge(graph, ctx, "frozen-as", text(scene["ref"]), text(take["ref"]))
    route = _entity(graph, ctx, "route", ctx.route_id)
    station = _entity(graph, ctx, "stop", ctx.station_id)
    room = _entity(graph, ctx, "zone", ctx.room_id)
    _edge(graph, ctx, "visits", text(route["ref"]), text(station["ref"]))
    _edge(graph, ctx, "in-zone", text(station["ref"]), text(room["ref"]))
    clock = dimensions.clocks.get(ctx.clock_id)
    need(clock is not None and 0 <= ctx.start < ctx.end <= clock_end, "AFFECT_CLOCK", "the interval is outside the named clock")
    if clock is not None and clock.unit in WHOLE:
        need(ctx.start.denominator == ctx.end.denominator == 1, "AFFECT_CLOCK", "ticks and samples are whole")
    variant = dimensions.variants.get(ctx.variant_id)
    need(variant is not None and variant.status == "known", "AFFECT_SCENARIO", "the variant is unavailable")
    if variant is not None and variant.bounds is not None:
        unit, low, high = variant.bounds
        need(
            ctx.variant_unit == unit
            and isinstance(ctx.variant_value, Fraction)
            and low <= ctx.variant_value <= high
            and (unit not in WHOLE or ctx.variant_value.denominator == 1),
            "AFFECT_SCENARIO",
            "scenario parameter is outside its declared bounds",
        )
    elif variant is not None:
        need(ctx.variant_unit is None and ctx.variant_value in variant.choices, "AFFECT_SCENARIO", "unknown variant choice")
    return ExposureBinding(ctx)
