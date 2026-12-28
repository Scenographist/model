"""The data set on disk: samples and labels apart, and the labels of the test split apart again."""

import functools
import json
from collections.abc import Mapping, Sequence
from pathlib import Path
from typing import Any, Literal

from ..canonical import Json, canonical, digest_of, parse_json
from ..errors import Refusal, need
from . import challenge
from .candidates import Candidate
from .features import CANDIDATE_FEATURES, FEATURE_VERSION, PRODUCT_FEATURES, SCENE_FEATURES, product_features, table
from .generate import ABSTAIN, TASKS, generate
from .labels import label
from .schema import LABEL_SCHEMA, CandidateLabel, Labels, Sample, closed, read_sample, sample_digest
from .splits import MANIFEST_SCHEMA, SPLITS, Split, apart, build_manifest, split_of

#: The one data set that is frozen. Another one gets another seed.
SEED = "scene-cue-2026-12-27"
#: Two of nine kinds had too few held-out tasks to say anything about giving no answer. Those two kinds get more rooms.
WORLDS: Mapping[str, int] = {t: 70 if t in ABSTAIN else 20 for t in TASKS}
VARIANTS = 2
FIXTURE_SCHEMA = "scenographist-model.scene-cue-fixture/v2"
MAX_FILE_BYTES = 64 * 1024 * 1024
type Purpose = Literal["training", "selection", "evaluation"]
#: Which labels each purpose may read. Nothing that fits or chooses a model reads the test labels.
READS: Mapping[Purpose, tuple[Split, ...]] = {
    "training": ("train",), "selection": ("validation",), "evaluation": ("test",),
}  # fmt: skip


@functools.cache
def frozen() -> tuple[tuple[Sample, ...], Mapping[str, Labels], Mapping[str, Json]]:
    made = generate(WORLDS, VARIANTS, SEED)
    samples = apart(made, SEED)
    labels = {s.id: label(s) for s in samples}
    return tuple(samples), labels, build_manifest(samples, labels, SEED, near_copies=len(made) - len(samples))


def fixture() -> dict[str, Json]:
    """One sample of each task, with labels and features, small enough to commit and to check in another language."""
    samples, labels, manifest = frozen()
    rows: list[Json] = []
    # The first training sample of each task. Labels of the other splits stay out of the repository.
    training = [s for s in samples if split_of(s.family, SEED) == "train"]
    for s in [next(s for s in training if s.task_family == t) for t in TASKS]:
        scene, candidates = table(s.task)
        plain = {c.id: product_features(s.task, Candidate(c.id, c.ops, {})) for c in s.task.candidates}
        rows.append({
            "sample": s.to_json(), "labels": labels[s.id].to_json(), "sceneFeatures": list(scene),
            "candidateFeatures": {c.id: list(f) for c, f in zip(s.task.candidates, candidates, strict=True)},
            "productFeatures": {k: list(v.values()) for k, v in plain.items()},
        })  # fmt: skip
    return {
        "schema": FIXTURE_SCHEMA, "manifestSha256": manifest["sha256"], "featureVersion": FEATURE_VERSION,
        "featureNames": {"scene": list(SCENE_FEATURES), "candidate": list(CANDIDATE_FEATURES), "product": list(PRODUCT_FEATURES)},
        "taskFamilies": list(TASKS), "rows": rows,
    }  # fmt: skip


def write_dataset(root: Path, samples: Sequence[Sample], labels: Mapping[str, Labels], manifest: Mapping[str, Any]) -> None:
    """Into an empty directory. The test labels go into a directory of their own, so that they can stay elsewhere."""
    need(not root.exists() or not any(root.iterdir()), "DATASET_EXISTS", "the directory is not empty")
    (root / "sealed").mkdir(parents=True)
    split = {e["id"]: e["split"] for e in manifest["entries"]}
    for name in SPLITS:
        own = [s for s in samples if split.get(s.id) == name]
        (root / f"samples-{name}.jsonl").write_text("".join(canonical(s.to_json()) + "\n" for s in own), "utf-8")
        where = root / "sealed" if name == "test" else root
        (where / f"labels-{name}.jsonl").write_text("".join(canonical(labels[s.id].to_json()) + "\n" for s in own), "utf-8")
    (root / "manifest.json").write_text(canonical(manifest) + "\n", "utf-8")


def read_manifest(root: Path) -> dict[str, Any]:
    manifest: dict[str, Any] = parse_json((root / "manifest.json").read_bytes(), MAX_FILE_BYTES)
    body = {k: v for k, v in manifest.items() if k != "sha256"}
    need(manifest.get("schema") == MANIFEST_SCHEMA, "MANIFEST_REFUSED", "another version")
    need(digest_of(body) == manifest.get("sha256"), "MANIFEST_REFUSED", "the manifest was changed")
    return manifest


def _lines(path: Path) -> list[Any]:
    need(path.stat().st_size <= MAX_FILE_BYTES, "DATASET_TOO_LARGE", path.name)
    with path.open(encoding="utf-8") as f:
        return [parse_json(line) for line in f]


def read_labels(value: object) -> Labels:
    v = closed(value, ("schema", "sample", "sampleSha256", "preference", "expected", "reason", "candidates"), "labels")
    need(v["schema"] == LABEL_SCHEMA and v["preference"] == "synthetic-formula/1", "SAMPLE_REFUSED", "other labels")
    out: dict[str, CandidateLabel] = {}
    for key, raw in v["candidates"].items():
        c = closed(raw, ("feasible", "witnesses", "grade", "cueErrorSeconds"), "a label")
        need(type(c["grade"]) is int and 0 <= c["grade"] <= 3, "SAMPLE_REFUSED", "a grade")
        need(c["feasible"] is not bool(c["witnesses"]), "SAMPLE_REFUSED", "a verdict and its reasons disagree")
        out[key] = CandidateLabel(c["feasible"], tuple(c["witnesses"]), c["grade"], c["cueErrorSeconds"])
    return Labels(v["sample"], v["sampleSha256"], v["expected"], v["reason"], out)


def read_split(root: Path, purpose: Purpose, manifest_sha256: str | None = None) -> list[tuple[Sample, Labels]]:
    """The one split that this purpose may read, with every digest checked against the manifest.

    Whoever has a permission for one data set gives its digest, because a folder can be exchanged after the permission."""
    if purpose not in READS:
        raise Refusal("PURPOSE_REFUSED", "name training, selection or evaluation")
    manifest = read_manifest(root)
    need(manifest_sha256 in (None, manifest["sha256"]), "DATASET_CHANGED", "not the data set that was named")
    out: list[tuple[Sample, Labels]] = []
    for name in READS[purpose]:
        entries = {e["id"]: e for e in manifest["entries"] if e["split"] == name}
        samples = [read_sample(v) for v in _lines(root / f"samples-{name}.jsonl")]
        where = root / "sealed" if name == "test" else root
        labels = {v["sample"]: read_labels(v) for v in _lines(where / f"labels-{name}.jsonl")}
        need([s.id for s in samples] and {s.id for s in samples} == set(entries) == set(labels), "DATASET_INCOMPLETE", name)
        for s in samples:
            e, own = entries[s.id], labels[s.id]
            ok = sample_digest(s) == e["sampleSha256"] == own.sample_sha256 and digest_of(own.to_json()) == e["labelsSha256"]
            need(ok, "DATASET_CHANGED", f"{s.id} is not what the manifest says")
            out.append((s, own))
    return out


CONTRACTS = "contracts/ml/scene-cue"


def committed() -> dict[str, bytes]:
    """The files under `contracts/ml/scene-cue`, as they must be."""
    _, _, manifest = frozen()

    def lines(value: object) -> bytes:
        return (json.dumps(value, ensure_ascii=False, separators=(",", ":"), allow_nan=False) + "\n").encode()

    # One entry or row on each line, so that a difference can be read.
    def rows(doc: Mapping[str, Any], key: str) -> bytes:
        head = lines({k: v for k, v in doc.items() if k != key}).rstrip(b"}\n")
        body = b",\n".join(lines(r).rstrip(b"\n") for r in doc[key])
        return head + b',"' + key.encode() + b'":[\n' + body + b"\n]}\n"

    return {
        "challenge.v1.json": rows(challenge.manifest(), "entries"),
        "manifest.v2.json": rows(manifest, "entries"),
        "fixture.v2.json": rows(fixture(), "rows"),
    }
