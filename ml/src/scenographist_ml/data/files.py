"""The data set on disk: samples and labels apart, and the labels of the test split apart again."""

import functools
import hashlib
import json
from collections.abc import Callable, Iterator, Mapping, Sequence
from dataclasses import dataclass, replace
from itertools import batched
from pathlib import Path
from typing import Any, Literal

import numpy as np
from numpy.typing import NDArray

from ..canonical import MAX_JSON_BYTES, Json, canonical, digest_of, parse_json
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


def write_dataset(
    root: Path, samples: Sequence[Sample], labels: Mapping[str, Labels], manifest: Mapping[str, Any], rows_per_file: int | None = None
) -> None:
    """Into an empty directory. The test labels go into a directory of their own, so that they can stay elsewhere.

    With `rows_per_file` a split is written as numbered files. The manifest is the same: it names samples and no files."""
    need(not root.exists() or not any(root.iterdir()), "DATASET_EXISTS", "the directory is not empty")
    need(rows_per_file is None or rows_per_file > 0, "DATASET_REFUSED", "a file holds one row at least")
    (root / "sealed").mkdir(parents=True)
    split = {e["id"]: e["split"] for e in manifest["entries"]}
    for name in SPLITS:
        own = [s for s in samples if split.get(s.id) == name]
        where = root / "sealed" if name == "test" else root
        parts = [own] if rows_per_file is None else [own[i : i + rows_per_file] for i in range(0, max(1, len(own)), rows_per_file)]
        for i, part in enumerate(parts):
            end = "" if rows_per_file is None else f".{i:05d}"
            with (root / f"samples-{name}{end}.jsonl").open("w", encoding="utf-8", newline="\n") as f:
                f.writelines(canonical(s.to_json()) + "\n" for s in part)
            with (where / f"labels-{name}{end}.jsonl").open("w", encoding="utf-8", newline="\n") as f:
                f.writelines(canonical(labels[s.id].to_json()) + "\n" for s in part)
    (root / "manifest.json").write_text(canonical(manifest) + "\n", "utf-8")


def read_manifest(root: Path) -> dict[str, Any]:
    manifest: dict[str, Any] = parse_json((root / "manifest.json").read_bytes(), MAX_FILE_BYTES)
    body = {k: v for k, v in manifest.items() if k != "sha256"}
    need(manifest.get("schema") == MANIFEST_SCHEMA, "MANIFEST_REFUSED", "another version")
    need(digest_of(body) == manifest.get("sha256"), "MANIFEST_REFUSED", "the manifest was changed")
    return manifest


def _files(folder: Path, kind: str, name: Split) -> tuple[Path, ...]:
    """One file, or numbered ones without a gap."""
    one, parts = folder / f"{kind}-{name}.jsonl", sorted(folder.glob(f"{kind}-{name}.*.jsonl"))
    need(not (one.exists() and parts), "DATASET_INCOMPLETE", f"{kind}-{name} is there twice")
    need([p.name for p in parts] == [f"{kind}-{name}.{i:05d}.jsonl" for i in range(len(parts))], "DATASET_INCOMPLETE", f"a part of {kind}-{name}")
    files = tuple(parts) or (one,)
    for p in files:
        need(p.stat().st_size <= MAX_FILE_BYTES, "DATASET_TOO_LARGE", p.name)
    return files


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


def _nothing() -> None:
    return None


#: Rows between two questions for the permission while a split is looked through.
ASK_EVERY = 32
#: Where a line is and what it held: number of the file, first byte, length, and SHA-256 of its bytes.
_LINE = np.dtype([("file", np.int32), ("start", np.int64), ("length", np.int32), ("sha256", np.uint8, 32)])


def _places(files: Sequence[Path], guard: Callable[[], None]) -> Iterator[tuple[bytes, tuple[int, int, int, NDArray[np.uint8]]]]:
    count = 0
    for i, path in enumerate(files):
        with path.open("rb") as f:
            while True:
                if count % ASK_EVERY == 0:
                    guard()
                start, line = f.tell(), f.readline(MAX_JSON_BYTES + 2)
                if not line:
                    break
                need(line.endswith(b"\n") and len(line) <= MAX_JSON_BYTES + 1, "DATASET_INCOMPLETE", f"a line of {path.name} is cut or too long")
                count += 1
                yield line, (i, start, len(line), np.frombuffer(hashlib.sha256(line).digest(), np.uint8))


@dataclass(frozen=True, slots=True, eq=False)
class Stored:
    """One split that stays on the disk. In memory are 105 bytes for each row: where it is, and what it held when every digest
    was checked against the manifest. A row that is read later has to hold the same bytes."""

    name: Split
    samples: tuple[Path, ...]
    labels: tuple[Path, ...]
    sample_lines: NDArray[Any]
    label_lines: NDArray[Any]
    #: Whether a row has an answer to rank.
    ranked: NDArray[np.bool_]
    #: The first eight bytes of the digest of each family.
    families: NDArray[np.uint64]

    def __len__(self) -> int:
        return len(self.ranked)

    @property
    def index_bytes(self) -> int:
        return self.sample_lines.nbytes + self.label_lines.nbytes + self.ranked.nbytes + self.families.nbytes

    def only_ranked(self) -> "Stored":
        """Without the rows that are for the gate, which hold no preference to learn."""
        r = self.ranked
        return replace(self, sample_lines=self.sample_lines[r], label_lines=self.label_lines[r], ranked=r[r], families=self.families[r])

    def shares_a_family(self, other: "Stored") -> bool:
        return bool(np.intersect1d(self.families, other.families).size)

    def read(self, rows: Sequence[int]) -> list[tuple[Sample, Labels]]:
        """These rows, in this order. The strict reader took exactly these bytes before, so the fast one will do now."""
        samples = self._lines(self.samples, self.sample_lines[list(rows)])
        labels = self._lines(self.labels, self.label_lines[list(rows)])
        return [(read_sample(json.loads(s)), read_labels(json.loads(own))) for s, own in zip(samples, labels, strict=True)]

    def __iter__(self) -> Iterator[tuple[Sample, Labels]]:
        for rows in batched(range(len(self)), ASK_EVERY):
            yield from self.read(rows)

    def _lines(self, files: Sequence[Path], places: NDArray[Any]) -> list[bytes]:
        out = [b""] * len(places)
        for i in sorted({int(n) for n in places["file"]}):
            with files[i].open("rb") as f:
                for k in np.flatnonzero(places["file"] == i):
                    f.seek(int(places["start"][k]))
                    line = f.read(int(places["length"][k]))
                    need(hashlib.sha256(line).digest() == places["sha256"][k].tobytes(), "DATASET_CHANGED", f"{files[i].name} was changed")
                    out[int(k)] = line
        return out


def open_split(root: Path, purpose: Purpose, manifest_sha256: str | None = None, guard: Callable[[], None] = _nothing) -> Stored:
    """The one split that this purpose may read. Looks through all of it once and checks every digest against the manifest.

    Whoever has a permission for one data set gives its digest, because a folder can be exchanged after the permission.
    `guard` refuses when the permission is gone, and is asked before the first row and before every 32nd."""
    if purpose not in READS:
        raise Refusal("PURPOSE_REFUSED", "name training, selection or evaluation")
    guard()
    manifest = read_manifest(root)
    need(manifest_sha256 in (None, manifest["sha256"]), "DATASET_CHANGED", "not the data set that was named")
    (name,) = READS[purpose]
    entries = {e["id"]: (e["sampleSha256"], e["labelsSha256"], e["family"]) for e in manifest["entries"] if e["split"] == name}
    del manifest
    files = _files(root, "samples", name), _files(root / "sealed" if name == "test" else root, "labels", name)
    lines = tuple(np.zeros(len(entries), _LINE) for _ in files)
    ranked, families = np.zeros(len(entries), np.bool_), np.zeros(len(entries), np.uint64)
    found: dict[str, int] = {}
    for i, (raw, place) in enumerate(_places(files[1], guard)):
        own = read_labels(parse_json(raw))
        need(own.sample in entries and own.sample not in found, "DATASET_INCOMPLETE", name)
        same = (own.sample_sha256, digest_of(own.to_json())) == entries[own.sample][:2]
        need(same, "DATASET_CHANGED", f"{own.sample} is not what the manifest says")
        found[own.sample], lines[1][i], ranked[i] = i, place, own.expected == "rank"
    order = np.zeros(len(entries), np.int64)
    for i, (raw, place) in enumerate(_places(files[0], guard)):
        s = read_sample(parse_json(raw))
        need(s.id in found, "DATASET_INCOMPLETE", name)
        same = (sample_digest(s), s.family) == entries[s.id][::2]
        need(same, "DATASET_CHANGED", f"{s.id} is not what the manifest says")
        lines[0][i], order[i] = place, found.pop(s.id)
        families[i] = int.from_bytes(hashlib.sha256(s.family.encode()).digest()[:8], "big")
    # Every entry has its labels and its sample, once.
    need(entries and not found and np.count_nonzero(lines[1]["length"]) == len(entries), "DATASET_INCOMPLETE", name)
    return Stored(name, *files, lines[0], lines[1][order], ranked[order], families)


def read_split(root: Path, purpose: Purpose, manifest_sha256: str | None = None) -> list[tuple[Sample, Labels]]:
    """All of a split in memory, for measuring. Training reads it in batches."""
    return list(open_split(root, purpose, manifest_sha256))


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
