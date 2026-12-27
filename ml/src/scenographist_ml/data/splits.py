"""Splits by family, a guard against near copies, and the manifest of a data set."""

from collections import Counter
from collections.abc import Collection, Iterable, Mapping, Sequence
from typing import Literal

from ..canonical import Json, canonical, digest_of, sha256_hex
from ..errors import Refusal, need
from .schema import Labels, Sample, sample_digest

MANIFEST_SCHEMA = "scenographist-model.scene-cue-manifest/v1"
type Split = Literal["train", "validation", "test"]
SPLITS: tuple[Split, ...] = ("train", "validation", "test")


def split_of(family: str, seed: str) -> Split:
    """The product's rule: 70, 15 and 15 percent by the first 32 bits of SHA-256."""
    u = int(sha256_hex(f"{seed}:{family}")[:8], 16) / 2**32
    return "train" if u < 0.7 else "validation" if u < 0.85 else "test"


def layout_fingerprint(sample: Sample) -> str:
    """The same for two scenes that differ only in names, ids, order or by less than about a quarter of a metre."""
    s = sample.task.scene
    room: list[Json] = [round(b * 4) for b in s.bounds]
    rows: list[Json] = [[o.kind, *(round(v * 4) for v in (*o.position, *o.size))] for o in s.objects]
    things: list[Json] = sorted(rows, key=canonical)
    cues: list[Json] = [*sorted(sample.task.timing.cues.values())]
    return digest_of({"room": room, "things": things, "cues": cues, "rules": sorted(c.kind for c in sample.task.constraints)})


def check_disjoint(samples: Iterable[Sample], splits: Mapping[str, Split]) -> None:
    """Refuses a family, a scene or a near copy that is in two splits."""
    where: dict[tuple[str, str], Split] = {}
    for s in samples:
        split = splits[s.id]
        for kind, key in (("family", s.family), ("scene", s.task.scene.digest()), ("layout", layout_fingerprint(s))):
            if where.setdefault((kind, key), split) != split:
                raise Refusal("SPLIT_LEAK", f"one {kind} is in {where[kind, key]} and {split}")


def build_manifest(samples: Sequence[Sample], labels: Mapping[str, Labels], seed: str, withdrawn: Collection[str] = ()) -> dict[str, Json]:
    """Every sample with its digest, split and lineage. A withdrawn source takes all of its samples with it."""
    need(len({s.id for s in samples}) == len(samples), "DUPLICATE_SAMPLE", "a sample id appears twice")
    kept = sorted((s for s in samples if s.source not in withdrawn), key=lambda s: s.id)
    splits = {s.id: split_of(s.family, seed) for s in kept}
    check_disjoint(kept, splits)
    entries: list[Json] = []
    grades: Counter[str] = Counter()
    for s in kept:
        own, digest = labels[s.id], sample_digest(s)
        need(own.sample_sha256 == digest, "LABELS_STALE", f"the labels of {s.id} belong to another version of it")
        need(set(own.candidates) == {c.id for c in s.task.candidates}, "LABELS_STALE", f"candidates of {s.id}")
        grades.update("infeasible" if not c.feasible else f"grade-{c.grade}" for c in own.candidates.values())
        entries.append({
            "id": s.id, "family": s.family, "taskFamily": s.task_family, "split": splits[s.id], "source": s.source,
            "sampleSha256": digest, "labelsSha256": digest_of(own.to_json()),
        })  # fmt: skip
    by_split = Counter(splits.values())
    body: dict[str, Json] = {
        "schema": MANIFEST_SCHEMA, "synthetic": True, "seed": seed,
        "rights": {"basis": "authored-synthetic", "training": "not-granted", "privateMaterial": False},
        "withdrawnSources": sorted(withdrawn), "excluded": len(samples) - len(kept),
        "counts": {
            "samples": len(kept), "families": len({s.family for s in kept}), "splits": {k: by_split[k] for k in SPLITS},
            "expectedAbstentions": sum(labels[s.id].expected == "abstain" for s in kept), "candidates": dict(sorted(grades.items())),
        },
        "entries": entries,
    }  # fmt: skip
    return {**body, "sha256": digest_of(body)}


def retrieval_documents(samples: Iterable[Sample], seed: str) -> list[dict[str, Json]]:
    """What an index may hold: training families only, and nothing that says which edit is good."""
    return [
        {"id": s.id, "family": s.family, "brief": s.task.brief, "sceneSha256": s.task.scene.digest()}
        for s in samples if split_of(s.family, seed) == "train"
    ]  # fmt: skip
