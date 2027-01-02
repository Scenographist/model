import json
from collections import Counter
from dataclasses import replace
from itertools import permutations
from typing import Any

import pytest

from scenographist_ml.affect.dataset import Custody, ProjectionRights, StudySource, independent_offer, open_dataset, reservation
from scenographist_ml.affect.dataset.catalogue import DOMAINS, MAX_CATALOGUE_BYTES, MAX_SOURCE_BYTES, Asset
from scenographist_ml.affect.dataset.geometry import Geometry, _normalize, near_duplicate
from scenographist_ml.affect.dataset.split import Trace, connected, place
from scenographist_ml.affect.study import build
from scenographist_ml.canonical import canonical
from scenographist_ml.errors import Refusal
from scenographist_ml.ingest.projection import read_projection
from scenographist_ml.ingest.store import ProjectionStore
from tests.affect.study.helpers import SECRET, FixtureClock, enroll, fixture, reading

from .helpers import GOLD, ROOT, atlas, catalogue_wire, opened, permits, read, sha, wire


def test_atlas_physical_oracle_uses_original_frozen_scenes() -> None:
    dataset = opened()
    exported = json.loads(dataset.manifest())
    assert len(exported["entries"]) == 24
    assert {e["domain"] for e in exported["entries"]} == set(DOMAINS)
    assert Counter({name: len({s.entry.family for s in dataset.sources if s.entry.domain == name}) for name in DOMAINS}) == dict.fromkeys(DOMAINS, 2)
    assert Counter(s.entry.family for s in dataset.sources).values() and all(
        v == 2 for v in Counter(s.entry.family for s in dataset.sources).values()
    )
    assert exported["humanLabels"] == 0 and exported["synthetic"] is True
    assert sha(wire({k: v for k, v in exported.items() if k != "sha256"})) == exported["sha256"]
    assert dataset.manifest() == opened().manifest()

    # Independent reference, from the room and route inputs, without the graph measurement implementation.
    one = next(s for s in exported["entries"] if s["id"] == "mica-cabinet-1")
    two = next(s for s in exported["entries"] if s["id"] == "mica-cabinet-2")
    assert one["reference"] == {
        "roomEnvelopeM3": str(20 * 14 * 6),
        "routeLegLengthsSquaredMm2": [5_000_000, 16_000_000, 5_000_000],
        "materialColoursSRGB": ["#94654a"],
        "timeCueTicks": [96_000, 240_000],
        "controlledScoreParameters": ["gain", "intensity"],
    }
    assert two["reference"]["routeLegLengthsSquaredMm2"] == [8_000_000, 16_000_000, 8_000_000]
    assert two["reference"]["timeCueTicks"] == [144_000, 288_000]
    assert one["exposure"]["scenario"]["value"] == "1/4" and two["exposure"]["scenario"]["value"] == "1/2"
    assert one["exposure"]["graphSha256"] != two["exposure"]["graphSha256"]
    dataset.validate(dataset.manifest().encode(), expected_sha256=exported["sha256"])


def test_reservations_modes_locales_and_byte_stable_artifacts() -> None:
    dataset = opened()
    body = json.loads(dataset.manifest())
    held_families = {e["family"] for e in body["entries"] if e["partition"] == "holdout"}
    assert {"ore-gallery", "rain-loggia", "cairn-network"} <= held_families
    assignments = {e["id"]: e["partition"] for e in body["entries"]}
    assert set(assignments.values()) == {"development", "validation", "holdout"}
    assert "VR" in body["partitionProfile"]["holdout"]["modality"]["outOfDevelopment"]
    with pytest.raises(Refusal, match="DATASET_HOLDOUT"):
        dataset.model_inputs("holdout")
    for family in {s.entry.family for s in dataset.sources}:
        assert len({assignments[s.entry.id] for s in dataset.sources if s.entry.family == family}) == 1
    shuffled = catalogue_wire()
    shuffled["entries"].reverse()
    assert opened(shuffled).placements == dataset.placements
    assert reservation(dataset) == json.loads((ROOT / "dataset/session09-reservation.v1.json").read_bytes())
    assert all(shard.stat().st_size <= 512 * 1024 for shard in GOLD.glob("*.json"))


def test_connected_components_include_asset_variants_repeat_visitors_and_withheld_bridges() -> None:
    dataset = opened()
    active = {s.entry.family: s for s in dataset.sources}
    a, b, c, d = (active[k] for k in ("mica-cabinet", "linen-atrium", "cairn-network", "daybreak-court"))
    family_a = replace(a.entry, assets=(Asset("clean", "2" * 64, "1" * 64),))
    family_b = replace(b.entry, assets=(Asset("crop", "3" * 64, "1" * 64),))
    subjects = (
        Trace("one", family_b.id, "9" * 64, "en-GB", "d" * 64, "end"),
        Trace("two", c.entry.id, "9" * 64, "en-GB", "e" * 64, "end"),
    )
    # Without the locale/modality or asset relation these geometries stand apart.
    entries = [family_a, family_b, c.entry, d.entry]
    shapes = {s.entry.id: s.geometry for s in (a, b, c, d)}
    components = connected(entries, shapes, subjects)
    independent = ({family_a.id, family_b.id, c.entry.id, "one", "two"}, {d.entry.id})
    assert {frozenset(key for key, root in components.items() if root == group) for group in components.values()} == {
        frozenset(group) for group in independent
    }
    placements = place(dataset.catalogue.split, entries, shapes, subjects)
    assert {placements[k].partition for k in independent[0]} == {"holdout"}
    # A withheld external alias preserves the metadata linkage without opening its payload.
    dead = replace(family_b, withdrawn=True)
    family_c = replace(c.entry, assets=(Asset("proxy", "4" * 64, "3" * 64),))
    held = (family_a, family_c, d.entry)
    surviving = {key: geometry for key, geometry in shapes.items() if key != dead.id}
    dropped = place(dataset.catalogue.split, held, surviving, (), metadata=(*held, dead))
    assert dead.id not in dropped
    assert dropped[family_a.id] == dropped[family_c.id]
    assert dropped[family_a.id].partition == "holdout"


def test_renamed_translated_variant_matches_independent_layout_oracle() -> None:
    first = Geometry(
        (20_000, 6_000, 14_000),
        _normalize(
            (
                ("box", (1000, 0, 5000), (500, 1400, 800)),
                ("box", (3000, 750, 2500), (600, 700, 500)),
                ("wall", (8000, 1500, 4000), (3200, 3000, 200)),
            )
        ),
        {},
    )
    changed = Geometry(
        (20_200, 6_000, 14_000),
        _normalize(
            (
                ("wall", (18_000, 3500, 13_820), (3200, 3000, 200)),
                ("box", (13_010, 2750, 12_500), (600, 700, 500)),
                ("box", (11_000, 2000, 15_000), (500, 1400, 800)),
            )
        ),
        {},
    )
    # Exhaustive small matching independent of the augmenting-path implementation.
    assert any(
        all(
            k1 == k2 and max(abs(x - y) for x, y in zip((*p1, *s1), (*p2, *s2), strict=True)) <= 250
            for (k1, p1, s1), (k2, p2, s2) in zip(first.boxes, trial, strict=True)
        )
        for trial in permutations(changed.boxes)
    )
    assert near_duplicate(first, changed)
    assert not near_duplicate(first, replace(changed, bounds=(20_251, 6000, 14_000)))


def test_deny_before_read_reject_poison_and_invalidate_old_exports() -> None:
    data = catalogue_wire()
    sources = atlas()["sources"]
    e = data["entries"][0]
    raw = wire(data)
    rights = permits(data)
    rights.allowed.pop(next(pair for pair in rights.allowed if pair[0] == e["id"]))
    requested = []

    def loader(digest: str) -> bytes:
        requested.append(digest)
        return wire(sources[digest])

    dataset = open_dataset(raw, expected_sha256=sha(raw), project=data["project"], purpose="evaluation", rights=rights, load=loader)
    assert e["sourceSha256"] not in requested
    assert len(dataset.sources) == 23 and json.loads(dataset.manifest())["excluded"] == {"purpose-or-rights": 1}
    with pytest.raises(Refusal, match="AFFECT_SHAPE"):
        open_dataset(raw, expected_sha256=sha(raw), project=data["project"], purpose="training", rights=rights, load=loader)
    with pytest.raises(Refusal, match="DATASET_POISON"):
        open_dataset(raw, expected_sha256="0" * 64, project=data["project"], purpose="evaluation", rights=rights, load=loader)
    with pytest.raises(Refusal, match="DATASET_POISON"):
        open_dataset(raw, expected_sha256=sha(raw), project=data["project"], purpose="evaluation", rights=permits(data), load=lambda _: b"{}")
    with pytest.raises(Refusal, match="DATASET_LIMIT"):
        open_dataset(
            raw,
            expected_sha256=sha(raw),
            project=data["project"],
            purpose="evaluation",
            rights=permits(data),
            load=lambda _: b"x" * (MAX_SOURCE_BYTES + 1),
        )
    with pytest.raises(Refusal, match="DATASET_LIMIT"):
        open_dataset(
            b"x" * (MAX_CATALOGUE_BYTES + 1), expected_sha256=sha(raw), project=data["project"], purpose="evaluation", rights=rights, load=loader
        )

    valid = dataset.manifest()
    altered = json.loads(valid)
    altered["entries"][0]["partition"] = "alien-partition"
    altered["sha256"] = sha(wire({k: v for k, v in altered.items() if k != "sha256"}))
    with pytest.raises(Refusal, match="DATASET_POISON"):
        dataset.validate(wire(altered), expected_sha256=altered["sha256"])
    dropped = dataset.revoke(dataset.sources[0].entry.id)
    invalidated = dropped["invalidatedManifestSha256"]
    assert isinstance(invalidated, list) and json.loads(valid)["sha256"] in invalidated
    assert dropped["state"] == "withdrawn"
    assert dropped == dataset.revoke(dataset.sources[0].entry.id)
    with pytest.raises(Refusal, match="DATASET_REVOKED"):
        dataset.model_inputs("development")
    other = opened(data, rights=rights)
    rights.revision += 1
    with pytest.raises(Refusal, match="DATASET_REVOKED"):
        other.manifest()


@pytest.mark.parametrize("attack", ("training-purpose", "human-label", "rebound-exposure", "withheld"))
def test_closed_intake_adversaries(attack: str) -> None:
    data = catalogue_wire()
    entry = data["entries"][0]
    if attack == "training-purpose":
        entry["purposes"] = ["training"]
        with pytest.raises(Refusal, match="AFFECT_SHAPE"):
            opened(data)
    if attack == "human-label":
        entry["reportedEmotion"] = "joy"
        with pytest.raises(Refusal, match="AFFECT_SHAPE"):
            opened(data)
    if attack == "rebound-exposure":
        entry["exposure"] = {**entry["exposure"], "stationId": "absent-station"}
        with pytest.raises(Refusal, match="AFFECT_COORDINATE"):
            opened(data)
    if attack == "withheld":
        entry["withdrawn"] = True
        rights = permits(data)
        dataset = opened(data, rights=rights)
        assert not any(id == entry["id"] for id, _, _ in rights.checked)
        assert json.loads(dataset.manifest())["excluded"] == {"withdrawn": 1}


def test_rights_projection_and_revocation_feed_are_used() -> None:
    data = catalogue_wire({"mica-cabinet"})
    entry = read(data).entries[0]
    text = "Synthetic dataset admission receipt."
    projected = {
        "schema": "sceno.model.research-projection/v1",
        "fixture": True,
        "project": data["project"],
        "use": "evaluate",
        "epoch": 5,
        "issuedAt": 5,
        "expiresAt": 100,
        "items": [
            {
                "id": "c_" + "1" * 32,
                "subject": "2" * 64,
                "kind": "claim",
                "canonicalId": f"affect-dataset:{entry.id}",
                "revision": "1",
                "locator": {"source": "synthetic", "startLine": None, "endLine": None, "revision": "1"},
                "text": text,
                "textSha256": sha(text.encode()),
                "sources": [entry.admission_digest()],
                "corrections": [],
                "license": "original-fixture",
                "classification": ["public"],
                "conflictGroup": None,
                "verification": "unverified",
                "expiresAt": 100,
            }
        ],
    }
    raw = canonical({**projected, "digest": sha(wire(projected))}).encode()
    projection = read_projection(raw, project=data["project"], use="evaluate", now_ms=10)
    store = ProjectionStore()
    store.receive(projection)
    rights = ProjectionRights(store, projection, project=data["project"], clock_ms=lambda: 10)
    raw_catalogue = wire(data)
    dataset = open_dataset(
        raw_catalogue,
        expected_sha256=sha(raw_catalogue),
        project=data["project"],
        purpose="evaluation",
        rights=rights,
        load=lambda digest: wire(atlas()["sources"][digest]),
    )
    assert [s.entry.id for s in dataset.sources] == [entry.id]
    assert dataset.sources[0].receipt == "2" * 64
    store.revoke(data["project"], 6)
    with pytest.raises(Refusal, match=r"NOT_HELD|STALE_EPOCH"):
        dataset.manifest()


def test_study_scope_participant_custody_and_invalidation() -> None:
    protocol = fixture(4)
    clock = FixtureClock()
    ledger = clock.make(build(protocol, secret=SECRET))
    id = enroll(ledger, 0)
    visit = ledger.study.assignment(id).visits[0]
    binding = visit.arm.binding("baseline")
    ledger.record(id, visit.id, "baseline", actual=binding, readings=[reading(protocol, 5)])
    clock.now = protocol.collect_until_ms
    payload = {
        "schema": "scenographist-model.affect-dataset-source/v1",
        "clockEnd": "144000",
        "graph": json.loads((ROOT / "schema/graph.v1.json").read_bytes()),
        "dimensions": json.loads((ROOT / "schema/dimensions.v1.json").read_bytes()),
    }
    data: dict[str, Any] = catalogue_wire({"mica-cabinet"})
    row = data["entries"][0]
    digest = sha(wire(payload))
    data["project"] = binding.context.project_id
    data["entries"] = [{**row, "exposure": binding.context.to_json(), "sourceSha256": digest}]
    study = StudySource(ledger, lambda _protocol, _subject: "9" * 64)
    dataset = opened(data, payloads={digest: payload}, studies=(study,))
    with pytest.raises(Refusal, match="DATASET_CUSTODY"):
        dataset.manifest()
    private = json.loads(dataset.manifest(custody=True))
    traces = [e for e in private["entries"] if e["kind"] == "authorized-synthetic-study-metadata"]
    assert len(traces) == 1 and traces[0]["consent"]["purposes"] == ["evaluation"]
    assert traces[0]["consent"]["ledgerSha256"] == protocol.digest()
    assert "9" * 64 not in canonical(private) and "readings" not in canonical(private)
    inputs = dataset.model_inputs(dataset.placements[traces[0]["id"]].partition)
    assert len(inputs) == 1 and set(inputs[0]) == {"exposureSha256", "modality", "reference", "intention"}
    ledger.withdraw(id)
    with pytest.raises(Refusal, match="STUDY_INVALIDATED"):
        dataset.manifest(custody=True)


def test_independent_handoff_separates_custody_and_refuses_exposed_twins() -> None:
    dev = opened(catalogue_wire({"mica-cabinet", "linen-atrium"}))
    candidate = opened(catalogue_wire({"ore-gallery", "rain-loggia"}))
    options: dict[str, Any] = {
        "exposed": (dev,),
        "custody": Custody("external-author", "external-custodian", "external-scorer", "external-reviewer", "a" * 64, "f" * 64),
        "builders": frozenset({"builder-one"}),
        "authorize": lambda *_: True,
    }
    result = independent_offer(candidate, **options)
    assert result["state"] == "ready-for-independent-review" and result["independentlyQualified"] is False
    commits = result["commitments"]
    assert isinstance(commits, list) and len(commits) == 2
    assert "f" * 64 not in canonical(result) and "ore-gallery" not in canonical(result)
    with pytest.raises(Refusal, match="DATASET_HOLDOUT_LEAK"):
        independent_offer(candidate, **{**options, "exposed": (candidate, dev)})
    with pytest.raises(Refusal, match="DATASET_HOLDOUT"):
        independent_offer(candidate, **{**options, "authorize": lambda *_: False})
    with pytest.raises(Refusal, match="DATASET_HOLDOUT"):
        independent_offer(candidate, **{**options, "builders": frozenset({"external-author"})})


def test_epoch_change_and_product_substitution_never_release_partials() -> None:
    data = catalogue_wire({"ore-gallery"})
    rights = permits(data)
    raw = wire(data)
    opened_sources = []

    def interrupted(digest: str) -> bytes:
        opened_sources.append(digest)
        rights.revision += 1
        return wire(atlas()["sources"][digest])

    with pytest.raises(Refusal, match="DATASET_REVOKED"):
        open_dataset(raw, expected_sha256=sha(raw), project=data["project"], purpose="evaluation", rights=rights, load=interrupted)
    assert len(opened_sources) == 1
    with pytest.raises(Refusal, match="DATASET_POISON"):
        opened({**data, "productCommit": "1" * 40})
    duplicate = {**data, "entries": [data["entries"][0], data["entries"][0]]}
    with pytest.raises(Refusal, match="DATASET_POISON"):
        opened(duplicate)


def test_published_manifest_bytes_reproduce_and_reissued_receipt_revokes() -> None:
    catalogue = catalogue_wire()
    rights = permits(catalogue)
    dataset = opened(catalogue, rights=rights)
    published = json.loads((ROOT / "dataset/manifest.v1.json").read_bytes())
    assert canonical(published) == dataset.manifest()
    entry = dataset.sources[0].entry
    rights.allowed[(entry.id, entry.admission_digest())] = "d" * 64
    with pytest.raises(Refusal, match="DATASET_REVOKED"):
        dataset.manifest()
