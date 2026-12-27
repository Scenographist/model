"""Splits by family, a guard against near copies, and the manifest of a data set."""

import itertools
from collections import Counter
from collections.abc import Collection, Iterable, Mapping, Sequence
from typing import Literal

from ..canonical import Json, digest_of, sha256_hex
from ..errors import Refusal, need
from .scene import TICKS_PER_SECOND
from .schema import Labels, Sample, sample_digest

MANIFEST_SCHEMA = "scenographist-model.scene-cue-manifest/v1"
#: Metres within which two places are one.
NEAR = 0.25
type Split = Literal["train", "validation", "test"]
SPLITS: tuple[Split, ...] = ("train", "validation", "test")


def split_of(family: str, seed: str) -> Split:
    """The product's rule: 70, 15 and 15 percent by the first 32 bits of SHA-256."""
    u = int(sha256_hex(f"{seed}:{family}")[:8], 16) / 2**32
    return "train" if u < 0.7 else "validation" if u < 0.85 else "test"


def near_copy(a: Sample, b: Sample) -> bool:
    """Whether one scene is the other with new names, another order and nothing further away than `NEAR` metres."""
    s, t = a.task.scene, b.task.scene
    cues = [sorted(x.task.timing.cues.values()) for x in (a, b)]
    if len(s.objects) != len(t.objects) or len(cues[0]) != len(cues[1]) or not _close(s.bounds, t.bounds, NEAR):
        return False
    if not _close(cues[0], cues[1], TICKS_PER_SECOND):
        return False
    fits = [
        [j for j, q in enumerate(t.objects) if o.kind == q.kind and _close((*o.position, *o.size), (*q.position, *q.size), NEAR)] for o in s.objects
    ]
    # A partner for each object: when a place is taken, whoever holds it looks for another one.
    held: dict[int, int] = {}

    def place(i: int, tried: set[int]) -> bool:
        for j in fits[i]:
            if j not in tried:
                tried.add(j)
                if j not in held or place(held[j], tried):
                    held[j] = i
                    return True
        return False

    return all(place(i, set()) for i in range(len(fits)))


def _close(a: Sequence[float], b: Sequence[float], reach: float) -> bool:
    return all(abs(x - y) <= reach for x, y in zip(a, b, strict=True))


def check_disjoint(samples: Iterable[Sample], splits: Mapping[str, Split]) -> None:
    """Refuses a family, a scene or a near copy that is in two splits."""
    where: dict[tuple[str, str], Split] = {}
    # Cues belong to a layout and are no part of a scene, so both name it.
    layouts: dict[tuple[str, tuple[int, ...], Split], Sample] = {}
    for s in samples:
        split, digest = splits[s.id], s.task.scene.digest()
        for kind, key in (("family", s.family), ("scene", digest)):
            if where.setdefault((kind, key), split) != split:
                raise Refusal("SPLIT_LEAK", f"one {kind} is in {where[kind, key]} and {split}")
        layouts.setdefault((digest, tuple(sorted(s.task.timing.cues.values())), split), s)
    rows = [(split, s) for (*_, split), s in layouts.items()]
    for (one, a), (other, b) in itertools.combinations(rows, 2):
        if one != other and near_copy(a, b):
            raise Refusal("SPLIT_LEAK", f"one layout is in {one} and {other}")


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
