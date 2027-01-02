"""Original Cloud Archive exhibition and independent route, clock and edit oracles."""

from __future__ import annotations

import json
from dataclasses import replace
from fractions import Fraction
from hashlib import sha256
from pathlib import Path
from types import SimpleNamespace
from typing import Any

import pytest

from scenographist_ml.affect.journey import Context, CueScope, bind_journey, compare_paths, cue_review, parse, preview_edit, rehearsal, undo, view
from scenographist_ml.affect.schema import AffectTarget, bind_exposure, read_exposure, read_record
from scenographist_ml.canonical import canonical, digest_of, sha256_hex
from scenographist_ml.dimensions.schema.graph import FRAMES
from scenographist_ml.dimensions.schema.model import GRAPH_CONTRACT, Dimensions
from scenographist_ml.dimensions.schema.model import read as read_dimensions
from scenographist_ml.dimensions.timeline.clock import TICKS
from scenographist_ml.dimensions.timeline.recording import recording
from scenographist_ml.dimensions.timeline.score import read as read_timeline
from scenographist_ml.errors import Refusal
from scenographist_ml.evaluation import cue_proposals

FIXTURE = Path(__file__).resolve().parents[4] / "contracts/experience/affect/journey/exhibition.v1.json"
POLICY = sha256_hex("synthetic journey authoring grant")
ROUTES = ("main", "quiet", "step-free")
POSITIONS = (-7, -5, -2, 1, 3, 5, 6, 8)
PHASES = ("entry", "anticipation", "threshold", "reveal", "exploration", "climax", "reflection", "exit")
WINDOWS = ((0, 2), (2, 4), (4, 6), (6, 9), (8, 11), (11, 13), (13, 15), (15, 18))
MODALITIES = ("render", "desktop", "physical")


def ref(kind: str, id: str) -> str:
    return f"project-1/scene-1#{kind}:{id}"


def window(start_s: int, end_s: int) -> dict[str, int]:
    return {"start": start_s * TICKS, "end": end_s * TICKS}


def _claim(graph: dict[str, Any], stop: str, frame: str, axes: dict[str, int]) -> list[dict[str, Any]]:
    node = next(row for row in graph["entities"] if row["ref"] == stop)
    source = {key: node["source"][key] for key in ("record", "id", "digest", "pointer")}
    return [
        {
            "id": f"{stop}/{frame}/{axis}",
            "graphRef": stop,
            "revision": graph["revision"],
            "takeId": graph["takeId"],
            "frameId": frame,
            "axis": {"namespace": "space", "name": axis},
            "status": "known",
            "value": str(value),
            "unit": "m",
            "authored": None,
            "readings": [],
            "valid": None,
            "uncertainty": {"kind": "exact", "value": None},
            "basis": "stated",
            "evidence": "stored",
            "method": None,
            "sources": [source],
            "rights": {"status": "granted", "policy": POLICY},
        }
        for axis, value in axes.items()
    ]


def _dimensions(graph: dict[str, Any]) -> tuple[dict[str, Any], list[list[dict[str, Any]]]]:
    frames = [
        *FRAMES,
        *[
            {"id": f"axis-{route}", "kind": "route", "axes": ["s"], "parent": None, "toParent": None, "status": "known", "sources": []}
            for route in ROUTES
        ],
    ]
    scenarios = [
        {"id": "visitor-mode", "name": "visitor-mode", "choices": list(ROUTES), "bounds": None, "status": "known", "sources": []},
        {
            "id": "crowding",
            "name": "occupancy",
            "choices": [],
            "bounds": {"unit": "count", "least": "0", "most": "20"},
            "status": "known",
            "sources": [],
        },
    ]
    beats: list[list[dict[str, Any]]] = []
    claims: list[dict[str, Any]] = []
    for n, route in enumerate(ROUTES):
        path = []
        z = n * 2 - 2
        for i, x in enumerate(POSITIONS):
            stop = ref("stop", f"{route}-stop{i}")
            zone = ref("zone", "zone-a" if x < 0 else "zone-b")
            route_axi = _claim(graph, stop, f"axis-{route}", {"s": x + 7})
            floor = _claim(graph, stop, "scene-floor", {"x": x, "z": z})
            world = _claim(graph, stop, "scene-world", {"x": x, "y": 0, "z": z})
            claims.extend((*route_axi, *floor, *world))
            cues: list[dict[str, Any]] = []
            if i == 3:
                channels = [
                    ("wash-up", "light", "wash", window(6, 7), True),
                    ("bed-start", "audio", "sound", window(6, 9), False),
                    ("screen-start", "video", "picture", window(7, 9), False),
                    ("cross-threshold", "interaction", None, window(6, 9), False),
                ]
                cues = [
                    {
                        "ref": ref("cue", id),
                        "channel": c,
                        "trackRef": None if track is None else ref("track", track),
                        "window": where,
                        "essential": essential,
                    }
                    for id, c, track, where, essential in channels
                    if route == "main" or c != "audio"
                ]
            path.append(
                {
                    "id": PHASES[i],
                    "phase": PHASES[i] if route != "quiet" or i != 5 else "quiet",
                    "essentialId": PHASES[i] if i in (0, 3, 7) or (i == 6 and route != "step-free") else None,
                    "stopRef": stop,
                    "zoneRef": zone,
                    "window": window(*WINDOWS[i]),
                    "stationClaim": route_axi[0]["id"],
                    "routeSpanClaims": [f"{ref('stop', f'{route}-stop{bound}')}/axis-{route}/s" for bound in (2, 4)] if i == 3 else [],
                    "planClaims": [c["id"] for c in floor],
                    "worldClaims": [c["id"] for c in world],
                    "objectRefs": [ref("object", "plinth-a" if x < 0 else "plinth-b")],
                    "cues": cues,
                    "targets": [],
                }
            )
        beats.append(path)
    return {
        "schema": "scenographist-model.dimensions/v1",
        "graph": {"contract": GRAPH_CONTRACT, "digest": graph["digest"]},
        "projectId": graph["projectId"],
        "sceneId": graph["sceneId"],
        "revision": graph["revision"],
        "takeId": graph["takeId"],
        "policy": POLICY,
        "frames": frames,
        "clocks": [{"id": "wall", "unit": "tick", "perSecond": str(TICKS), "event": None}],
        "variants": scenarios,
        "claims": claims,
    }, beats


def _targets(
    raw: dict[str, Any],
    graph: dict[str, Any],
    dim: Dimensions,
    authorized: dict[str, AffectTarget],
) -> None:
    for path in raw["paths"]:
        beat = path["beats"][3]
        values = (("1/2", "wonder"), ("-1/4", "tension")) if path["id"] == "main" else (("1/4", "calm"),)
        for i, (valence, term) in enumerate(values):
            route = path["id"]
            scene = next(s for s in raw["scenarios"] if s["id"] == route)
            exposure = {
                "schema": "scenographist-model.affect-exposure/v1",
                **{k: v for k, v in raw["revision"].items() if k != "dimensionsSha256"},
                "routeId": route,
                "stationId": f"{route}-stop3",
                "roomId": "zone-b",
                "clock": {"id": "wall", "start": str(6 * TICKS), "end": str(9 * TICKS)},
                "scenario": {key: scene[key] for key in ("id", "variantId", "value", "unit")},
                "modality": scene["modality"],
                "profiles": {"render": None if route == "step-free" else sha256_hex(f"{route} renders"), "device": None, "audio": None},
                "instrument": {"id": "authoring", "version": "1", "sha256": sha256_hex("synthetic authoring")},
            }
            ctx = read_exposure(canonical(exposure))
            binding = bind_exposure(ctx, project_id="project-1", dimensions=dim, graph=graph, clock_end=Fraction(18 * TICKS))
            name = f"{route}-intent-{i}"
            record = read_record(
                canonical(
                    {
                        "schema": "scenographist-model.affect/v1",
                        "id": name,
                        "kind": "affect-target",
                        "state": "authored",
                        "exposure": exposure,
                        "locale": {"original": "en-GB", "display": "en-GB", "translationEvidenceId": None},
                        "readings": [
                            {
                                "construct": "valence",
                                "state": "present",
                                "scale": {
                                    "kind": "continuous",
                                    "unit": "one",
                                    "lower": "-1",
                                    "upper": "1",
                                    "step": None,
                                    "polarity": "higher-more",
                                },
                                "value": valence,
                                "reason": None,
                                "alternatives": [],
                            },
                            {
                                "construct": "aesthetic-emotions",
                                "state": "present",
                                "scale": None,
                                "value": [term],
                                "reason": None,
                                "alternatives": [],
                            },
                        ],
                        "evidence": [
                            {
                                "schema": "scenographist-model.affect-evidence-ref/v1",
                                "id": "brief",
                                "kind": "author-intent",
                                "projectId": "project-1",
                                "exposureSha256": ctx.digest(),
                                "source": {"record": "fictional-brief", "id": name, "digest": sha256_hex(name), "pointer": ""},
                            }
                        ],
                    }
                ),
                binding=binding,
                authorize_evidence=lambda *_: True,
            )
            assert isinstance(record, AffectTarget)
            authorized[name] = record
            beat["targets"].append(
                {
                    "scenarioId": route,
                    "recordId": name,
                    "sha256": record.digest(),
                    "weight": "1/2",
                    "priority": 2,
                    "certainty": "tentative",
                    "rationale": f"Authored proposal to invite {term} at the threshold.",
                }
            )


def fixture(revision: int = 3) -> tuple[Context, dict[str, Any], dict[str, AffectTarget]]:
    snapshots = json.loads(FIXTURE.read_bytes())["snapshots"]
    item = next(row for row in snapshots if row["graph"]["revision"] == revision)
    graph, timeline = item["graph"], read_timeline(item["timeline"])
    raw_dim, beats = _dimensions(graph)
    dimensions = read_dimensions(raw_dim)
    scenarios = [
        {"id": route, "variantId": "visitor-mode", "value": route, "unit": None, "modality": modality}
        for route, modality in zip(ROUTES, MODALITIES, strict=True)
    ]
    scenarios.append({"id": "crowded", "variantId": "crowding", "value": "12", "unit": "count", "modality": "physical"})
    raw: dict[str, Any] = {
        "schema": "scenographist-model.affect-journey/v1",
        "id": "cloud-archive",
        "revision": {
            "projectId": "project-1",
            "sceneId": "scene-1",
            "revision": revision,
            "takeId": graph["takeId"],
            "takeSha256": graph["sceneDigest"],
            "graphSha256": graph["digest"],
            "dimensionsSha256": dimensions.digest(),
            "policySha256": POLICY,
        },
        "score": {"ref": ref("score", "playback-score"), "timelineSha256": timeline.digest, "clockId": "wall", "end": 18 * TICKS},
        "essentialIds": ["entry", "reveal", "reflection", "exit"],
        "scenarios": scenarios,
        "paths": [
            {
                "id": route,
                "routeRef": ref("route", route),
                "accessAlternatives": modes,
                "scenarioIds": ids,
                "branch": None if route == "main" else {"pathId": "main", "decisionBeatId": "threshold", "continuationBeatId": "threshold"},
                "beats": beats[i],
            }
            for i, (route, modes, ids) in enumerate(
                zip(
                    ROUTES,
                    ([], ["quiet", "captions"], ["step-free", "non-headset"]),
                    ([*ROUTES, "crowded"], ["quiet"], ["step-free"]),
                    strict=True,
                )
            )
        ],
    }
    authorized: dict[str, AffectTarget] = {}
    _targets(raw, graph, dimensions, authorized)
    context = Context("project-1", graph, dimensions, timeline, "wall", 18 * TICKS,
                      {ref("route", route): f"axis-{route}" for route in ROUTES}, lambda *_: True,
                      lambda _, link: authorized.get(link.id))  # fmt: skip
    return context, raw, authorized


def test_product_two_room_golden_and_canonical_roundtrip() -> None:
    context, raw, _ = fixture()
    before = sha256(canonical(context.graph).encode()).hexdigest()
    journey = bind_journey(json.dumps(raw), context)
    assert parse(canonical(journey.journey.to_json())) == journey.journey
    # The canonical digest is cross-checked independently. The untrusted wire contains exact integers and time strings.
    independent = json.dumps(raw, sort_keys=True, ensure_ascii=False, separators=(",", ":"))
    assert journey.journey.digest() == sha256(independent.encode()).hexdigest()
    assert journey.journey.revision.take == "cloud-take-3"
    assert len({path.path.route for path in journey.paths}) == 3
    for p, path in enumerate(journey.paths):
        assert len({beat.beat.stop for beat in path.beats}) == 8
        assert {b.beat.zone for b in path.beats} == {ref("zone", "zone-a"), ref("zone", "zone-b")}
        for i, beat in enumerate(path.beats):
            assert beat.station.axes == (("s", Fraction(POSITIONS[i] + 7)),)
            assert dict(beat.plan.axes) == {"x": POSITIONS[i], "z": p * 2 - 2}
            assert dict(beat.world.axes) == {"x": POSITIONS[i], "y": 0, "z": p * 2 - 2}
    assert sha256(canonical(context.graph).encode()).hexdigest() == before


def test_published_examples_remain_exact_and_bind_at_each_revision() -> None:
    examples = json.loads(FIXTURE.with_name("example.v1.json").read_bytes())
    for example in examples:
        context, expected, _ = fixture(example["revision"]["revision"])
        assert example == expected
        assert canonical(bind_journey(canonical(example), context).journey.to_json()) == canonical(expected)


def test_withheld_plan_coordinate_never_supplies_a_point() -> None:
    context, raw, _ = fixture()
    dimensions, _ = _dimensions(dict(context.graph))
    for claim in dimensions["claims"]:
        if claim["graphRef"] == ref("stop", "main-stop3") and claim["frameId"] == "scene-floor":
            claim.update(
                status="withheld",
                value=None,
                basis=None,
                evidence=None,
                sources=[],
                uncertainty={"kind": "unknown", "value": None},
                rights={"status": "revoked", "policy": POLICY},
            )
    held = read_dimensions(dimensions)
    raw["revision"]["dimensionsSha256"] = held.digest()
    result: dict[str, Any] = view(bind_journey(canonical(raw), replace(context, dimensions=held)), "main", "main")
    beat = result["beats"][3]
    assert beat["plan"] == {"status": "withheld", "frameId": "scene-floor", "axes": {}}
    assert beat["world"]["axes"] == {"x": "1", "y": "0", "z": "-2"}


def test_authored_view_overlaps_and_marks_essential_steps_and_conflicts() -> None:
    context, raw, _ = fixture()
    bound = bind_journey(canonical(raw), context)
    standard: dict[str, Any] = view(bound, "main", "main", at=7 * TICKS)
    assert standard["activeBeatIds"] == ["reveal"]
    assert [cue["channel"] for cue in standard["activeCues"]] == ["audio", "video", "interaction"]
    reveal = standard["beats"][3]
    assert reveal["authorConflicts"] == ["valence"]
    assert reveal["routeSegmentM"] == ["5", "10"]
    assert [target["basis"] for target in reveal["authoredTargets"]] == ["authored", "authored"]
    assert reveal["authoredTargets"][1]["readings"][1]["value"] == ("tension",)
    assert standard["beats"][0]["targetStatus"] == "missing"
    at_overlap = view(bound, "main", "main", at=8 * TICKS)
    assert at_overlap["activeBeatIds"] == ["reveal", "exploration"]
    at_end = view(bound, "main", "main", at=9 * TICKS)
    assert at_end["activeBeatIds"] == ["exploration"] and at_end["activeCues"] == []
    alt = view(bound, "step-free", "step-free")
    assert alt["essentialCoverage"] == {"entry": "authored", "reveal": "authored", "reflection": "unresolved", "exit": "authored"}
    assert alt["accessAlternatives"] == ("step-free", "non-headset")
    branch = view(bound, "main", "quiet")["continuations"]
    assert branch == [{"pathId": "quiet", "branch": {"pathId": "main", "decisionBeatId": "threshold", "continuationBeatId": "threshold"}}]


def test_authorized_target_revocation_and_missing_target_are_visible() -> None:
    context, raw, authorized = fixture()
    bound = bind_journey(canonical(raw), context)
    authorized.pop("main-intent-0")
    with pytest.raises(Refusal, match="JOURNEY_RIGHTS"):
        view(bound, "main", "main")
    refreshed = bind_journey(canonical(raw), context)
    restored_view: dict[str, Any] = view(refreshed, "main", "main")
    row = restored_view["beats"][3]
    assert row["targetStatus"] == "unresolved"
    assert [intent["recordId"] for intent in row["authoredTargets"]] == ["main-intent-1"]


def test_exact_replay_after_retiming_marks_lost_essential_cue() -> None:
    captured = []
    for revision in (3, 4):
        context, raw, _ = fixture(revision)
        bound = bind_journey(canonical(raw), context)
        actual = recording(
            context.timeline,
            [
                {"id": "play", "kind": "play", "at": 0},
                {"id": "enters", "kind": "presence", "at": 6 * TICKS, "zones": ["zone-b"]},
            ],
        )
        result: dict[str, Any] = rehearsal(bound, "main", "main", actual)
        rows = result["beats"][3]["cues"]
        assert rows[1]["marks"] == [{"wallTick": 6 * TICKS, "scoreTick": 6 * TICKS}]
        assert rows[2]["marks"] == [{"wallTick": 7 * TICKS, "scoreTick": 7 * TICKS}]
        assert rows[3]["marks"] == [{"wallTick": 6 * TICKS, "scoreTick": 6 * TICKS}]
        captured.append((result["essentialCoverage"]["reveal"], rows[0]["marks"]))
    assert captured == [("authored", [{"wallTick": 6 * TICKS, "scoreTick": 6 * TICKS}]), ("unresolved", [])]


def test_skipped_and_foreign_events_use_existing_recording() -> None:
    context, raw, _ = fixture()
    bound = bind_journey(canonical(raw), context)
    jumped = recording(
        context.timeline,
        [
            {"id": "play", "kind": "play", "at": 0},
            {"id": "jump", "kind": "seek", "at": 5 * TICKS, "to": 9 * TICKS},
        ],
    )
    outcome: dict[str, Any] = rehearsal(bound, "main", "main", jumped)
    assert all(cue["status"] == "not-emitted" for cue in outcome["beats"][3]["cues"])
    foreign = recording(context.timeline, [{"id": "away", "kind": "presence", "at": 0, "zones": ["other-scene"]}])
    with pytest.raises(Refusal, match="JOURNEY_REFERENCE"):
        rehearsal(bound, "main", "main", foreign)
    other, _, _ = fixture(4)
    with pytest.raises(Refusal, match="JOURNEY_REVISION"):
        rehearsal(bound, "main", "main", recording(other.timeline, []))


def test_compare_authored_scenarios_and_preserve_score_time() -> None:
    context, raw, _ = fixture()
    bound = bind_journey(canonical(raw), context)
    result: dict[str, Any] = compare_paths(bound, ("main", "main"), ("quiet", "quiet"))
    assert result["before"]["pathId"] == "main" and result["after"]["scenario"]["modality"] == "desktop"
    assert result["basis"] == "authored" and result["dimensionalComparison"] is None
    assert {row["id"] for row in result["beatChanges"]} == set(PHASES)
    assert compare_paths(bound, ("main", "main"), ("main", "main"))["beatChanges"] == []
    crowded: dict[str, Any] = compare_paths(bound, ("main", "main"), ("main", "crowded"))
    assert crowded["after"]["scenario"]["value"] == "12"
    assert crowded["after"]["scenario"]["unit"] == "count"
    with pytest.raises(Refusal, match="JOURNEY_SCENARIO"):
        compare_paths(bound, ("quiet", "main"), ("main", "main"))

    def mismatched_axis(*_args: object) -> SimpleNamespace:
        return SimpleNamespace(axis="crowding", tick=7, trace=())

    with pytest.raises(Refusal, match="JOURNEY_SCENARIO"):
        compare_paths(bound, ("main", "main"), ("quiet", "quiet"), score_tick=7, compare_dimensions=mismatched_axis)


def test_edit_undo_authority_and_new_frozen_revision() -> None:
    context, raw, _ = fixture()
    old = bind_journey(canonical(raw), context)
    changed = json.loads(json.dumps(raw))
    changed["paths"][0]["beats"][5]["phase"] = "quiet"
    proposal = preview_edit(old, old.journey.digest(), canonical(changed), context)
    assert proposal.before.journey.digest() != proposal.after.journey.digest()
    assert proposal.after.journey.revision == old.journey.revision
    restored = undo(proposal.after, proposal, context)
    assert canonical(restored.journey.to_json()) == canonical(raw)
    with pytest.raises(Refusal, match="JOURNEY_EDIT"):
        undo(restored, proposal, context)
    later, revised, _ = fixture(4)
    with pytest.raises(Refusal, match="JOURNEY_REVISION"):
        bind_journey(canonical(raw), later)
    with pytest.raises(Refusal, match="JOURNEY_EDIT"):
        preview_edit(old, old.journey.digest(), canonical(revised), later)
    with pytest.raises(Refusal, match="JOURNEY_RIGHTS"):
        undo(proposal.after, proposal, replace(context, authorize=lambda *_: False))


@pytest.mark.parametrize(
    ("which", "patch", "code"),
    [
        ("beat", {"stopRef": "project-1/scene-1#stop:absent"}, "JOURNEY_REFERENCE"),
        ("beat", {"stopRef": "project-1/scene-1#stop:quiet-stop3"}, "JOURNEY_REFERENCE"),
        ("beat", {"zoneRef": "project-1/scene-1#zone:zone-a"}, "JOURNEY_REFERENCE"),
        ("beat", {"stationClaim": "project-1/scene-1#stop:main-stop4/axis-main/s"}, "JOURNEY_COORDINATE"),
        (
            "beat",
            {"routeSpanClaims": ["project-1/scene-1#stop:main-stop4/axis-main/s", "project-1/scene-1#stop:main-stop2/axis-main/s"]},
            "JOURNEY_COORDINATE",
        ),
        ("beat", {"objectRefs": ["another-tenant/scene-1#object:plinth-a"]}, "JOURNEY_REFERENCE"),
        ("beat", {"window": {"start": True, "end": 50}}, "AFFECT_SHAPE"),
        ("beat", {"window": {"start": 900, "end": 900}}, "JOURNEY_TIME"),
        ("path", {"scenarioIds": ["made-up"]}, "JOURNEY_SCENARIO"),
        ("revision", {"takeId": "cloud-take-4"}, "JOURNEY_REVISION"),
        ("revision", {"policySha256": "0" * 64}, "JOURNEY_REVISION"),
        ("score", {"clockId": "score-time"}, "JOURNEY_TIME"),
        ("score", {"timelineSha256": "0" * 64}, "JOURNEY_TIME"),
    ],
)
def test_adversarial_mismatches(which: str, patch: dict[str, Any], code: str) -> None:
    context, raw, _ = fixture()
    sections = {"beat": raw["paths"][0]["beats"][3], "path": raw["paths"][0], "revision": raw["revision"], "score": raw["score"]}
    sections[which].update(patch)
    with pytest.raises(Refusal, match=code):
        bind_journey(canonical(raw), context)


def test_cue_scheduling_and_branches_fail_closed() -> None:
    context, raw, _ = fixture()
    raw["paths"][1]["branch"] = {"pathId": "quiet", "decisionBeatId": "threshold", "continuationBeatId": "threshold"}
    with pytest.raises(Refusal, match="JOURNEY_BRANCH"):
        bind_journey(canonical(raw), context)
    context, raw, _ = fixture()
    raw["paths"][0]["beats"][3]["cues"][0]["trackRef"] = ref("track", "picture")
    with pytest.raises(Refusal, match="JOURNEY_REFERENCE"):
        bind_journey(canonical(raw), context)
    context, raw, _ = fixture()
    raw["scenarios"][-1]["value"] = "13/2"
    with pytest.raises(Refusal, match="JOURNEY_SCENARIO"):
        bind_journey(canonical(raw), context)


def test_cue_review_accepts_main_report_and_rejects_rebinding() -> None:
    context, raw, _ = fixture()
    journey = bind_journey(canonical(raw), context)
    scene, request = cue_input(3)
    report = cue_proposals.check(scene, request, None)
    scope = CueScope(journey.journey.revision, journey.journey.digest(), digest_of(scene), TICKS, str(report["sha256"]))
    evidence = cue_review(journey, canonical(report), scope, authorize=lambda current: current == scope)
    assert evidence["verdict"] == "manual"
    assert "automaticEditMayContinue" not in evidence
    forged = dict(report)
    forged["verdict"] = "spatial"
    with pytest.raises(Refusal, match="JOURNEY_CUE_RECEIPT"):
        cue_review(journey, canonical(forged), scope, authorize=lambda _: True)
    with pytest.raises(Refusal, match="JOURNEY_CUE_RECEIPT"):
        cue_review(journey, canonical(report), replace(scope, normalized_scene_digest="f" * 64), authorize=lambda _: True)
    with pytest.raises(Refusal, match="JOURNEY_CUE_RECEIPT"):
        cue_review(journey, canonical(report), scope, authorize=lambda _: False)


def cue_input(revision: int) -> tuple[dict[str, Any], dict[str, Any]]:
    snapshots = json.loads(FIXTURE.read_bytes())["snapshots"]
    score = next(row["timeline"]["score"] for row in snapshots if row["graph"]["revision"] == revision)
    scene: dict[str, Any] = {
        "schema": cue_proposals.SCENE,
        "project": "project-1",
        "scene": "scene-1",
        "revision": revision,
        "clock": {"ticksPerSecond": TICKS, "origin": "show-start"},
        "objects": [],
        "points": {},
        "anchors": [],
        "rules": [],
        "score": score,
    }
    request = {
        "schema": cue_proposals.REQUEST,
        "base": {"projectId": "project-1", "sceneId": "scene-1", "revision": revision, "sha256": digest_of(scene)},
        "cues": [{"cue": "wash-up", "by": {"value": 1, "unit": "tick", "ticksPerSecond": TICKS}}],
    }
    return scene, request
