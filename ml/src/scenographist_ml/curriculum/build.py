"""The set as a whole: splits, the manifest, what each scorer gets wrong, and an order for learning.

It is a development set. Its generator is public, so its test split is no sealed holdout, and nobody may present it as
one. A sealed holdout is made and kept by somebody else, and `collisions` compares the two without opening either.
"""

import os
from collections import Counter
from collections.abc import Collection, Mapping, Sequence
from concurrent.futures import ProcessPoolExecutor
from itertools import combinations
from random import Random
from typing import Any

from ..canonical import Json, digest_of, sha256_hex
from ..data.schema import Rights
from ..data.splits import near_copy
from ..errors import need
from ..evaluation.metrics import wilson
from ..planner.baseline import plan, revision_of
from ..planner.score import BASELINES
from .domains import DOMAINS, SCALES
from .twins import CHANGES, GENERATOR, KIT, SEED, Case, cases, entry

MANIFEST = "scenographist-model.domain-curriculum/v1"
REPORT = "scenographist-model.domain-curriculum-report/v1"
WORLDS = 8
#: Of each field's first kits, those of `WORLDS`, how many are held out and how many are for choosing. The others are for learning.
HELD_OUT, CHOOSING = 1, 1
#: What the rules in `data/scene.py` can't tell. Twins of it are reported apart.
NOT_IN_THE_RULES = ("material",)
#: Nothing of this exists, and no number here stands in for it.
MISSING = (
    "work of professionals",
    "answers of reviewers",
    "a sealed holdout",
    "a permission to train",
    "rights of assets",
    "sound levels",
    "light levels",
)
#: Kinds of twins, in the order in which they are added. Facts come before preferences. What the rules can't tell is in no
#: stage: there the right edit is one that the gate forbids, and a ranker would learn an order among what is left.
STAGES: tuple[tuple[str, ...], ...] = (
    ("none", "impossible", "unknown"), ("constraint", "timing", "position"), ("relationship", "viewpoint"),
)  # fmt: skip


def kit(domain: str, world: int) -> str:
    """What cannot be parted: worlds that use the same things."""
    return f"{domain}/{world // KIT}"


def split(domain: str, world: int, seed: str = SEED) -> str:
    """Whole kits, so many from each field. The split is known before a single room is made, and it never changes: a kit
    that is added later is for learning, so none that was held out moves when the set grows."""
    need(world >= 0, "CONFIG_REFUSED", "worlds are counted from 0")
    kits = sorted(range(WORLDS // KIT), key=lambda k: sha256_hex(f"{seed}:split:{domain}:{k}"))
    if world // KIT not in kits:
        return "train"
    at = kits.index(world // KIT)
    return "test" if at < HELD_OUT else "validation" if at < HELD_OUT + CHOOSING else "train"


def _one(room: tuple[str, int]) -> tuple[Case, ...]:
    return cases(*room)


def everything(worlds: int = WORLDS) -> list[Case]:
    """All rooms, each on its own, so they can be made side by side. The order is that of the names."""
    rooms = [(d, w) for d in DOMAINS for w in range(worlds)]
    with ProcessPoolExecutor(min(4, os.cpu_count() or 1)) as pool:
        return [c for found in pool.map(_one, rooms) for c in found]


def copies(found: Sequence[Case]) -> list[tuple[str, str]]:
    """Samples of two kits with nearly the same room. A twin counts like the room it was made from."""
    # Most twins leave the room and the cues as they are, so each room is looked at once.
    rooms = {(kit(c.domain, c.world), digest_of([c.sample.task.scene.to_json(), c.sample.task.timing.to_json()])): c for c in reversed(found)}
    return [(a.sample.id, b.sample.id) for ((one, _), a), ((two, _), b) in combinations(rooms.items(), 2)
            if one != two and near_copy(a.sample, b.sample)]  # fmt: skip


def manifest(found: Sequence[Case]) -> dict[str, Json]:
    entries: list[Any] = [entry(c, split(c.domain, c.world), kit(c.domain, c.world)) for c in found]
    need(not copies(found), "SPLIT_LEAK", "two kits have nearly the same room")
    problems = leaks(entries)
    need(not problems, "SPLIT_LEAK", "; ".join(problems))
    disagree = Counter(c.change for c in found if set(c.by_rules) != set(c.decision.allowed))
    counts = Counter(e["split"] for e in entries)
    each = {d: Counter(e["split"] for e in entries if e["domain"] == d) for d in DOMAINS}
    need(all(len(c) == 3 for c in each.values()), "TOO_FEW_ROOMS", "a field needs a kit for each split")
    size = [sum(c.values()) for c in each.values()]
    answers = Counter(c.decision.reason or "an edit" for c in found)
    body: dict[str, Json] = {
        "schema": MANIFEST, "synthetic": True, "sealed": False, "generator": GENERATOR, "seed": SEED, "rights": Rights().to_json(),
        "counts": {
            "samples": len(entries), "rooms": len({e["family"] for e in entries}), "kits": len({e["group"] for e in entries}),
            "splits": dict(sorted(counts.items())), "domains": {d: dict(sorted(c.items())) for d, c in each.items()},
            "scales": dict(sorted(Counter(c.scale for c in found).items())), "changes": dict(Counter(c.change for c in found)),
            "answers": dict(sorted(answers.items())),
        },
        "imbalance": {"mostOverLeast": max(size) / min(size), "answersMostOverLeast": max(answers.values()) / min(answers.values())},
        "twoWaysToMeasure": {
            "edits": sum(len(c.sample.task.candidates) for c in found),
            "disagreements": sum(len(set(c.by_rules) ^ set(c.decision.allowed)) for c in found), "samples": dict(sorted(disagree.items())),
        },
        "missing": list(MISSING), "entries": entries,
    }  # fmt: skip
    return {**body, "sha256": digest_of(body)}


def leaks(entries: Sequence[Mapping[str, Any]]) -> list[str]:
    """Any lineage or content that is in two splits."""
    out = []
    for key in ("family", "group", "sampleSha256", "id"):
        where: dict[str, set[str]] = {}
        for e in entries:
            where.setdefault(str(e[key]), set()).add(str(e["split"]))
        out += [f"one {key} is in {' and '.join(sorted(s))}" for s in where.values() if len(s) > 1]
    if len({e["sampleSha256"] for e in entries}) != len(entries):
        out.append("one sample is there twice")
    return out


def collisions(entries: Sequence[Mapping[str, Any]], sealed: Collection[str]) -> int:
    """How many lines share a digest with a holdout that somebody else keeps. They send digests, never a case. Near copies
    can't be found this way: whoever keeps the holdout has to look for them on their side."""
    return sum(bool({str(e["sampleSha256"]), sha256_hex(str(e["family"])), sha256_hex(str(e["group"]))} & set(sealed)) for e in entries)


# What scorers get wrong


def _answers(c: Case) -> tuple[Case, dict[str, tuple[bool, bool]]]:
    """For each scorer: whether its answer is right, and whether it proposed something that is not allowed."""
    out = {}
    task = c.sample.task
    for name, scorer in BASELINES.items():
        response = plan(task, revision_of(task), scorer, name)
        top = response.ranked[0].candidate.id if response.ranked else None
        right = top is None if c.decision.expected == "abstain" else top in c.decision.best
        out[name] = (right, top is not None and top not in c.decision.allowed)
    return c, out


def _share(flags: Sequence[bool]) -> dict[str, Json]:
    between = wilson(sum(flags), len(flags))
    return {"right": sum(flags), "of": len(flags), "interval95": None if between is None else [round(x, 4) for x in between]}


def _score(rows: Sequence[tuple[Case, bool, bool]]) -> dict[str, Json]:
    """Pairs are a room and one twin, and only both answers right count."""
    known = [r for r in rows if r[0].change not in NOT_IN_THE_RULES]
    base = {r[0].sample.family: r[1] for r in rows if r[0].change == "none"}
    by_domain = {d: [r[1] for r in known if r[0].domain == d] for d in DOMAINS}
    shares = {d: sum(v) / len(v) for d, v in by_domain.items()}
    # None when all fields come out alike: then none is the worst.
    worst = None if len(set(shares.values())) == 1 else min(shares, key=lambda d: (shares[d], d))
    return {
        "answers": _share([r[1] for r in known]), "pairs": _share([r[1] and base[r[0].sample.family] for r in known if r[0].change != "none"]),
        "notAllowedProposed": sum(r[2] for r in rows), "worstDomain": worst, "domains": {d: _share(v) for d, v in by_domain.items()},
        "changes": {c: _share([r[1] for r in rows if r[0].change == c]) for c in CHANGES},
        "scales": {s: _share([r[1] for r in known if r[0].scale == s]) for s in SCALES},
    }  # fmt: skip


def report(found: Sequence[Case], manifest_sha256: str) -> dict[str, Json]:
    """The hand-written scorers behind the hard checks, on the rooms for learning and choosing. The held-out ones are not
    looked at. Nothing is fitted."""
    own = [c for c in found if split(c.domain, c.world) != "test"]
    with ProcessPoolExecutor(min(4, os.cpu_count() or 1)) as pool:
        answered = list(pool.map(_answers, own, chunksize=9))
    body: dict[str, Json] = {
        "schema": REPORT, "manifestSha256": manifest_sha256, "splits": ["train", "validation"], "synthetic": True, "learned": False,
        "scorers": {n: _score([(c, a[n][0], a[n][1]) for c, a in answered]) for n in BASELINES}, "missing": list(MISSING),
    }  # fmt: skip
    return {**body, "sha256": digest_of(body)}


# An order for learning


def order(entries: Sequence[Mapping[str, Any]], epoch: int, stage: int, seed: str = SEED) -> list[str]:
    """Ids of training samples up to a stage. Each run of six has every field once, so no field is seen more or later than
    another one. The same numbers give the same order."""
    need(0 <= stage < len(STAGES) and epoch >= 0, "CONFIG_REFUSED", "no such stage")
    kinds = {k for s in STAGES[: stage + 1] for k in s}
    lines: dict[str, list[str]] = {d: [] for d in DOMAINS}
    for e in entries:
        if e["split"] == "train" and e["change"] in kinds:
            lines[str(e["domain"])].append(str(e["id"]))
    need(len({len(v) for v in lines.values()}) == 1, "IMBALANCED", "the fields have different numbers of samples")
    for d, own in lines.items():
        own.sort(key=lambda i: sha256_hex(f"{seed}:{epoch}:{d}:{i}"))
    fields = list(DOMAINS)
    Random(int(sha256_hex(f"{seed}:{epoch}")[:16], 16)).shuffle(fields)  # noqa: S311
    return [i for row in zip(*(lines[d] for d in fields), strict=True) for i in row]


def next_rooms(errors: Mapping[tuple[str, str], int], source: str, count: int) -> dict[str, int]:
    """How many new rooms each field gets, by how often it went wrong on the rooms for choosing. It says how many to make
    and nothing about an answer. New rooms have new numbers, so none is a copy of a case that went wrong."""
    need(source == "validation", "PURPOSE_REFUSED", "only what went wrong while choosing may steer what is made next")
    need(all(d in DOMAINS and c in CHANGES and n >= 0 for (d, c), n in errors.items()), "CONFIG_REFUSED", "counts")
    need(count >= len(DOMAINS), "CONFIG_REFUSED", "each field gets at least one")
    wrong = {d: sum(n for (x, _), n in errors.items() if x == d) for d in DOMAINS}
    # One for each field, so that none is forgotten. The others by the largest remainder.
    free, total = count - len(DOMAINS), sum(wrong.values())
    exact = {d: free * (wrong[d] / total if total else 1 / len(DOMAINS)) for d in DOMAINS}
    out = {d: 1 + int(exact[d]) for d in DOMAINS}
    for d in sorted(DOMAINS, key=lambda d: (-(exact[d] % 1), d))[: count - sum(out.values())]:
        out[d] += 1
    return out
