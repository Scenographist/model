import json
from dataclasses import replace
from pathlib import Path
from typing import Any

import pytest

from scenographist_ml.canonical import canonical, digest_of, parse_json
from scenographist_ml.data import features
from scenographist_ml.data.candidates import make
from scenographist_ml.data.features import CANDIDATE_FEATURES, SCENE_FEATURES, table
from scenographist_ml.data.files import CONTRACTS, committed, frozen, read_split, write_dataset
from scenographist_ml.data.generate import TASKS, generate, sample_of
from scenographist_ml.data.labels import label
from scenographist_ml.data.scene import TICKS_PER_SECOND
from scenographist_ml.data.schema import judge, read_sample
from scenographist_ml.data.splits import build_manifest, check_disjoint, near_copy, retrieval_documents, split_of
from scenographist_ml.errors import Refusal

ROOT = Path(__file__).resolve().parents[3]


def refused(code: str) -> Any:
    return pytest.raises(Refusal, match=f"^{code}:")


def test_committed_files_are_what_the_generator_makes() -> None:
    for name, data in committed().items():
        assert (ROOT / CONTRACTS / name).read_bytes() == data, f"{name}: run `sceno-ml dataset`"


def test_manifest_counts_and_digest() -> None:
    samples, labels, manifest = frozen()
    counts: Any = manifest["counts"]
    assert counts["samples"] == 216 == sum(counts["splits"].values()) and counts["families"] == 108
    assert all(counts["splits"].values()) and counts["candidates"]["infeasible"] > 500 and counts["expectedAbstentions"] == 48
    assert digest_of({k: v for k, v in manifest.items() if k != "sha256"}) == manifest["sha256"]
    # The order in which samples are made does not matter.
    assert build_manifest(samples[::-1], labels, "scene-cue-2026-12-27")["sha256"] == manifest["sha256"]


def test_every_sample_reads_back_and_has_all_task_families() -> None:
    samples = generate(3, 1, "read-back")
    assert {s.task_family for s in samples} == set(TASKS) and len(TASKS) == 9
    for s in samples:
        assert read_sample(parse_json(canonical(s.to_json()))).to_json() == s.to_json()


def test_a_family_does_not_depend_on_the_others() -> None:
    assert sample_of("stage", 5, 1, "x").to_json() == generate(7, 2, "x")[1 * 14 + 5 * 2 + 1].to_json()


@pytest.mark.parametrize(("path", "value", "code"), [
    (("sceneRevision", "revision"), 99, "STALE_REVISION"), (("scene", "revision"), 99, "STALE_REVISION"),
    (("rights", "training"), "granted", "SAMPLE_REFUSED"), (("rights", "privateMaterial"), True, "SAMPLE_REFUSED"),
    (("allowedOps",), ["move", "remove"], "SAMPLE_REFUSED"), (("grade",), 3, "SAMPLE_REFUSED"),
    (("objectives",), [{"kind": "height", "refs": ["nobody"], "value": 1}], "SAMPLE_REFUSED"),
    (("candidates", 0, "id"), "cand-0000000000000000", "SAMPLE_REFUSED"),
    (("timing", "muted"), ["nobody"], "SAMPLE_REFUSED"),
])  # fmt: skip
def test_changed_samples_are_refused(path: tuple[Any, ...], value: object, code: str) -> None:
    doc = json.loads(canonical(sample_of("exhibition", 0, 0, "x").to_json()))
    at = doc
    for p in path[:-1]:
        at = at[p]
    at[path[-1]] = value
    with refused(code):
        read_sample(doc)


def test_labels_keep_the_broken_candidates_and_their_reasons() -> None:
    for s in generate(4, 1, "labels"):
        own = label(s)
        assert set(own.candidates) == {c.id for c in s.task.candidates}
        for c in own.candidates.values():
            assert c.feasible != bool(c.witnesses) and (c.feasible or c.grade == 0)
        assert (own.expected == "abstain") == (s.task_family in ("ambiguous", "infeasible"))


def test_splits_share_no_family_scene_or_near_copy() -> None:
    samples = generate(20, 2, "x")
    splits = {s.id: split_of(s.family, "x") for s in samples}
    check_disjoint(samples, splits)
    a, b = samples[0], next(s for s in samples if splits[s.id] != splits[samples[0].id])
    copies = {
        "family": replace(b, family=a.family), "scene": replace(b, task=replace(b.task, scene=a.task.scene)),
        "layout": replace(b, task=replace(a.task, scene=replace(a.task.scene, id="other", objects=tuple(
            replace(o, name="Renamed", position=(o.position[0] + 0.24, *o.position[1:])) for o in a.task.scene.objects)))),
    }  # fmt: skip
    for kind, copy in copies.items():
        with pytest.raises(Refusal, match=f"SPLIT_LEAK: one {kind}"):
            check_disjoint([a, copy], splits)


def test_a_near_copy_is_found_wherever_its_numbers_lie() -> None:
    for s in frozen()[0][::2]:
        for step in (0.01, -0.01):
            moved = tuple(replace(o, position=(o.position[0] + step, *o.position[1:])) for o in reversed(s.task.scene.objects))
            assert near_copy(s, replace(s, task=replace(s.task, scene=replace(s.task.scene, objects=moved))))


def test_an_earlier_sample_with_other_cues_hides_no_near_copy() -> None:
    a = next(s for s in frozen()[0] if s.task.timing.cues)
    later = replace(a.task.timing, cues={k: v + 10 * TICKS_PER_SECOND for k, v in a.task.timing.cues.items()})
    first = replace(a, id="first", task=replace(a.task, timing=later))
    moved = tuple(replace(o, position=(o.position[0] + 0.1, *o.position[1:])) for o in a.task.scene.objects)
    copy = replace(a, id="copy", family="other", task=replace(a.task, scene=replace(a.task.scene, objects=moved)))
    with refused("SPLIT_LEAK"):
        check_disjoint([first, a, copy], {"first": "train", a.id: "train", "copy": "test"})


def test_no_text_of_a_sample_names_its_task() -> None:
    """Read by a model, the word would answer the question for it."""
    for s in frozen()[0]:
        text = canonical(s.to_json())
        assert not [t for t in ("ambiguous", "infeasible") if t in text] and not [t for t in TASKS if f":{t}" in text]


def test_the_committed_fixture_shows_training_labels_only() -> None:
    rows: Any = json.loads((ROOT / CONTRACTS / "fixture.v1.json").read_text())["rows"]
    assert len(rows) == len(TASKS) and {split_of(r["sample"]["family"], "scene-cue-2026-12-27") for r in rows} == {"train"}


def test_withdrawn_sources_and_stale_labels() -> None:
    samples = generate(2, 1, "x")
    labels = {s.id: label(s) for s in samples}
    left: Any = build_manifest(samples, labels, "x", withdrawn=["synthetic-scenes/1:stage"])
    assert left["excluded"] == 2 and not [e for e in left["entries"] if e["taskFamily"] == "stage"]
    changed = replace(samples[0], task=replace(samples[0].task, brief="Another brief"))
    with refused("LABELS_STALE"):
        build_manifest([changed], labels, "x")


def test_retrieval_sees_training_briefs_and_no_label() -> None:
    samples = generate(10, 2, "x")
    documents = retrieval_documents(samples, "x")
    assert documents and all(split_of(str(d["family"]), "x") == "train" for d in documents)
    text = canonical(documents)
    assert not [w for w in ("grade", "feasible", "witness", "cand-", "expected", "ambiguous") if w in text]
    # Nor does an id or a brief name the kind of task, which would give the answer away.
    assert not [t for t in ("ambiguous", "infeasible") for s in samples if t in s.id + s.family + s.task.scene.id + s.task.brief]


def test_files_keep_the_test_labels_apart(tmp_path: Path) -> None:
    samples = generate(8, 1, "files")
    labels = {s.id: label(s) for s in samples}
    write_dataset(tmp_path / "d", samples, labels, build_manifest(samples, labels, "files"))
    read = {p: {s.family for s, _ in read_split(tmp_path / "d", p)} for p in ("training", "selection", "evaluation")}
    assert not read["training"] & read["evaluation"] and not read["training"] & read["selection"]
    # Training still works where the sealed labels are not.
    sealed = tmp_path / "d" / "sealed" / "labels-test.jsonl"
    sealed.rename(tmp_path / "elsewhere")
    assert read_split(tmp_path / "d", "training")
    with pytest.raises(FileNotFoundError):
        read_split(tmp_path / "d", "evaluation")
    with refused("PURPOSE_REFUSED"):
        read_split(tmp_path / "d", "everything")  # type: ignore[arg-type]
    lines = tmp_path / "d" / "labels-train.jsonl"
    lines.write_text(lines.read_text().replace('"grade":1', '"grade":3', 1))
    with refused("DATASET_CHANGED"):
        read_split(tmp_path / "d", "training")


def test_features_are_named_bounded_and_know_no_label() -> None:
    assert "labels" not in vars(features) and "label" not in vars(features)
    for s in generate(3, 1, "x"):
        scene, rows = table(s.task)
        assert len(scene) == len(SCENE_FEATURES) and all(len(r) == len(CANDIDATE_FEATURES) for r in rows)
        assert all(abs(v) <= features.LIMIT for r in rows for v in r)


def test_muted_and_repeated_cues() -> None:
    task = sample_of("cues", 0, 0, "x").task
    # Moving one visit leaves the other where it was.
    assert judge(task, make([], {"visit-2": 5})).cues["visit-1"] == task.timing.cues["visit-1"]
    assert [w["code"] for w in judge(task, make([], {"zone-b": 5})).witnesses] == ["cue-muted"]
    assert judge(task, make([], {"zone-b": task.timing.cues["zone-b"]})).feasible
    assert [w["code"] for w in judge(task, make([], {"nobody": 5})).witnesses] == ["unknown-cue"]
