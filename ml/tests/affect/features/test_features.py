"""Independent, original physical and numerical examples for the feature orchestrator."""

from __future__ import annotations

import hashlib
import json
import os
import struct
from collections.abc import Mapping
from copy import deepcopy
from dataclasses import replace
from fractions import Fraction
from pathlib import Path
from typing import Any

import pytest

from scenographist_ml.affect.features import SOURCE_SCHEMA, Feature, FeatureCache, Source, extract_features, registered_image, sent_cues
from scenographist_ml.affect.schema import ExposureBinding, ExposureContext, bind_exposure, read_exposure
from scenographist_ml.canonical import canonical, digest_of, sha256_hex
from scenographist_ml.curriculum.glass import Program, question
from scenographist_ml.data.scene import Scene, SceneObject
from scenographist_ml.dimensions.schema.model import Clock, Dimensions
from scenographist_ml.dimensions.schema.model import read as read_dimensions
from scenographist_ml.dimensions.timeline.clock import TICKS
from scenographist_ml.dimensions.timeline.score import Cue, Timeline
from scenographist_ml.dimensions.timeline.show import Event, Show
from scenographist_ml.errors import Refusal
from scenographist_ml.evaluation.cue_time import Rate
from scenographist_ml.evaluation.registered_scene import analytic, revision_of
from scenographist_ml.protocol import Tensor

ROOT = Path(__file__).resolve().parents[4] / "contracts/experience/affect"
CASES = json.loads((ROOT / "features/oracles.v1.json").read_text())["cases"]
FRAMES = {
    "space": "world",
    "sight": "world",
    "lighting": "world",
    "route": "world",
    "image": "viewport",
    "timing": "show",
    "motion": "viewport",
    "visual-transition": "viewport",
}
BASIS = {"space": "authored", "route": "authored", "materials": "authored"}


def scenario(
    station: int = 1,
    *,
    alternate: bool = False,
    modality: str = "render",
    missing_audio: bool = False,
    revision: int = 3,
) -> tuple[ExposureBinding, Dimensions]:
    schema_dir = ROOT / "schema"
    graph = json.loads((schema_dir / "graph.v1.json").read_text())
    dimensions = json.loads((schema_dir / "dimensions.v1.json").read_text())
    context = json.loads((schema_dir / "cases.v1.json").read_text())[0]["record"]["exposure"]
    if revision != graph["revision"]:
        graph["revision"] = dimensions["revision"] = context["revision"] = revision
        new_digest = sha256_hex(f"synthetic-take-{revision}")
        graph["sceneDigest"] = context["takeSha256"] = new_digest
        for item in graph["entities"]:
            item["revision"] = revision
            if item["kind"] == "take":
                item["properties"]["snapshotDigest"] = new_digest
        for edge in graph["edges"]:
            edge["revision"] = revision
        graph["digest"] = context["graphSha256"] = dimensions["graph"]["digest"] = digest_of(
            {key: value for key, value in graph.items() if key != "digest"},
        )
    dimensions["frames"] = [
        {"id": frame, "kind": kind, "axes": axes, "parent": None, "toParent": None, "status": "known", "sources": []}
        for frame, kind, axes in (("world", "world", ["x", "y", "z"]), ("viewport", "image", ["u", "v"]))
    ]
    context.update(
        stationId=f"stop-{station}",
        roomId="zone-a" if station == 1 else "zone-b",
        modality=modality,
        profiles={
            "render": "a" * 64 if modality != "physical" else None,
            "device": "b" * 64 if modality in ("AR", "VR") else None,
            "audio": None if missing_audio else "c" * 64 if alternate else "d" * 64,
        },
    )
    if alternate:
        context["scenario"].update(id="quiet", value="quiet")
    dim = read_dimensions(dimensions)
    binding = bind_exposure(read_exposure(json.dumps(context)), project_id="project-1", dimensions=dim, graph=graph, clock_end=Fraction(144000))
    return binding, dim


def pack(
    binding: ExposureBinding,
    family: str,
    data: Any,
    *,
    basis: str | None = None,
    calibrated: bool = True,
    artifact: str | None = None,
    deps: tuple[str, ...] = (),
) -> bytes:
    basis = basis or BASIS.get(family, "simulated")
    return canonical(
        {
            "schema": SOURCE_SCHEMA,
            "family": family,
            "exposureSha256": binding.context.digest(),
            "artifactSha256": artifact or sha256_hex(f"original-fixture:{family}"),
            "dependencies": deps,
            "basis": basis,
            "fidelity": {"authored": "authored", "simulated": "analytic", "physically-measured": "physical"}[basis],
            "frame": FRAMES.get(family),
            "calibrationSha256": sha256_hex("synthetic-calibration") if calibrated else None,
            "synthetic": True,
            "occupancy": "unspecified",
            "data": data,
        }
    ).encode()


def allow_fixture(context: ExposureContext, family: str, source: Source) -> bool:
    return context.project_id == "project-1" and family in FRAMES.keys() | {"materials", "acoustics"} and source.synthetic


def features(binding: ExposureBinding, dim: Dimensions, fragments: Mapping[str, bytes], cache: FeatureCache | None = None) -> dict[str, Feature]:
    return {f.name: f for f in extract_features(binding, dim, fragments, authorize=allow_fixture, cache=cache).features}


@pytest.mark.parametrize("case", CASES, ids=lambda c: c["id"])
def test_reference_feature_cases(case: dict[str, Any]) -> None:
    binding, dim = scenario(
        case.get("station", 1),
        alternate=case.get("alternate", False),
        missing_audio=case.get("missingAudio", False),
        modality=case.get("modality", "physical" if case.get("basis") == "physically-measured" else "render"),
    )
    family = case["family"]
    raw = pack(binding, family, case["data"], basis=case.get("basis"), calibrated=case.get("calibrated", True))
    found = features(binding, dim, {family: raw})
    for key, expected in case["known"].items():
        f = found[key]
        want = (
            pytest.approx(expected, abs=1e-10, rel=1e-12)
            if isinstance(expected, float)
            else tuple(expected)
            if isinstance(expected, list)
            else expected
        )
        assert f.reading.value == want
        assert f.reading.reason is None
        assert f.source is not None
        assert f.source.synthetic is True
        assert f.source.frame == FRAMES.get(family)
    for key, reason in case["unknown"].items():
        assert found[key].reading.value is None
        assert found[key].reading.reason == reason


def test_two_rooms_and_alternate_audio_do_not_swap_contexts() -> None:
    first, first_dim = scenario()
    second, second_dim = scenario(2, alternate=True)
    by_id = {c["id"]: c["data"] for c in CASES}
    cache = FeatureCache()
    a = {"space": pack(first, "space", by_id["room-a"]), "acoustics": pack(first, "acoustics", by_id["free-field-delay"])}
    b = {"space": pack(second, "space", by_id["room-b"]), "acoustics": pack(second, "acoustics", by_id["alternate-audio"])}
    left = extract_features(first, first_dim, a, authorize=allow_fixture, cache=cache)
    right = extract_features(second, second_dim, b, authorize=allow_fixture, cache=cache)
    assert (left.exposure.route_id, left.exposure.room_id, left.exposure.station_id) == ("route-1", "zone-a", "stop-1")
    assert (right.exposure.route_id, right.exposure.room_id, right.exposure.station_id) == ("route-1", "zone-b", "stop-2")
    assert right.exposure.audio_profile != left.exposure.audio_profile
    assert features(first, first_dim, a, cache)["enclosureVolume"].reading.value == 60
    assert features(second, second_dim, b, cache)["enclosureVolume"].reading.value == 120
    assert cache.counts == (4, 4)
    with pytest.raises(Refusal, match="FEATURE_SCOPE"):
        features(second, second_dim, a, cache)


def test_dependency_invalidation_across_revisions_matches_full_recompute() -> None:
    initial, initial_dim = scenario()
    changed, changed_dim = scenario(revision=4)
    scale = sha256_hex("scale-before")
    updated = sha256_hex("scale-after")
    cache = FeatureCache()
    room = CASES[0]["data"]
    material = CASES[-1]["data"]
    before = {"space": pack(initial, "space", room, deps=(scale,)), "materials": pack(initial, "materials", material)}
    features(initial, initial_dim, before, cache)
    assert cache.counts == (0, 2)
    assert cache.invalidate("another-tenant", [scale]) == 0
    assert cache.invalidate(initial.context.project_id, [scale]) == 1
    after = {
        "space": pack(changed, "space", {**room, "sizeM": [8, 3, 5]}, deps=(updated,)),
        "materials": pack(changed, "materials", material),
    }
    warm = extract_features(changed, changed_dim, after, authorize=allow_fixture, cache=cache)
    cold = extract_features(changed, changed_dim, after, authorize=allow_fixture)
    assert warm.to_json() == cold.to_json()
    assert warm.digest() == cold.digest()
    assert features(changed, changed_dim, after)["enclosureVolume"].reading.value == 120
    assert cache.counts == (1, 3)
    with pytest.raises(Refusal, match="FEATURE_SCOPE"):
        features(initial, changed_dim, before, cache)


def test_rights_are_rechecked_before_cache_and_withheld_metadata_is_hidden() -> None:
    binding, dim = scenario()
    raw = pack(binding, "space", CASES[0]["data"])
    approved_fragment = sha256_hex(raw)
    approved = True
    cache = FeatureCache()

    def authorize(context: ExposureContext, family: str, source: Source) -> bool:
        return approved and context == binding.context and family == "space" and source.fragment_sha256 == approved_fragment

    extract_features(binding, dim, {"space": raw}, authorize=authorize, cache=cache)
    tampered = pack(binding, "space", {**CASES[0]["data"], "sizeM": [7, 3, 5]})
    for payload in (tampered, raw):
        if payload == raw:
            approved = False
        report = extract_features(binding, dim, {"space": payload}, authorize=authorize, cache=cache)
        result = next(f for f in report.features if f.name == "enclosureVolume")
        assert result.source is None and result.reading.value is None
        assert result.reading.reason == "rights-withheld"
    assert cache.counts == (0, 1)


def native_payload(binding: ExposureBinding, verdict: str = "visible") -> dict[str, Any]:
    ctx = binding.context
    question = '{"statements":[],"lines":[{"from":[0,0,0],"to":[0,0,3],"ends":[]},{"from":[0,0,0],"to":[4,0,0],"ends":[]}]}'
    view = sha256_hex("visibility-view")
    return {
        "question": question,
        "viewSha256": view,
        "distanceErrorM": 0.125,
        "answer": {
            "schema": "sceno.model.scene-sight/v1",
            "projectId": ctx.project_id,
            "sceneId": ctx.scene_id,
            "of": {"revision": ctx.revision, "sceneDigest": ctx.take_sha256, "viewDigest": view},
            "question": hashlib.sha256(question.encode()).hexdigest(),
            "lines": [{"verdict": verdict, "complete": True, "met": []}, {"verdict": "occluded", "complete": False, "met": []}],
        },
    }


def test_native_sight_summary_uses_sample_counts_and_not_room_solid_angle() -> None:
    binding, dim = scenario()
    payload = native_payload(binding)
    found = features(binding, dim, {"sight": pack(binding, "sight", payload)})
    assert found["sightlineVisibility"].reading.value == 0.5
    assert found["sightlineEnclosure"].reading.value == 0.5
    assert found["clearSightlineDepth"].reading.value == 3
    assert found["clearSightlineDepth"].reading.interval == (2.875, 3.125)
    payload["answer"]["lines"][0]["verdict"] = "unknown"
    unknown = features(binding, dim, {"sight": pack(binding, "sight", payload)})
    assert unknown["sightlineVisibility"].reading.reason == "indeterminate"


def test_native_sight_rejects_stale_receipt_even_if_warm() -> None:
    old, dim = scenario()
    new, revised = scenario(revision=4)
    payload = native_payload(old)
    cache = FeatureCache()
    features(old, dim, {"sight": pack(old, "sight", payload)}, cache)
    with pytest.raises(Refusal, match="FEATURE_SCOPE"):
        features(new, revised, {"sight": pack(new, "sight", payload)}, cache)
    payload["question"] += " "
    with pytest.raises(Refusal, match="FEATURE_SCOPE"):
        features(old, dim, {"sight": pack(old, "sight", payload)}, cache)


def test_registered_image_adapter_uses_existing_depth_and_base_passes() -> None:
    binding, dim = scenario()
    scene: dict[str, Any] = {
        "id": "cuboid",
        "camera": {
            "worldFromCamera": [[1, 0, 0, 0], [0, 1, 0, 0], [0, 0, 1, 0], [0, 0, 0, 1]],
            "fx": 200,
            "fy": 200,
            "cx": 160,
            "cy": 120,
            "near": 0.01,
            "far": 20,
        },
        "objects": [
            {
                "id": 1,
                "name": "plane-box",
                "color": [0.25, 0.5, 1],
                "boxes": [
                    {"center": [0, 0, -6], "yawDeg": 0, "size": [20, 20, 2]},
                ],
            }
        ],
    }
    scene["revision"] = revision_of(scene)
    capture = analytic(scene, 320, 240)
    payload = registered_image(scene, capture, horizon_row=120, depth_error_m=0.01)
    found = features(binding, dim, {"image": pack(binding, "image", payload)})
    assert found["visualDepth"].reading.value == 5
    assert found["visualDepth"].reading.interval == (4.99, 5.01)
    assert found["linearGreen"].reading.value == 0.5
    assert found["relativeImageContrast"].reading.value == 0
    assert found["projectedHorizon"].reading.value == 0.5
    changed = deepcopy(scene)
    changed["camera"]["far"] = 21
    changed["revision"] = revision_of(changed)
    with pytest.raises(Refusal, match="REVISION_MISMATCH"):
        registered_image(changed, capture)


@pytest.mark.parametrize(
    ("family", "case_index", "edits", "refusal"),
    [
        ("space", 0, {"sizeM": [4, 3]}, "AFFECT_SHAPE"),
        ("space", 0, {"sizeM": [4, 3, True]}, "FEATURE_RANGE"),
        ("space", 0, {"sizeErrorM": [5, 0, 0]}, "FEATURE_RANGE"),
        (
            "lighting",
            4,
            {"input": {"pointM": [0, 0, 0], "normal": [0, 1, 0], "lamps": [[0, 0, 0, 5]], "occluders": [], "errorLx": 0}},
            "FEATURE_SOLVER",
        ),
        ("image", 9, {"size": [1024, 1024]}, "FEATURE_LIMIT"),
        ("image", 9, {"rgb": [[0, 0, 0]]}, "AFFECT_SHAPE"),
        ("image", 9, {"extra": "valence"}, "AFFECT_SHAPE"),
        ("motion", 16, {"samples": [["0", [1, 2]], ["0", [3, 4]]]}, "FEATURE_SHAPE"),
        ("timing", 17, {"cueMarks": [["at-end", "48000"]]}, "FEATURE_SCOPE"),
        ("timing", 17, {"cueMarks": [["same", "0"], ["same", "1"]]}, "FEATURE_SHAPE"),
        ("route", 3, {"interactions": [{"id": "person", "kind": "track"}]}, "AFFECT_SHAPE"),
    ],
)
def test_malformed_numerical_inputs_are_refused(family: str, case_index: int, edits: dict[str, Any], refusal: str) -> None:
    binding, dim = scenario()
    data = {**CASES[case_index]["data"], **edits}
    with pytest.raises(Refusal, match=refusal):
        features(binding, dim, {family: pack(binding, family, data)})


def test_bounds_missing_assets_and_scope() -> None:
    binding, dim = scenario()
    raw = pack(binding, "space", CASES[0]["data"])
    with pytest.raises(Refusal, match="JSON_REFUSED"):
        features(binding, dim, {"space": raw.replace(b"[4,3,5]", b"[NaN,3,5]")})
    with pytest.raises(Refusal, match="JSON_REFUSED"):
        features(binding, dim, {"space": b" " * (512 * 1024 + 1)})
    with pytest.raises(Refusal, match="FEATURE_FRAME"):
        features(binding, dim, {"space": raw.replace(b'"frame":"world"', b'"frame":"bogus"')})
    with pytest.raises(Refusal, match="FEATURE_SHAPE"):
        features(binding, dim, {"person": raw})
    with pytest.raises(Refusal, match="FEATURE_BASIS"):
        features(binding, dim, {"lighting": pack(binding, "lighting", CASES[8]["data"], basis="physically-measured")})
    with pytest.raises(Refusal, match="FEATURE_SCOPE"):
        features(ExposureBinding(replace(binding.context, project_id="another-project")), dim, {"space": raw})
    missing = features(binding, dim, {})
    assert all(f.reading.value is None and f.reading.reason and f.source is None for f in missing.values())
    assert len(missing) == 35


def test_native_binary_output_can_feed_feature_extraction() -> None:
    """Optional integration with the existing scene.sight FFI binary, under the same exposure."""
    solver = os.environ.get("SCENO_FEATURE_NATIVE")
    if solver is None:
        pytest.skip("set SCENO_FEATURE_NATIVE to a trusted existing sceno-native executable")
    binding, dim = scenario()
    ctx = binding.context

    # The existing fixture bridge encodes these virtual camera positions as non-solid.
    def marker(name: str, position: tuple[float, float, float]) -> SceneObject:
        return SceneObject(name, None, name, "test", "view", "camera", {}, position, (1, 1, 1), (0, 0, 0))

    camera, first, second = marker("start", (0, 0, 0)), marker("before", (0, 0, 3)), marker("after", (4, 0, 0))
    scene = Scene(ctx.scene_id, ctx.revision, "exhibition", (10, 10, 10), (camera, first, second))
    tensors, _ = question(scene, [(camera, first), (camera, second)])
    names, ends = tensors[0:2]
    offsets = struct.unpack(f"<{ends.shape[0]}I", ends.data)
    strings = [bytes(names.data[a:b]) for a, b in zip((0, *offsets[:-1]), offsets, strict=True)]
    original = scene.digest().encode()
    strings = [
        ctx.project_id.encode() if word == b"domain-curriculum" else ctx.take_sha256.encode() if word == original else word for word in strings
    ]
    cursor, index = 0, []
    for word in strings:
        cursor += len(word)
        index.append(cursor)
    pool = b"".join(strings)
    tensors[0] = Tensor(names.name, "u8", (len(pool),), pool)
    tensors[1] = Tensor(ends.name, "u32", ends.shape, struct.pack(f"<{len(index)}I", *index))
    path = Path(solver)
    with Program(path, sha256_hex(path.read_bytes())) as native:
        answer = json.loads(native.ask("scene.sight", tensors)["text_1"])
    data = {"question": bytes(tensors[-1].data).decode(), "answer": answer, "viewSha256": ctx.take_sha256, "distanceErrorM": 0}
    out = features(binding, dim, {"sight": pack(binding, "sight", data)})
    assert out["sightlineVisibility"].reading.value == 1
    assert out["clearSightlineDepth"].reading.value == 4


def test_registered_visual_transition_refuses_mismatched_dependencies() -> None:
    binding, dim = scenario()
    previous = sha256_hex("synthetic-before-image")
    current = sha256_hex("synthetic-after-image")
    data = {"size": [8, 8], "previous": [40] * 64, "current": [60] * 16 + [40] * 48, "previousSha256": previous, "currentSha256": current}
    raw = pack(binding, "visual-transition", data, deps=(previous, current))
    found = features(binding, dim, {"visual-transition": raw})["registeredImageChange"]
    assert found.reading.value == 1 / 4
    invalid = pack(binding, "visual-transition", data, deps=(previous,))
    with pytest.raises(Refusal, match="FEATURE_SCOPE"):
        features(binding, dim, {"visual-transition": invalid})


def test_replay_adapter_counts_emitted_marks_on_the_wall_clock() -> None:
    issues = {
        "first": Cue("first", 0, "time", TICKS // 4, ()),
        "chased": Cue("chased", 1, "time", 3 * TICKS // 4, ()),
    }
    show = Show(Timeline(Rate(24, 1), 2 * TICKS, None, {}, issues, sha256_hex("synthetic score"), {}))
    show.apply(Event("play", 0, "play"))
    show.advance(TICKS // 2)
    show.apply(Event("seek", TICKS // 2, "seek", to=TICKS))
    show.advance(TICKS)
    clock = Clock("replay-wall", "tick", Fraction(TICKS), None)
    assert sent_cues(show, Fraction(0), Fraction(TICKS), clock=clock) == [["fire-0", str(TICKS // 4)]]
    assert sent_cues(show, Fraction(0), Fraction(TICKS // 4), clock=clock) == []
    with pytest.raises(Refusal, match="FEATURE_SCOPE"):
        sent_cues(show, Fraction(0), Fraction(TICKS), clock=replace(clock, per_second=Fraction(1)))
