import json
import os
import re
import subprocess
import sys
from dataclasses import replace
from pathlib import Path
from typing import Any

import pytest

from scenographist_ml.canonical import canonical, digest_of, parse_json
from scenographist_ml.data import features
from scenographist_ml.data.candidates import make
from scenographist_ml.data.features import CANDIDATE_FEATURES, SCENE_FEATURES, table
from scenographist_ml.data.files import CONTRACTS, committed, frozen, read_split, write_dataset
from scenographist_ml.data.generate import ABSTAIN, TASKS, generate, sample_of
from scenographist_ml.data.labels import label
from scenographist_ml.data.scene import TICKS_PER_SECOND
from scenographist_ml.data.schema import Sample, judge, read_sample
from scenographist_ml.data.splits import apart, build_manifest, check_disjoint, lineage_problems, near_copy, retrieval_documents, split_of
from scenographist_ml.errors import Refusal

ROOT = Path(__file__).resolve().parents[3]


def refused(code: str) -> Any:
    return pytest.raises(Refusal, match=f"^{code}:")


def test_committed_files_are_what_the_generator_makes() -> None:
    for name, data in committed().items():
        assert (ROOT / CONTRACTS / name).read_bytes() == data, f"{name}: run `sceno-ml dataset`"


def test_another_process_makes_the_same_bytes() -> None:
    """The order of a set of names differs from process to process, and a sum of floats depends on its order."""
    code = "import hashlib; from scenographist_ml.data.files import committed as c; print(hashlib.sha256(b''.join(c().values())).hexdigest())"
    made = {
        subprocess.run([sys.executable, "-c", code], env={**os.environ, "PYTHONHASHSEED": h}, capture_output=True, check=True).stdout
        for h in ("1", "2")
    }
    assert len(made) == 1


def test_manifest_counts_and_digest() -> None:
    samples, labels, manifest = frozen()
    counts: Any = manifest["counts"]
    assert counts["samples"] == 838 == sum(counts["splits"].values()) == 2 * counts["families"] and manifest["nearCopiesLeftOut"] == 2
    # Enough tasks without an answer in each held-out split to see one that is wrong in ten.
    assert min(counts["splits"].values()) >= 100 and min(counts["expectedAbstentions"].values()) >= 30
    assert counts["candidates"]["infeasible"] > 3000 and manifest["preference"] == {"basis": "synthetic-formula/1", "choicesByPeople": 0}
    assert digest_of({k: v for k, v in manifest.items() if k != "sha256"}) == manifest["sha256"]
    # The order in which samples are made does not matter.
    assert build_manifest(samples[::-1], labels, "scene-cue-2026-12-27", near_copies=2)["sha256"] == manifest["sha256"]


def test_every_sample_reads_back_and_has_all_task_families() -> None:
    samples = generate(3, 1, "read-back")
    assert {s.task_family for s in samples} == set(TASKS) and len(TASKS) == 16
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
    for s in generate(12, 1, "labels"):
        own = label(s)
        assert set(own.candidates) == {c.id for c in s.task.candidates}
        for c in own.candidates.values():
            assert c.feasible != bool(c.witnesses) and (c.feasible or c.grade == 0)
        assert (own.expected == "abstain") == (s.task_family in ABSTAIN)
        assert (own.reason == "unknown-requirement") == (s.task_family == "ambiguous")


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


def test_near_copies_leave_the_split_that_weighs_less() -> None:
    a, b = (next(s for s in generate(20, 1, "x") if split_of(s.family, "x") == w) for w in ("train", "test"))
    copy = replace(a, task=replace(b.task, scene=replace(b.task.scene, id="other")))
    assert apart([a, b], "x") == [a, b] and apart([copy, b], "x") == [b] == apart([b, copy], "x")


def test_two_layouts_with_the_same_numbers_are_a_leak() -> None:
    """The room is the same one, mirrored. A ranker sees no difference, although every place is another one."""
    a = next(s for s in frozen()[0] if s.task_family == "exhibition")

    def turned(x: float, y: float, z: float) -> tuple[float, float, float]:
        return -x, y, z

    scene = replace(a.task.scene, id="m", objects=tuple(replace(o, position=turned(*o.position)) for o in a.task.scene.objects))
    edits = tuple(make([replace(o, value=turned(*o.value)) if o.type == "move" and isinstance(o.value, tuple) else o for o in c.ops])
                  for c in a.task.candidates)  # fmt: skip
    mirror = replace(a, id="m", family="m", task=replace(a.task, scene=scene, candidates=edits))
    assert not near_copy(a, mirror)
    with pytest.raises(Refusal, match="SPLIT_LEAK: one set of features"):
        check_disjoint([a, mirror], {a.id: "train", "m": "test"})


def test_the_manifest_alone_makes_every_sample_again() -> None:
    manifest = frozen()[2]
    assert lineage_problems(manifest) == []
    entries: Any = manifest["entries"]
    other = {**entries[5], "variant": 1 - entries[5]["variant"]}
    assert lineage_problems({**manifest, "entries": [entries[0], other]}) == [other["id"]]


def test_an_impossible_brief_reads_like_a_possible_one() -> None:
    def shape(s: Sample) -> str:
        return re.sub(r"[\d.]+", "#", s.task.brief)

    possible = {shape(s) for s in frozen()[0] if s.task_family not in ABSTAIN}
    impossible = {shape(s) for s in frozen()[0] if s.task_family == "infeasible"}
    assert len(impossible) == 7 and impossible <= possible


def test_a_place_in_the_list_says_nothing_about_the_grade() -> None:
    first, last, count = 0.0, 0.0, 0
    for s in frozen()[0]:
        own = frozen()[1][s.id]
        grades = [own.candidates[c.id].grade for c in s.task.candidates]
        if own.expected == "rank":
            first, last, count = first + grades[0], last + grades[-1], count + 1
    # Two variants of a room are alike, so these are about 280 pairs. By chance the means differ by more than this
    # once in a thousand data sets. They differed by 0.41 when the list was in the order of the ids.
    assert count > 500 and abs(first - last) / count < 0.3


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
    rows: Any = json.loads((ROOT / CONTRACTS / "fixture.v2.json").read_text())["rows"]
    assert len(rows) == len(TASKS) and {split_of(r["sample"]["family"], "scene-cue-2026-12-27") for r in rows} == {"train"}


def test_withdrawn_sources_and_stale_labels() -> None:
    samples = generate(2, 1, "x")
    labels = {s.id: label(s) for s in samples}
    left: Any = build_manifest(samples, labels, "x", withdrawn=["synthetic-scenes/2:stage"])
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
