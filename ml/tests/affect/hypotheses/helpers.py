"""Synthetic Product-projected inputs. The benchmark oracle does not construct any candidate."""

import json
from collections.abc import Callable
from functools import cache
from pathlib import Path
from typing import Any

from scenographist_ml.affect.hypotheses import Context, Editorial, Evidence, Presentation, Selection, Spatial
from scenographist_ml.affect.journey import Context as JourneyContext
from scenographist_ml.affect.journey import bind_journey
from scenographist_ml.affect.schema import read_exposure
from scenographist_ml.canonical import canonical, digest_of
from scenographist_ml.data.scene import read_scene
from scenographist_ml.data.schema import Task, Timing
from scenographist_ml.design.experience_score import Beat, Cue, Edge, Story, Variant
from scenographist_ml.dimensions.schema.model import read as read_dimensions
from scenographist_ml.dimensions.timeline.clock import TICKS
from scenographist_ml.dimensions.timeline.score import read as read_timeline
from scenographist_ml.planner.baseline import revision_of
from scenographist_ml.planner.pipeline import Live, Outside, Request

ROOT = Path(__file__).resolve().parents[4] / "contracts/experience/affect/hypotheses"
POLICY = digest_of("synthetic expert concept policy")
ACCESS = ("captions", "quiet", "non-headset", "seated", "reduced-motion")


@cache
def table() -> dict[str, Any]:
    value: dict[str, Any] = json.loads((ROOT / "benchmarks.v1.json").read_bytes())
    return value


@cache
def scene_data(venue: str) -> dict[str, Any]:
    return {entry["id"]: entry for entry in json.loads((ROOT / "scenes" / f"{venue}.v1.json").read_bytes())}


def _story(_: Selection, __: str) -> tuple[Story, Variant]:
    cue = Cue(id="caption", channel="caption", information="orientation", expected_tick=0, actual_tick=0)
    return (
        Story(
            entry="arrival",
            beats=(
                Beat(
                    id="arrival",
                    purpose="orient",
                    zone="zone-a",
                    dwell=1,
                    deadline=2,
                    cues=(cue,),
                    edges=(Edge(action="continue", target="leave"),),
                    essential=frozenset({"orientation"}),
                ),
                Beat(id="leave", purpose="leave", zone="zone-b", dwell=0, deadline=2, cues=(), edges=(), exit=True),
            ),
            required=frozenset({"orientation"}),
        ),
        Variant(id="accessible-review", enabled=frozenset({"caption", "light"})),
    )


def build(
    row: dict[str, Any],
    *,
    permitted: Callable[..., str | None] = lambda *_: "fixture-authorization",
    authorize: Callable[[str, str, str], bool] = lambda *_: True,
) -> Context:
    source = scene_data(row["venue"])[row["id"]]
    graph, timeline = source["graph"], read_timeline(source["timeline"])
    project, scene_id, number = graph["projectId"], graph["sceneId"], graph["revision"]

    def ref(kind: str, id: str) -> str:
        return f"{project}/{scene_id}#{kind}:{id}"

    choices = {"main": "VR" if row["discipline"] == "game" else "render", "quiet": "desktop", "choice": "desktop", "light-study": "render"}
    variants = [
        {"id": "delivery", "name": "delivery", "choices": list(choices), "bounds": None, "status": "known", "sources": []},
    ]
    dimensions = read_dimensions(
        {
            "schema": "scenographist-model.dimensions/v1",
            "graph": {"contract": graph["contract"], "digest": graph["digest"]},
            "projectId": project,
            "sceneId": scene_id,
            "revision": number,
            "takeId": graph["takeId"],
            "policy": POLICY,
            "frames": [],
            "clocks": [{"id": "wall", "unit": "tick", "perSecond": str(TICKS), "event": None}],
            "variants": variants,
            "claims": [],
        }
    )
    revision = {
        "projectId": project,
        "sceneId": scene_id,
        "revision": number,
        "takeId": graph["takeId"],
        "takeSha256": graph["sceneDigest"],
        "graphSha256": graph["digest"],
        "policySha256": POLICY,
    }
    scenarios = [{"id": name, "modality": mode, "variantId": "delivery", "value": name, "unit": None} for name, mode in choices.items()]
    paths = []
    for path in ("main", "quiet"):
        beats = []
        for i, phase in enumerate(("entry", "threshold", "reveal", "exit")):
            window = {"start": 2 * i * TICKS, "end": 2 * (i + 1) * TICKS}
            cues = []
            if i == 2:
                for channel, cue, track in (("light", "wash-up", "wash"), ("audio", "tone-start", "tone"), ("interaction", "visit", None)):
                    if path == "quiet" and channel == "audio":
                        continue
                    cues.append(
                        {
                            "ref": ref("cue", cue),
                            "channel": channel,
                            "trackRef": ref("track", track) if track else None,
                            "window": window,
                            "essential": channel == "light",
                        }
                    )
            beats.append(
                {
                    "id": phase,
                    "phase": phase,
                    "essentialId": phase,
                    "stopRef": ref("stop", f"{path}-stop{i}"),
                    "zoneRef": ref("zone", "zone-a" if i < 2 else "zone-b"),
                    "window": window,
                    "stationClaim": None,
                    "routeSpanClaims": [],
                    "planClaims": [],
                    "worldClaims": [],
                    "objectRefs": [ref("object", "plinth-a" if i < 2 else "plinth-b")],
                    "cues": cues,
                    "targets": [],
                }
            )
        paths.append(
            {
                "id": path,
                "routeRef": ref("route", path),
                "accessAlternatives": list(ACCESS) if path == "quiet" else [],
                "scenarioIds": ["quiet", "choice"] if path == "quiet" else ["main", "light-study"],
                "branch": None,
                "beats": beats,
            }
        )
    journey = JourneyContext(project, graph, dimensions, timeline, "wall", 8 * TICKS, {}, lambda *_: True, lambda *_: None)
    bound = bind_journey(
        canonical(
            {
                "schema": "scenographist-model.affect-journey/v1",
                "id": "benchmark-story",
                "revision": {**revision, "dimensionsSha256": dimensions.digest()},
                "score": {"ref": ref("score", "playback-score"), "timelineSha256": timeline.digest, "clockId": "wall", "end": 8 * TICKS},
                "scenarios": scenarios,
                "essentialIds": ["entry", "threshold", "reveal", "exit"],
                "paths": paths,
            }
        ),
        journey,
    )

    def selection(path: str, scenario: str) -> Selection:
        modality = choices[scenario]
        return Selection(
            path,
            scenario,
            read_exposure(
                canonical(
                    {
                        "schema": "scenographist-model.affect-exposure/v1",
                        **revision,
                        "routeId": path,
                        "stationId": f"{path}-stop2",
                        "roomId": "zone-b",
                        "clock": {"id": "wall", "start": str(4 * TICKS), "end": str(6 * TICKS)},
                        "scenario": {"id": scenario, "variantId": "delivery", "value": scenario, "unit": None},
                        "modality": modality,
                        "profiles": {
                            "render": digest_of(modality),
                            "device": digest_of("simulated head-mounted") if modality == "VR" else None,
                            "audio": digest_of("authored review audio"),
                        },
                        "instrument": {"id": "benchmark-authored-only", "version": "1", "sha256": digest_of("no questionnaire")},
                    }
                )
            ),
        )

    controls = (
        Spatial("1-sightline", "architecture", "open-sightline", ref("object", "plinth-b"), "move", (row["offset"], 0, 0)),
        Spatial("2-finish", "color", "lower-contrast", ref("object", "plinth-a"), "set material", material=ref("material", "mat-blue")),
        Presentation("3-quiet", "sound", "quiet-layer", ref("track", "tone"), selection("quiet", "quiet")),
        Editorial("4-reveal", "narrative", "staged-reveal", ref("stop", "main-stop2"), "anticipation"),
        Presentation("5-choice", "interaction", "visitor-choice", ref("cue", "visit"), selection("quiet", "choice")),
        Editorial("6-threshold", "narrative", "threshold", ref("stop", "main-stop2"), "threshold"),
        Editorial("7-discovery", "narrative", "small-discovery", ref("stop", "main-stop2"), "exploration"),
        Presentation("8-wash", "light", "raise-contrast", ref("track", "wash"), selection("main", "light-study")),
    )
    task = Task(
        read_scene(source["scene"]),
        "Authored exhibit review.",
        (),
        (),
        Timing(timeline.duration, {key: cue.at for key, cue in timeline.cues.items()}),
        (),
    )
    request = Request(
        project,
        task,
        graph["sceneDigest"],
        4,
        {
            "plinth-b": frozenset({"position", "size"}),
            "plinth-a": frozenset({"material"}),
        },
    )
    outside = Outside(lambda: Live(revision_of(task), request.document_sha256, 4), permitted, clock=lambda: 0.0, now_ms=lambda: 100)
    return Context(bound, journey, selection("main", "main"), request, outside, controls, authorize, _story)


def brief(row: dict[str, Any], **overrides: Any) -> dict[str, Any]:
    return {
        "schema": "scenographist-model.affect-concept-brief/v1",
        "purpose": "concept-design",
        "locale": "en-GB",
        "scale": "journey",
        "context": row["venue"],
        "channels": [],
        "preferences": [],
        "fixture": True,
        "intentions": [{"id": value, "priority": 5 - i * 2} for i, value in enumerate(row["intentions"])],
        **overrides,
    }


def evidence(row: dict[str, Any]) -> Evidence:
    return Evidence(context=row["venue"], population="adult-visitors")
