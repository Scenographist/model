"""Rain Cabinet fixture, using Product graph bytes and independently specified exhibit coordinates."""

import json
from collections.abc import Callable
from fractions import Fraction
from pathlib import Path
from typing import Any

from scenographist_ml.affect.handoff import Caption, ExposureAt, Live, Scene, Sources, Viewer
from scenographist_ml.affect.handoff.contract import REQUEST
from scenographist_ml.affect.hypotheses import Context as ConceptContext
from scenographist_ml.affect.hypotheses import Presentation, Selection, Spatial
from scenographist_ml.affect.journey import Context, bind_journey
from scenographist_ml.affect.schema import AffectTarget, bind_exposure, read_exposure, read_record
from scenographist_ml.canonical import canonical, digest_of
from scenographist_ml.data.scene import read_scene
from scenographist_ml.data.schema import Task, Timing
from scenographist_ml.dimensions.schema.graph import FRAMES
from scenographist_ml.dimensions.schema.model import read as read_dimensions
from scenographist_ml.dimensions.timeline.clock import TICKS
from scenographist_ml.dimensions.timeline.score import read as read_timeline
from scenographist_ml.planner.baseline import revision_of
from scenographist_ml.planner.pipeline import Live as PlannerLive
from scenographist_ml.planner.pipeline import Outside, Request

ROOT = Path(__file__).resolve().parents[4] / "contracts/experience/affect/handoff"
BRIEF = json.loads((ROOT / "brief.v1.json").read_text())
PROJECT = "rain-cabinet-workspace-fixture"
STUDIO = Viewer("private-rain-cabinet", "synthetic-editor", PROJECT)
POLICY = digest_of("private-fixture-review")
SHOW = (("standard", "VR", -1, "wonder"), ("low-stimulation", "desktop", 3, "calm"))
PHASES = ("entry", "threshold", "reveal", "exit")
POSITIONS = (-7, -3, 2, 7)
PRESERVED_FRAMES = [frame for frame in FRAMES if isinstance(frame, dict) and frame["id"] in {"scene-world", "scene-floor"}]
INSTRUMENT: dict[str, Any] = {"id": "rain-cabinet-fixture", "version": "1", "sha256": digest_of("synthetic 1 to 5 valence")}
SCALE: dict[str, Any] = {"kind": "ordinal", "unit": "one", "lower": "1", "upper": "5", "step": "1", "polarity": "higher-more"}


def ref(kind: str, key: str) -> str:
    return f"{PROJECT}/rain-cabinet#{kind}:{key}"


def item_at(revision: int) -> dict[str, Any]:
    rows: list[dict[str, Any]] = json.loads((ROOT / "cabinet.v1.json").read_bytes())["snapshots"]
    return next(row for row in rows if row["graph"]["revision"] == revision)


def _claim(graph: dict[str, Any], node: dict[str, Any], frame: str, axes: dict[str, int]) -> list[dict[str, Any]]:
    source = {key: node["source"][key] for key in ("record", "id", "digest", "pointer")}
    return [
        {"id": f"{node['nativeKey']}:{frame}:{axis}", "graphRef": node["ref"], "revision": graph["revision"], "takeId": graph["takeId"],
         "frameId": frame, "axis": {"namespace": "space", "name": axis}, "status": "known", "value": str(value), "unit": "m",
         "authored": None, "readings": [], "valid": None, "uncertainty": {"kind": "exact", "value": None},
         "basis": "stated", "evidence": "stored", "method": None, "sources": [source], "rights": {"status": "granted", "policy": POLICY}}
        for axis, value in axes.items()
    ]  # fmt: skip


def build(revision: int, sources: Sources | None = None, *, current: Callable[[], bool] = lambda: True, standard_modality: str = "VR") -> Scene:
    item = item_at(revision)
    graph, timeline = item["graph"], read_timeline(item["timeline"])
    scoped = {
        "projectId": PROJECT,
        "sceneId": graph["sceneId"],
        "revision": revision,
        "takeId": graph["takeId"],
        "takeSha256": graph["sceneDigest"],
        "graphSha256": graph["digest"],
        "policySha256": POLICY,
    }
    frames = [*PRESERVED_FRAMES]
    variants = [
        {
            "id": "presentation",
            "name": "presentation",
            "choices": [show[0] for show in SHOW] + [show[0] + "-control" for show in SHOW],
            "bounds": None,
            "status": "known",
            "sources": [],
        }
    ]
    claims: list[dict[str, Any]] = []
    paths = []
    scenarios = []
    exposures = []
    records: dict[str, AffectTarget] = {}
    pending = []
    for path, default_modality, z, term in SHOW:
        modality = standard_modality if path == "standard" else default_modality
        frame = "route-" + path
        frames.append({"id": frame, "kind": "route", "axes": ["s"], "parent": None, "toParent": None, "status": "known", "sources": []})
        variant = {"id": path, "variantId": "presentation", "value": path, "unit": None}
        scenarios.append({**variant, "modality": modality})
        rows = []
        for i, (x, phase) in enumerate(zip(POSITIONS, PHASES, strict=True)):
            where = {"start": i * 3 * TICKS, "end": (i + 1) * 3 * TICKS}
            stop, zone = f"{path}-stop{i}", "zone-a" if x < 0 else "zone-b"
            node = next(n for n in graph["entities"] if n["ref"] == ref("stop", stop))
            station = _claim(graph, node, frame, {"s": x + 7})
            plan = _claim(graph, node, "scene-floor", {"x": x, "z": z})
            world = _claim(graph, node, "scene-world", {"x": x, "y": 0, "z": z})
            claims.extend((*station, *plan, *world))
            cues: list[dict[str, Any]] = []
            targets: list[dict[str, Any]] = []
            if i == 2:
                for name, channel, track in (("prism-reveal", "light", "prism-wash"), ("air-on", "audio", "air-gain")):
                    if channel == "audio" and path != "standard":
                        continue
                    cues.append(
                        {
                            "ref": ref("cue", name),
                            "channel": channel,
                            "trackRef": ref("track", track),
                            "window": where,
                            "essential": channel == "light",
                        }
                    )
                raw = {
                    "schema": "scenographist-model.affect-exposure/v1",
                    **scoped,
                    "routeId": path,
                    "stationId": stop,
                    "roomId": zone,
                    "clock": {"id": "wall", **{k: str(v) for k, v in where.items()}},
                    "scenario": variant,
                    "modality": modality,
                    "profiles": {
                        "render": digest_of(modality),
                        "device": digest_of("simulated device") if modality == "VR" else None,
                        "audio": digest_of("fixture-air") if path == "standard" else None,
                    },
                    "instrument": INSTRUMENT,
                }
                exposure = read_exposure(canonical(raw))
                exposures.append(ExposureAt(path, path, phase, exposure))
                pending.append((path, term, exposure, targets))
            rows.append(
                {
                    "id": phase,
                    "phase": phase,
                    "essentialId": phase,
                    "stopRef": ref("stop", stop),
                    "zoneRef": ref("zone", zone),
                    "window": where,
                    "stationClaim": station[0]["id"],
                    "routeSpanClaims": [],
                    "planClaims": [c["id"] for c in plan],
                    "worldClaims": [c["id"] for c in world],
                    "objectRefs": [ref("object", "plinth-a" if i < 2 else "plinth-b")],
                    "cues": cues,
                    "targets": targets,
                }
            )
        paths.append(
            {
                "id": path,
                "routeRef": ref("route", path),
                "accessAlternatives": ["quiet", "non-headset", "captions", "step-free"] if path != "standard" else [],
                "scenarioIds": [path],
                "branch": None,
                "beats": rows,
            }
        )
    dims = read_dimensions(
        {
            "schema": "scenographist-model.dimensions/v1",
            "graph": {"contract": graph["contract"], "digest": graph["digest"]},
            "projectId": PROJECT,
            "sceneId": graph["sceneId"],
            "revision": revision,
            "takeId": graph["takeId"],
            "policy": POLICY,
            "frames": frames,
            "claims": claims,
            "clocks": [{"id": "wall", "unit": "tick", "perSecond": str(TICKS), "event": None}],
            "variants": variants,
        }
    )
    for path, term, x_ctx, targets in pending:
        binding = bind_exposure(x_ctx, project_id=PROJECT, dimensions=dims, graph=graph, clock_end=Fraction(12 * TICKS))
        id_ = "authoring-" + path
        body: dict[str, Any] = {
            "schema": "scenographist-model.affect/v1",
            "id": id_,
            "kind": "affect-target",
            "state": "authored",
            "exposure": x_ctx.to_json(),
            "locale": {"original": "en-GB", "display": "en-GB", "translationEvidenceId": None},
            "readings": [{"construct": "aesthetic-emotions", "state": "present", "scale": None, "value": [term], "reason": None, "alternatives": []}],
            "evidence": [
                {
                    "schema": "scenographist-model.affect-evidence-ref/v1",
                    "id": "rain-brief",
                    "kind": "author-intent",
                    "projectId": PROJECT,
                    "exposureSha256": x_ctx.digest(),
                    "source": {"record": "fictional-brief", "id": id_, "digest": digest_of(BRIEF), "pointer": ""},
                }
            ],
        }
        record = read_record(canonical(body), binding=binding, authorize_evidence=lambda *_: True)
        assert isinstance(record, AffectTarget)
        records[id_] = record
        targets.append(
            {
                "scenarioId": path,
                "recordId": id_,
                "sha256": record.digest(),
                "weight": "1",
                "priority": 1,
                "certainty": "tentative",
                "rationale": "Private review fixture rationale.",
            }
        )
    journey_body: dict[str, Any] = {
        "schema": "scenographist-model.affect-journey/v1",
        "id": "rain-cabinet-journey",
        "revision": {**scoped, "dimensionsSha256": dims.digest()},
        "score": {"ref": ref("score", "playback-score"), "clockId": "wall", "timelineSha256": timeline.digest, "end": 12 * TICKS},
        "scenarios": scenarios,
        "essentialIds": list(PHASES),
        "paths": paths,
    }
    context = Context(
        PROJECT,
        graph,
        dims,
        timeline,
        "wall",
        12 * TICKS,
        {ref("route", p): "route-" + p for p, *_ in SHOW},
        lambda *_: current(),
        lambda _, target: records.get(target.id),
    )
    captions = tuple(Caption(path, path, "reveal", BRIEF["reveals"]["text"], digest_of(BRIEF)) for path, *_ in SHOW)
    return Scene(bind_journey(canonical(journey_body), context), context, tuple(exposures), sources or Sources(), captions)


def request(scene: Scene, *, mode: str = "standard", focus: str = "reveal", tick: int = 6 * TICKS, **change: Any) -> str:
    data: dict[str, Any] = {
        "schema": REQUEST,
        "revision": scene.journey.journey.revision.to_json(),
        "generation": 4,
        "primary": {"pathId": mode, "scenarioId": mode},
        "fallback": {"pathId": "low-stimulation", "scenarioId": "low-stimulation"},
        "wallTick": tick,
        "focus": {"view": "timeline", "beatId": focus},
        "access": [],
        "locale": "en-GB",
        "occasion": "end",
    }
    return canonical({**data, **change})


def live(scene: Scene, **change: Any) -> Live:
    return Live(
        **{
            "workspace": STUDIO.workspace,
            "revision": scene.journey.journey.revision,
            "generation": 4,
            "epoch": 7,
            "visibility": "private-workspace",
            "immersive": True,
            "synthetic": True,
            "panel": "opted-in",
            "panel_sha": digest_of("synthetic consent session"),
            **change,
        }
    )


def concept_context(scene: Scene) -> ConceptContext:
    r = scene.journey.journey.revision
    snapshot = read_scene(item_at(r.number)["scene"])
    task = Task(snapshot, BRIEF["brief"], (), (), Timing(scene.context.timeline.duration, {}), ())
    planner = Request(PROJECT, task, r.take_digest, 4, {"plinth-b": frozenset({"position", "size"})})
    outside = Outside(
        lambda: PlannerLive(revision_of(task), planner.document_sha256, 4), lambda *_: "fixture-authorization", clock=lambda: 0.0, now_ms=lambda: 100
    )
    primary, fallback = (Selection(row.path, row.scenario, row.exposure) for row in scene.exposures)
    return ConceptContext(
        scene.journey,
        scene.context,
        primary,
        planner,
        outside,
        (
            Spatial("move-prism", "architecture", "open-sightline", ref("object", "plinth-b"), "move", (0.5, 0, 0)),
            Spatial("shrink-prism", "geometry", "open-sightline", ref("object", "plinth-b"), "resize", (-0.1, 0, 0)),
            Presentation("quiet-prism", "sound", "quiet-layer", ref("track", "air-gain"), fallback),
        ),
        lambda *_: True,
    )
