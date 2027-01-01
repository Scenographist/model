import hashlib
import json
from copy import deepcopy
from fractions import Fraction
from pathlib import Path
from typing import Any

import pytest

from scenographist_ml.affect.schema import (
    AffectHypothesis,
    AffectObservation,
    AffectTarget,
    AggregateEstimate,
    EvidenceRef,
    ExperienceRating,
    ExposureBinding,
    bind_exposure,
    read_evidence_ref,
    read_exposure,
    read_record,
)
from scenographist_ml.canonical import digest_of
from scenographist_ml.dimensions.schema.model import read as read_dimensions
from scenographist_ml.errors import Refusal

ROOT = Path(__file__).resolve().parents[4] / "contracts/experience/affect/schema"


def load(name: str) -> Any:
    return json.loads((ROOT / f"{name}.v1.json").read_text())


def independent_digest(value: Any) -> str:
    # The fixture has only safe integral JSON numbers. It uses exact strings for fractions.
    wire = json.dumps(value, ensure_ascii=False, sort_keys=True, separators=(",", ":"))
    return hashlib.sha256(wire.encode()).hexdigest()


def from_wire(context: dict[str, Any], graph: dict[str, Any] | None = None, dimensions: dict[str, Any] | None = None) -> ExposureBinding:
    return bind_exposure(
        read_exposure(json.dumps(context)),
        project_id="project-1",
        graph=graph if graph is not None else load("graph"),
        dimensions=read_dimensions(dimensions if dimensions is not None else load("dimensions")),
        clock_end=Fraction(144000),
    )


def fixture(name: str, modality: str = "physical") -> dict[str, Any]:
    cases: list[dict[str, Any]] = load("cases")
    return next(case for case in cases if case["record"]["id"] == f"{modality}-{name}")


def allow(_: EvidenceRef, _kind: str, _digest: str) -> bool:
    return True  # fixture-only authority for tests unrelated to the permission boundary


EXAMPLE_TYPES = {
    "affect-target": AffectTarget,
    "affect-observation": AffectObservation,
    "affect-hypothesis": AffectHypothesis,
    "aggregate-estimate": AggregateEstimate,
    "experience-rating": ExperienceRating,
}


@pytest.mark.parametrize("case", load("cases"), ids=lambda c: c["record"]["id"])
def test_frozen_records_match_the_independent_digest_oracle(case: dict[str, Any]) -> None:
    original = case["record"]
    binding = from_wire(original["exposure"])
    expected = case["contentSha256"]
    digest = case["sha256"]
    assert independent_digest(original) == digest
    assert independent_digest({k: v for k, v in original.items() if k != "evidence"}) == expected

    def approved(ref: EvidenceRef, kind: str, content_sha: str) -> bool:
        return ref.id in {entry["id"] for entry in original["evidence"]} and kind == original["kind"] and content_sha == expected

    record = read_record(json.dumps(original), binding=binding, authorize_evidence=approved)
    assert type(record) is EXAMPLE_TYPES[original["kind"]]
    assert record.content_digest() == expected
    assert record.digest() == digest
    assert json.loads(json.dumps(record.to_json())) == original
    assert read_record(json.dumps(record.to_json()), binding=binding, authorize_evidence=approved) == record
    assert binding.context.digest() == independent_digest(original["exposure"])
    for value, reference in zip(original["evidence"], record.evidence, strict=True):
        assert reference.digest() == independent_digest(value)
        assert (
            read_evidence_ref(json.dumps(value), binding=binding, record_kind=record.kind, content_sha256=expected, authorize_evidence=approved)
            == reference
        )


def test_property_original_scale_round_trips_at_exact_rational_points() -> None:
    # Exercise multiple granularities, negative origins, both polarities and every grid point.
    case = fixture("report")["record"]
    binding = from_wire(case["exposure"])
    case["readings"] = case["readings"][:1]
    for origin in (-7, -1, 0, 3):
        for denominator in (2, 3, 5, 11):
            for polarity in ("higher-more", "higher-less"):
                step = Fraction(1, denominator)
                reading = case["readings"][0]
                reading["scale"] = {
                    "kind": "ordinal",
                    "unit": "one",
                    "lower": str(origin),
                    "upper": str(origin + 2),
                    "step": str(step),
                    "polarity": polarity,
                }
                for index in range(2 * denominator + 1):
                    reading["value"] = str(origin + index * step)
                    record = read_record(json.dumps(case), binding=binding, authorize_evidence=allow)
                    assert record.to_json()["readings"] == case["readings"]
                    assert record.digest() == independent_digest(case)
                reading["value"] = str(origin + step / 2)
                with pytest.raises(Refusal, match="AFFECT_VALUE"):
                    read_record(json.dumps(case), binding=binding, authorize_evidence=allow)


def test_experience_records_cannot_switch_provenance_by_copying_values() -> None:
    case = fixture("report")["record"]
    binding = from_wire(case["exposure"])
    source = deepcopy(case)
    source["kind"], source["state"] = "affect-target", "authored"
    with pytest.raises(Refusal, match="AFFECT_EVIDENCE"):
        read_record(json.dumps(source), binding=binding, authorize_evidence=allow)
    source["evidence"][0]["kind"] = "author-intent"
    assert isinstance(read_record(json.dumps(source), binding=binding, authorize_evidence=allow), AffectTarget)
    assert independent_digest(source) != independent_digest(case)
    source["state"] = "self-reported"
    with pytest.raises(Refusal, match="AFFECT_STATE"):
        read_record(json.dumps(source), binding=binding, authorize_evidence=allow)


@pytest.mark.parametrize("name", ["report", "aggregate", "lux"])
def test_fake_or_altered_records_cannot_reuse_a_real_decision(name: str) -> None:
    case = fixture(name)
    body, signature = case["record"], case["contentSha256"]
    binding = from_wire(body["exposure"])

    def selected(ref: EvidenceRef, kind: str, digest: str) -> bool:
        return (ref.source.digest, kind, digest) == (body["evidence"][0]["source"]["digest"], body["kind"], signature)

    assert read_record(json.dumps(body), binding=binding, authorize_evidence=selected).content_digest() == signature
    modified = deepcopy(body)
    modified["id"] = "invented"
    with pytest.raises(Refusal, match="AFFECT_EVIDENCE"):
        read_record(json.dumps(modified), binding=binding, authorize_evidence=selected)
    with pytest.raises(Refusal, match="AFFECT_EVIDENCE"):
        read_record(json.dumps(body), binding=binding, authorize_evidence=lambda *_: False)


@pytest.mark.parametrize(
    ("field", "invalid", "code"),
    [
        ("projectId", "other-tenant", "AFFECT_SCOPE"),
        ("sceneId", "other-scene", "AFFECT_SCOPE"),
        ("revision", 4, "AFFECT_REVISION"),
        ("takeId", "take-2", "AFFECT_REVISION"),
        ("takeSha256", "0" * 64, "AFFECT_REVISION"),
        ("graphSha256", "0" * 64, "AFFECT_REVISION"),
        ("policySha256", "0" * 64, "AFFECT_POLICY"),
        ("routeId", "another-route", "AFFECT_EXPOSURE"),
        ("roomId", "zone-b", "AFFECT_EXPOSURE"),
        ("stationId", "stop-2", "AFFECT_EXPOSURE"),
        ("scenario", {"id": "mismatch", "variantId": "soundscape", "value": "quiet", "unit": None}, "AFFECT_EXPOSURE"),
        ("clock", {"id": "show", "start": "1", "end": "2"}, "AFFECT_EXPOSURE"),
        ("instrument", {"id": "other", "version": "1", "sha256": "7" * 64}, "AFFECT_EXPOSURE"),
        ("modality", "VR", "AFFECT_PRESENTATION"),
    ],
)
def test_context_mismatch_refuses_before_checking_evidence(field: str, invalid: object, code: str) -> None:
    body = fixture("report")["record"]
    binding = from_wire(body["exposure"])
    body["exposure"][field] = invalid

    def never(*_: object) -> bool:
        pytest.fail("rights callback should not see the wrong scope")

    with pytest.raises(Refusal, match=code):
        read_record(json.dumps(body), binding=binding, authorize_evidence=never)


def test_an_evidence_record_must_belong_to_this_exact_exposure() -> None:
    body = fixture("report")["record"]
    binding = from_wire(body["exposure"])
    record = body["evidence"][0]
    record["projectId"] = "other-tenant"
    with pytest.raises(Refusal, match="AFFECT_SCOPE"):
        read_record(json.dumps(body), binding=binding, authorize_evidence=allow)
    record["projectId"] = body["exposure"]["projectId"]
    record["exposureSha256"] = independent_digest(fixture("report", "desktop")["record"]["exposure"])
    with pytest.raises(Refusal, match="AFFECT_EXPOSURE"):
        read_record(json.dumps(body), binding=binding, authorize_evidence=allow)


@pytest.mark.parametrize(
    ("overrides", "code"),
    [
        ({"routeId": "missing-route"}, "AFFECT_COORDINATE"),
        ({"stationId": "stop-2"}, "AFFECT_COORDINATE"),
        ({"roomId": "zone-b"}, "AFFECT_COORDINATE"),
        ({"clock": {"id": "other", "start": "0", "end": "48000"}}, "AFFECT_CLOCK"),
        ({"clock": {"id": "show", "start": "1/2", "end": "1"}}, "AFFECT_CLOCK"),
        ({"clock": {"id": "show", "start": "0", "end": "144001"}}, "AFFECT_CLOCK"),
        ({"clock": {"id": "show", "start": "12", "end": "12"}}, "AFFECT_CLOCK"),
        ({"scenario": {"id": "choice", "variantId": "soundscape", "value": "playful", "unit": None}}, "AFFECT_SCENARIO"),
        ({"scenario": {"id": "numeric", "variantId": "gain", "value": "2", "unit": "one"}}, "AFFECT_SCENARIO"),
        ({"scenario": {"id": "numeric", "variantId": "gain", "value": "1/2", "unit": "m"}}, "AFFECT_SCENARIO"),
    ],
)
def test_binding_refuses_invalid_coordinates_in_the_existing_graph(overrides: dict[str, Any], code: str) -> None:
    scope = load("exposures")[0] | overrides
    with pytest.raises(Refusal, match=code):
        from_wire(scope)


def test_tampered_graph_or_denied_stop_cannot_bind() -> None:
    graph, context, dims = load("graph"), load("exposures")[0], load("dimensions")
    stop = next(item for item in graph["entities"] if item["kind"] == "stop" and item["nativeKey"] == "stop-1")
    stop["grant"]["status"] = "revoked"
    with pytest.raises(Refusal, match="AFFECT_REVISION"):
        from_wire(context, graph=graph)
    # Re-sealing an updated graph does not turn its denied stop into an authorized one.
    changed = digest_of({k: v for k, v in graph.items() if k != "digest"})
    graph["digest"] = dims["graph"]["digest"] = context["graphSha256"] = changed
    with pytest.raises(Refusal, match="AFFECT_COORDINATE"):
        from_wire(context, graph=graph, dimensions=dims)


@pytest.mark.parametrize(
    ("field", "invalid", "code"),
    [
        ("value", "NaN", "NUMBER_REFUSED"),
        ("value", float("inf"), "JSON_REFUSED"),
        ("value", True, "NUMBER_NOT_TEXT"),
        ("value", "2", "AFFECT_VALUE"),
        ("state", "not-sure", "AFFECT_SHAPE"),
        ("construct", "happiness-universal", "AFFECT_SHAPE"),
        ("scale", {"kind": "ordinal", "unit": "one", "lower": "1", "upper": "5", "step": "3", "polarity": "higher-more"}, "AFFECT_SCALE"),
        ("scale", {"kind": "continuous", "unit": "m", "lower": "-1", "upper": "1", "step": None, "polarity": "higher-more"}, "AFFECT_SCALE"),
        ("scale", {"kind": "continuous", "unit": "one", "lower": "1", "upper": "1", "step": None, "polarity": "higher-more"}, "AFFECT_SCALE"),
        ("reason", "opt-out", "AFFECT_VALUE"),
        ("state", "withheld", "AFFECT_VALUE"),
    ],
)
def test_malformed_scales_and_rating_states(field: str, invalid: object, code: str) -> None:
    body = fixture("report")["record"]
    binding = from_wire(body["exposure"])
    body["readings"][0][field] = invalid
    with pytest.raises(Refusal, match=code):
        read_record(json.dumps(body), binding=binding, authorize_evidence=allow)


def test_no_cross_category_conflict_or_missing_interval_is_accepted() -> None:
    body = fixture("conflict")["record"]
    binding = from_wire(body["exposure"])
    body["evidence"][1]["kind"] = "visitor-report"
    with pytest.raises(Refusal, match="AFFECT_EVIDENCE"):
        read_record(json.dumps(body), binding=binding, authorize_evidence=allow)
    aggregate = fixture("aggregate")["record"]
    aggregate["intervals"] = []
    with pytest.raises(Refusal, match="AFFECT_AGGREGATE"):
        read_record(json.dumps(aggregate), binding=binding, authorize_evidence=allow)


def test_duplicate_fields_unicode_and_payload_limits() -> None:
    body = fixture("conflict")["record"]
    binding = from_wire(body["exposure"])
    original = json.dumps(body)
    for raw, code in ((original.replace("{", '{"id":"duplicate",', 1), "JSON_REFUSED"), (original + " " * 65536, "JSON_REFUSED")):
        with pytest.raises(Refusal, match=code):
            read_record(raw, binding=binding, authorize_evidence=allow)
    body["rationale"] = "hidden\u202e control"
    with pytest.raises(Refusal, match="AFFECT_SHAPE"):
        read_record(json.dumps(body), binding=binding, authorize_evidence=allow)
    body["displayName"] = "not allowed"
    with pytest.raises(Refusal, match="AFFECT_SHAPE"):
        read_record(json.dumps(body), binding=binding, authorize_evidence=allow)


def test_a_validly_sealed_graph_cannot_substitute_the_selected_take_snapshot() -> None:
    graph, context, dims = load("graph"), load("exposures")[0], load("dimensions")
    take = next(item for item in graph["entities"] if item["kind"] == "take" and item["nativeKey"] == "take-1")
    take["properties"]["snapshotDigest"] = "0" * 64
    changed = digest_of({k: v for k, v in graph.items() if k != "digest"})
    graph["digest"] = dims["graph"]["digest"] = context["graphSha256"] = changed
    with pytest.raises(Refusal, match="AFFECT_REVISION"):
        from_wire(context, graph=graph, dimensions=dims)
