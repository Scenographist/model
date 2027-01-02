"""Provider wiring for the original Rain Cabinet rehearsal."""

import importlib
import json
import os
from dataclasses import replace
from fractions import Fraction
from pathlib import Path
from types import SimpleNamespace
from typing import Any

import pytest

from scenographist_ml.affect import features, ratings, study
from scenographist_ml.affect.handoff import Authority, Sources, assemble, compare, inspect, linked_element
from scenographist_ml.affect.schema import ExposureBinding, ExposureContext, Reading, bind_exposure
from scenographist_ml.canonical import Json, canonical, digest_of
from scenographist_ml.dimensions.timeline.clock import TICKS
from scenographist_ml.errors import Refusal

from ..features import test_features as feature_fixture
from ..research import test_retrieval as research_fixture
from .fixture import INSTRUMENT, PROJECT, SCALE, STUDIO, build, item_at, live, ref, request
from .pilot import concepts


@pytest.fixture
def dimensions_upstream(monkeypatch: pytest.MonkeyPatch) -> None:
    if not (prefix := os.environ.get("SCENO_AFFECT_HANDOFF_UPSTREAM")):
        pytest.skip("pinned sibling source drafts are optional in the narrow model review stack")
    result = Path(prefix).resolve(strict=True)
    package = importlib.import_module("scenographist_ml.dimensions")
    monkeypatch.setattr(package, "__path__", [*package.__path__, str(result / "ml/src/scenographist_ml/dimensions")])


def _blinded(*, standard_modality: str = "VR") -> tuple[study.StudyLedger, study.Study]:
    accepted: dict[str, ExposureBinding] = {}
    blocks = []
    before, after = (build(revision, standard_modality=standard_modality) for revision in (3, 4))
    for mode in ("standard", "low-stimulation"):
        arms = []
        for condition, source in (("reference", before), ("candidate-a", after), ("sham-control", before)):
            anchor = next(slot.exposure for slot in source.exposures if slot.path == mode)
            controlled = anchor if condition != "sham-control" else replace(anchor, scenario_id=mode + "-control", variant_value=mode + "-control")
            segment = replace(controlled, station_id=mode + "-stop1", room_id="zone-a", start=Fraction(3 * TICKS), end=Fraction(6 * TICKS))
            coordinates = {}
            for occasion, x in (("segment", segment), ("end", controlled)):
                identity = x.digest()
                coordinates[occasion] = identity
                accepted[identity] = bind_exposure(
                    x, project_id=PROJECT, dimensions=source.context.dimensions, graph=source.context.graph, clock_end=Fraction(12 * TICKS)
                )
            arms.append({"condition": condition, "source": "synthetic-" + condition, "neutral": condition == "reference", "exposures": coordinates})
        blocks.append(
            {
                "id": mode,
                "family": "rain-cabinet",
                "planned": 12,
                "fallbackFor": "standard" if mode == "low-stimulation" and standard_modality == "VR" else None,
                "arms": arms,
            }
        )
    raw: dict[str, Any] = {
        "schema": "scenographist-model.affect-study-protocol/v1",
        "id": "rain-cabinet-rehearsal",
        "synthetic": True,
        "instrument": INSTRUMENT,
        "locales": ["en-GB"],
        "minAge": 18,
        "prompts": [{"construct": "valence", "scale": SCALE}],
        "blocks": blocks,
        "breakMs": 2500,
        "collectUntilMs": 1_000_000,
        "retainUntilMs": 2_000_000,
        "evidenceSha256": digest_of("original synthetic Rain Cabinet scenario"),
        "rightsSha256": digest_of("synthetic-exhibit-rehearsal-rights"),
        "analysis": {
            "question": "Can the software publish a counterbalanced comparison for the Rain Cabinet?",
            "hypothesis": "Synthetic answers exercise the pipeline.",
            "estimand": "Direction of the within-assignment ordinal difference.",
            "direction": "two-sided",
            "primaryOccasion": "end",
            "primaryConstruct": "valence",
            "minCohort": 10,
            "bootstrapRounds": 200,
            "maxMissing": "1/4",
            "missingness": "Suppress incomplete cohorts.",
            "exclusions": "Only authenticated synthetic consenting volunteers.",
            "confounds": "Control room, route and modality within a block.",
            "sampleSizeBasis": "Two complete six-order cycles per mode, for software coverage.",
            "reference": "reference",
            "comparison": "candidate-a",
        },
    }
    protocol = study.read_protocol(canonical(raw), accepted=accepted, authorize=lambda *_: True)
    allocation = study.build(protocol, secret="01" * 32)
    clock = SimpleNamespace(now=100)
    ledger = study.StudyLedger(
        allocation,
        clock_ms=lambda: clock.now,
        authorize=lambda *_: True,
        eligible=lambda _, subject, locale, age: subject.startswith("synthetic-") and locale == "en-GB" and age == 18,
    )

    def choices(evaluate: bool) -> str:
        return canonical({"schema": "scenographist-model.affect-consent/v1", "evaluation": evaluate, "research": False, "training": False})

    first = allocation.assignments[0]
    assert (
        ledger.enroll(first.id, canonical(allocation.packet(first.id)), subject="synthetic-declined", locale="en-GB", choices=choices(False)) is False
    )
    for i, assigned in enumerate(allocation.assignments):
        identity = assigned.id
        assert (
            ledger.enroll(identity, canonical(allocation.packet(identity)), subject=f"synthetic-{i:08x}", locale="en-GB", choices=choices(True))
            is True
        )
        for visit in assigned.visits:
            # Independent fixed fixture labels for the blinded packets. These are never participant evidence.
            value = 3
            if visit.arm.condition == "candidate-a":
                value = 4 if assigned.block.id == "standard" else 2
            for occasion, binding in visit.arm.exposures:
                reading = Reading("valence", "present", protocol.prompts[0].scale, Fraction(value), None, ())
                ledger.record(identity, visit.id, occasion, actual=binding, readings=[reading] if occasion == "end" else None)
            clock.now += protocol.break_ms
    clock.now = protocol.collect_until_ms
    return ledger, allocation


def test_product_pilot_uses_exact_blinded_consent_ledger_and_live_ratings() -> None:
    ledger, allocation = _blinded()
    report = ratings.summarize(ledger)
    original = report.json()
    assert original["humanCount"] == 0 and original["synthetic"] is True
    assert len(allocation.assignments) == 24
    assert b"candidate-a" not in canonical(allocation.packet(allocation.assignments[0].id)).encode()
    scene = build(4, Sources(ratings=lambda _: report))
    auth = Authority(lambda *_: live(scene), lambda *_: True)
    order = assemble(request(scene), viewer=STUDIO, scene=scene, authority=auth)
    data: dict[str, Any] = order.read()
    found = data["beats"][2]["evidence"]["ratings"][0]
    assert found["cohortSize"] == 12 and found["interval"]["lower"] == "4"
    alternate: dict[str, Any] = assemble(
        request(scene, access=["quiet", "captions"]),
        viewer=STUDIO,
        scene=scene,
        authority=Authority(lambda *_: live(scene, immersive=False), lambda *_: True),
    ).read()
    assert alternate["beats"][2]["evidence"]["ratings"][0]["modality"] == "desktop"
    assigned = next(a for a in allocation.assignments if a.block.id == "standard")
    ledger.withdraw(assigned.id)
    with pytest.raises(Refusal, match="STUDY"):
        order.read()


def test_quiet_and_standard_share_the_desktop_take_but_keep_cohorts_separate() -> None:
    ledger, _ = _blinded(standard_modality="desktop")
    report = ratings.summarize(ledger)
    scene = build(4, Sources(ratings=lambda _: report), standard_modality="desktop")
    authority = Authority(lambda *_: live(scene), lambda *_: True)
    standard = assemble(request(scene), viewer=STUDIO, scene=scene, authority=authority)
    quiet = assemble(
        request(scene, mode="low-stimulation", access=["quiet", "captions", "step-free"]), viewer=STUDIO, scene=scene, authority=authority
    )
    a: dict[str, Any] = standard.read()
    b: dict[str, Any] = quiet.read()
    assert a["revision"] == b["revision"]
    assert a["selection"]["scenario"]["modality"] == b["selection"]["scenario"]["modality"] == "desktop"
    standard_reveal, quiet_reveal = a["beats"][2], b["beats"][2]
    assert standard_reveal["location"]["interval"] == quiet_reveal["location"]["interval"]
    assert [cue["channel"] for cue in standard_reveal["cues"]] == ["light", "audio"]
    assert [cue["channel"] for cue in quiet_reveal["cues"]] == ["light"]
    for reveal, witness in ((standard_reveal, "4"), (quiet_reveal, "2")):
        evidence = reveal["evidence"]
        (cell,) = evidence["ratings"]
        assert cell["cohortSize"] == 12
        assert cell["interval"]["lower"] == cell["interval"]["upper"] == witness
        assert not evidence["hypotheses"]
    summary: dict[str, Any] = compare(standard, quiet)
    assert summary["ratings"] == "separate-take-or-scenario"
    assert summary["prediction"] == "disabled"
    assert {beat["essentialId"] for beat in summary["beats"]} == {"entry", "threshold", "reveal", "exit"}


def test_product_pilot_uses_actual_sensory_and_qualified_research_providers() -> None:
    raw_evidence = research_fixture.envelope(research_fixture.example(), project=PROJECT)
    result = research_fixture.search(raw_evidence, project=PROJECT)
    assert result.status == "available"
    scene = build(3)
    report = concepts(scene)

    def measures(x: ExposureContext) -> features.FeatureReport:
        attached = bind_exposure(
            x, project_id=PROJECT, dimensions=scene.context.dimensions, graph=scene.context.graph, clock_end=Fraction(12 * TICKS)
        )
        fragment = feature_fixture.pack(
            attached,
            "lighting",
            {
                "kind": "point-source",
                "input": {
                    "pointM": [0, 0, 0],
                    "normal": [0, 1, 0],
                    "lamps": [[0, 2, 0, 400]],
                    "occluders": [],
                    "errorLx": 1,
                },
            },
        )
        # The source fragment names the fixture's approved world frame.
        wire = json.loads(fragment)
        wire["frame"] = "scene-world"
        return features.extract_features(
            attached,
            scene.context.dimensions,
            {"lighting": canonical(wire).encode()},
            authorize=lambda scope, family, source: scope == x and family == "lighting" and source.synthetic,
        )

    def research_for(x: ExposureContext) -> tuple[dict[str, Json], ...]:
        item = result.matches[0]
        body: dict[str, Json] = {
            "schema": "scenographist-model.affect-design-hypothesis/v1", "exposureSha256": x.digest(), "synthetic": True, "id": "cabinet-light-study",
            "intention": "calm", "channel": "sound", "applicability": "limited-transfer", "status": "qualified-reference",
            "citations": [{"item": item.item_id, "reference": item.reference, "revision": item.revision, "location": item.result_location,
                           "evidenceClass": item.evidence_class, "reportedDirection": item.direction}],
        }  # fmt: skip
        return ({**body, "sha256": digest_of(body)},)

    enriched = replace(scene, sources=Sources(features=measures, concepts=lambda _: report, hypotheses=research_for))
    packet = assemble(request(enriched), viewer=STUDIO, scene=enriched, authority=Authority(lambda *_: live(enriched), lambda *_: True))
    body: dict[str, Any] = packet.read()
    payload = body["beats"][2]["evidence"]
    light = next(row for row in payload["measurements"] if row["name"] == "illuminance")
    assert light["value"] == pytest.approx(100) and light["interval"] == pytest.approx([99, 101])
    assert payload["hypotheses"][0]["citations"][0]["reference"] == result.matches[0].reference
    assert linked_element(packet, view="plan", element_ref=ref("object", "plinth-b"), review_sha256=packet.sha256, generation=4)["beatId"] == "reveal"
    assert inspect(packet)["audience"] == "private-workspace"


def test_dimensional_inspector_uses_same_actual_element_and_independent_sheet_oracle(dimensions_upstream: None) -> None:
    inspector = importlib.import_module("scenographist_ml.dimensions.inspect")
    scenario = importlib.import_module("scenographist_ml.dimensions.scenarios")
    geometry = importlib.import_module("scenographist_ml.dimensions.projection.chain")
    routes = importlib.import_module("scenographist_ml.dimensions.projection.route")
    planner = importlib.import_module("scenographist_ml.planner.baseline")
    frames = importlib.import_module("scenographist_ml.dimensions.schema.model")
    captured = []
    for revision, expected in ((3, 5000), (4, 5500)):
        scene = build(revision)
        r = scene.journey.journey.revision
        scope = planner.Revision(r.scene, r.number, r.take_digest)
        digest = r.graph_digest
        route = routes.Branch("standard", "route-standard", "scene-world", ((-7.0, 0.0, -1.0), (7.0, 0.0, -1.0)), digest)
        scale = geometry.Rigid("sheet-50", "rain-paper", "scene-world", ((1.0, 0.0, 0.0), (0.0, 0.0, 1.0)), 50.0, (0.0, 0.0, 0.0), digest)
        inputs = frozenset({"plinth-b", "prism-reveal", "plan-frame", "route", "visitor-mode", "score-time"})
        access = scenario.Access(PROJECT, "inspect", r.take, scope, r.policy, 1000, inputs, frozenset())
        gate = scenario.Gate(access, lambda value=access: value, lambda: 10)
        axis = frames.Variant("visitor-mode", "Visitor mode", ("standard", "low-stimulation"), None, "known", ())
        from_fixture = next(node for node in item_at(revision)["scene"]["objects"] if node["id"] == "plinth-b")
        x = round(from_fixture["position"]["x"] * 1000)
        assert x == expected
        element = inspector.Element("plinth-b", (x, 0, 0), False, "prism-reveal", 6 * TICKS)
        authored = inspector.InspectionScene(PROJECT, r.take, scope, route, scale, None, (element,), axis)
        selection = inspector.Request(r.take, r.number, 4, inspector.Selection("plan", "plinth-b"), 6 * TICKS, "standard")
        inspected = inspector.inspect(authored, selection, gate, current=lambda value=selection: value)
        captured.append(inspected.plan_mm)
        packet = assemble(request(scene), viewer=STUDIO, scene=scene, authority=Authority(lambda *_, value=scene: live(value), lambda *_: True))
        linked = linked_element(packet, view="plan", element_ref=ref("object", inspected.element), review_sha256=packet.sha256, generation=4)
        assert linked["beatId"] == "reveal"
    assert captured == [(100.0, 0.0), (110.0, 0.0)]
