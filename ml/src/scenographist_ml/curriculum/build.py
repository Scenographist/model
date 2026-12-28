"""The curriculum as a data set: who is related to whom, what is in it, what is missing, and how a simple scorer does in each domain.

The existing reader opens it. Rooms that share a world, a scene or an asset, also through a third one, are one family, and
a family is in one split. Rooms that fall into the test split are left out: whoever has the seed can make them, so they
could not stay sealed. A real holdout has to come from somewhere else.
"""

import functools
import itertools
import math
from collections import Counter, defaultdict
from collections.abc import Callable, Collection, Iterable, Mapping, Sequence
from dataclasses import dataclass
from typing import Any

from ..canonical import Json, canonical, digest_of, sha256_hex
from ..data import challenge
from ..data.files import frozen
from ..data.labels import label
from ..data.schema import Labels, Sample, sample_digest
from ..data.splits import Split, apart, build_manifest, near_copy, split_of
from ..errors import Refusal, need
from ..evaluation.metrics import mean, ndcg, wilson
from ..planner.baseline import plan, revision_of
from ..planner.score import BASELINES, Scorer
from ..runtime.artifacts import pretty
from .facts import FACTS, facts, slack
from .scenes import DOMAINS, GENERATOR, KINDS, TOPICS, Kind, Lineage, Room, room

SCHEMA = "scenographist-model.domain-curriculum/v1"
RESULTS_SCHEMA = "scenographist-model.domain-curriculum-results/v1"
SEED = "domain-curriculum-2026-12-28"
#: Rooms of each topic in each domain. Of every four, two are revisions of one scene.
ROOMS = 8
#: The most samples that one domain, topic or version may have for each one of the smallest, in training.
MOST_UNEVEN = 2.0
#: Below this many metres or seconds between the nearest edit and the rule, a question counts as fine, and then as middle.
FINE, MIDDLE = 0.1, 0.4
#: Where material may come from. Everything else is refused, whatever licence it claims, until somebody admits it.
ADMITTED = frozenset({"authored-synthetic"})
EXPECTED: Mapping[Kind, str | None] = {"plain": None, "changed": None, "impossible": "no-feasible-candidate", "open": "unknown-requirement"}


@dataclass(frozen=True, slots=True)
class Item:
    room: Room
    kind: Kind
    sample: Sample
    labels: Labels
    split: Split
    level: str
    #: Rules that the edits of this sample break, by the exact check.
    codes: tuple[str, ...]


@dataclass(frozen=True, slots=True)
class Curriculum:
    items: tuple[Item, ...]
    dataset: Mapping[str, Json]
    #: Families that are not in it, for each reason.
    left_out: Mapping[str, int]

    def samples(self) -> list[Sample]:
        return [i.sample for i in self.items]

    def labels(self) -> dict[str, Labels]:
        return {i.sample.id: i.labels for i in self.items}


def admit(sources: Iterable[Mapping[str, Any]]) -> None:
    """Every source with its basis. One that nobody admitted stops the build before its content is used."""
    for s in sources:
        need(set(s) == {"id", "basis"} and s["basis"] in ADMITTED, "SOURCE_REFUSED", "a source is not admitted")


def families(lineages: Sequence[Lineage], seed: str) -> list[str]:
    """One name for all that are related, directly or through others. It says nothing about what is in them."""
    parent: dict[str, str] = {}

    def top(key: str) -> str:
        while parent.setdefault(key, key) != key:
            parent[key] = key = parent[parent[key]]
        return key

    for one in lineages:
        first, *rest = map(top, one.keys())
        for other in rest:
            low, high = sorted((top(first), top(other)))
            parent[high] = low
    least: dict[str, str] = {}
    for one in lineages:
        for key in one.keys():
            least[top(key)] = min(least.get(top(key), key), key)
    return [f"f{sha256_hex(f'{seed}:{least[top(one.keys()[0])]}')[:12]}" for one in lineages]


def pair_problems(made: Room, samples: Mapping[Kind, Sample], labels: Mapping[Kind, Labels]) -> list[str]:
    """Whether the versions of a room differ in one rule only, and whether the exact check and the labels agree with its builder."""
    out, texts = [], {k: s.to_json() for k, s in samples.items()}
    same = ("scene", "objectives", "timing", "candidates", "allowedOps", "vocabulary")
    first = texts["plain"]
    for kind in samples:
        text, own = texts[kind], labels[kind]
        rules, others = (t["constraints"] for t in (text, first))
        assert isinstance(rules, list) and isinstance(others, list)  # noqa: S101 - for the type checker
        different = len(rules) != len(others) or sum(a != b for a, b in zip(rules, others, strict=True)) != (kind != "plain")
        if different or any(digest_of(text[k]) != digest_of(first[k]) for k in same):
            out.append(f"{kind}: differs in something else than one rule")
        if (own.reason if own.expected == "abstain" else None) != EXPECTED[kind]:
            out.append(f"{kind}: expects another answer")
        if kind in made.right:
            best = own.candidates[made.right[kind]]
            if not best.feasible or best.grade < max(c.grade for c in own.candidates.values()):
                out.append(f"{kind}: what the builder calls right is not")
            if any(own.candidates[i].feasible for i in made.breaks[kind]):
                out.append(f"{kind}: what the builder calls broken is not")
    if labels["changed"].candidates[made.right["plain"]].feasible:
        out.append("changed: the old answer still holds")
    return out


def checked(sample: Sample, labels: Labels) -> tuple[tuple[str, ...], list[str]]:
    """The rules that its edits break by the exact check, and the edits about which the labels say something else."""
    text, codes, other = sample.to_json(), set[str](), list[str]()
    for c in sample.task.candidates:
        found = facts(text, c.to_json())
        codes.update(found)
        if found != tuple(sorted({str(w["code"]) for w in labels.candidates[c.id].witnesses})):
            other.append(f"{sample.id} {c.id}")
    return tuple(sorted(codes)), other


def _level(sample: Sample) -> str:
    near = slack(sample.to_json())
    return "open" if near is None else "fine" if near < FINE else "middle" if near < MIDDLE else "coarse"


def build(seed: str = SEED, rooms: int = ROOMS, withdrawn: Collection[str] = (), others: Sequence[Sample] | None = None) -> Curriculum:
    """`withdrawn` are assets, scenes or worlds. Everything that is related to one goes, and not only the rooms that have it."""
    admit([{"id": GENERATOR, "basis": "authored-synthetic"}])
    made = [room(d, t, n, seed) for d in DOMAINS for t in TOPICS for n in range(rooms)]
    names = families([m.lineage for m in made], seed)
    gone = {f for m, f in zip(made, names, strict=True) if {*m.lineage.keys()} & {f"{k}:{w}" for k in ("world", "scene", "asset") for w in withdrawn}}
    sealed = {f for f in names if split_of(f, seed) == "test"}
    kept = [(m, f) for m, f in zip(made, names, strict=True) if f not in gone | sealed]
    items: list[Item] = []
    for m, family in kept:
        own = {k: m.sample(k, family, seed) for k in KINDS}
        labels = {k: label(s) for k, s in own.items()}
        found = {k: checked(own[k], labels[k]) for k in KINDS}
        problems = pair_problems(m, own, labels) + [d for _, other in found.values() for d in other]
        need(not problems, "CURRICULUM_BROKEN", f"{m.domain}/{m.topic} {m.number}: {'; '.join(problems[:3])}")
        items += [Item(m, k, own[k], labels[k], split_of(family, seed), _level(own[k]), found[k][0]) for k in KINDS]
    near = {i.sample.family for i in items} - {s.family for s in apart([i.sample for i in items], seed)}
    copied = {s.split(" ")[0] for s in contamination([i.sample for i in items if i.sample.family not in near], others)}
    copies = {i.sample.family for i in items if i.sample.id in copied}
    items = [i for i in items if i.sample.family not in near | copies]
    need(items, "CURRICULUM_EMPTY", "nothing is left")
    dataset = build_manifest([i.sample for i in items], {i.sample.id: i.labels for i in items}, seed, near_copies=len(near) + len(copies))
    left = {"testSplit": len(sealed - gone), "withdrawn": len(gone), "nearCopyInAnotherSplit": len(near), "nearCopyOfAnotherSet": len(copies)}
    return Curriculum(tuple(items), dataset, left)


def contamination(samples: Sequence[Sample], others: Sequence[Sample] | None = None) -> list[str]:
    """Rooms that nearly copy one that something is measured with: the challenge rooms, or held-out rooms of the main set."""
    if others is None:
        made, _, main = frozen()
        seed = str(main["seed"])
        others = [*(c.sample for c in challenge.challenges()), *(s for s in made if split_of(s.family, seed) != "train")]
    layouts = {(s.family, s.task.scene.digest()): s for s in others}.values()
    mine = {(s.family, s.task.scene.digest()): s for s in samples}.values()
    return [f"{a.id} {b.id}" for a in mine for b in layouts if near_copy(a, b)]


def unevenness(counts: Mapping[str, int]) -> float:
    """The largest count for each one of the smallest."""
    return math.inf if not counts or not min(counts.values()) else max(counts.values()) / min(counts.values())


def coverage(items: Sequence[Item]) -> dict[str, Json]:
    """How many samples of each sort are in each split, how uneven the training part is, and which failures are rare."""
    out: dict[str, Json] = {}
    sorts: Mapping[str, tuple[Iterable[str], Callable[[Item], str]]] = {
        "domains": (DOMAINS, lambda i: i.room.domain), "topics": (TOPICS, lambda i: i.room.topic), "versions": (KINDS, lambda i: i.kind),
        "sizes": (("small", "medium", "large"), lambda i: i.room.scale), "levels": (("fine", "middle", "coarse", "open"), lambda i: i.level),
    }  # fmt: skip
    for name, (values, of) in sorts.items():
        found = Counter((of(i), i.split) for i in items)
        rows = {v: {s: found[v, s] for s in ("train", "validation")} for v in values}
        uneven = unevenness({v: r["train"] for v, r in rows.items()})
        out[name] = {"samples": rows, "trainingUnevenness": None if math.isinf(uneven) else round(uneven, 3)}
    rules = Counter(code for i in items for code in i.codes)
    cells = Counter((i.room.domain, i.room.topic, i.split) for i in items)
    out["brokenRules"] = {code: {"samples": n, "rare": n < 0.05 * len(items)} for code, n in sorted(rules.items())}
    out["cellsWithoutValidation"] = [f"{d}/{t}" for d in DOMAINS for t in TOPICS if not cells[d, t, "validation"]]
    out["cellsWithoutTraining"] = [f"{d}/{t}" for d in DOMAINS for t in TOPICS if not cells[d, t, "train"]]
    return out


def check_even(items: Sequence[Item], most: float = MOST_UNEVEN) -> None:
    rows = [i for i in items if i.split == "train"]
    domains, versions = Counter(i.room.domain for i in rows), Counter(i.kind for i in rows)
    for name, found in (("domain", {d: domains[d] for d in DOMAINS}), ("version", {str(k): versions[k] for k in KINDS})):
        need(unevenness(found) <= most, "CURRICULUM_UNEVEN", f"one {name} has more than {most} times another one")


#: What no program can add.
MISSING: Mapping[str, str] = {
    "professionalScenes": "none; needs cleared projects and their owners' permission",
    "preferencesByPeople": "none; every preference is a written formula",
    "reviewByDesigners": "none; nobody has said that these rooms are typical of their domain",
    "standards": "none; no length comes from a building rule or an accessibility standard",
    "acousticMeasurement": "none; quiet is a zone and a distance, not a sound level",
    "sealedHoldout": "none here; it has to be made and kept outside this repository",
    "trainingPermission": "none; the rights of every row say not-granted",
}


def manifest(c: Curriculum, seed: str = SEED, rooms: int = ROOMS) -> dict[str, Json]:
    """What is in the curriculum, without a scene, a brief or an answer. Digests are enough to find a change."""
    ranked = [i for i in c.items if i.labels.expected == "rank"]
    teaches = sum(len({x.grade for x in i.labels.candidates.values() if x.feasible}) > 1 for i in ranked)
    related = {i.sample.family for i in c.items}
    body: dict[str, Json] = {
        "schema": SCHEMA, "generator": GENERATOR, "seed": seed, "roomsForEachTopic": rooms, "synthetic": True, "professional": False,
        "rights": {"basis": sorted(ADMITTED), "training": "not-granted", "privateMaterial": False},
        "datasetManifestSha256": c.dataset["sha256"], "counts": {
            "samples": len(c.items), "rooms": len({(i.room.domain, i.room.topic, i.room.number) for i in c.items}), "families": len(related),
            "candidates": sum(len(i.sample.task.candidates) for i in c.items), "familiesLeftOut": dict(c.left_out),
        },
        "facts": {"checks": ["scene-rules", FACTS], "disagreements": 0},
        "preferences": {"basis": "synthetic-formula/1", "byPeople": 0, "samplesWithAnAnswer": len(ranked), "samplesWithAPreference": teaches},
        "coverage": coverage(c.items), "missing": dict(MISSING),
        "entries": [
            {"id": i.sample.id, "family": i.sample.family, "split": i.split, "domain": i.room.domain, "topic": i.room.topic, "version": i.kind,
             "room": i.room.number, "size": i.room.scale, "level": i.level, "sampleSha256": sample_digest(i.sample),
             "labelsSha256": digest_of(i.labels.to_json())}
            for i in sorted(c.items, key=lambda i: i.sample.id)
        ],
    }  # fmt: skip
    return {**body, "sha256": digest_of(body)}


def _score(items: Sequence[Item], scorer: Scorer, name: str) -> dict[str, Json]:
    right, gains, shown = [], [], 0
    for i in items:
        task = i.sample.task
        r = plan(task, revision_of(task), scorer, name)
        shown += sum(not i.labels.candidates[x.candidate.id].feasible for x in r.ranked)
        if i.kind in i.room.right:
            grades = [i.labels.candidates[x.candidate.id].grade for x in r.ranked]
            right.append(bool(grades) and grades[0] == max(grades))
            if (gain := ndcg(grades, 3)) is not None:
                gains.append(gain)
        else:
            right.append(r.reason == EXPECTED[i.kind])
    interval, middle = wilson(sum(right), len(right)), mean(gains)
    return {
        "samples": len(items), "right": sum(right), "interval95": None if interval is None else [round(v, 6) for v in interval],
        "ndcgAt3": None if middle is None else round(middle, 6), "acceptedHardViolations": shown,
    }  # fmt: skip


def results(c: Curriculum, scorers: Mapping[str, Scorer] = BASELINES) -> dict[str, Json]:
    """Each scorer in each domain of the validation part, and its worst domain."""
    held = [i for i in c.items if i.split == "validation"]
    out: dict[str, Json] = {}
    for name, scorer in scorers.items():
        rows = {d: _score([i for i in held if i.room.domain == d], scorer, name) for d in DOMAINS}
        shares = {d: float(str(r["right"])) / int(str(r["samples"])) for d, r in rows.items() if r["samples"]}
        out[name] = {"domains": rows, "worstDomain": min(shares, key=lambda d: (shares[d], d)), "worstShare": round(min(shares.values()), 6)}
    return {
        "schema": RESULTS_SCHEMA, "evidence": "synthetic", "professional": False, "split": "validation", "learnedScorers": 0,
        "curriculumSha256": manifest(c)["sha256"], "scorers": out,
    }  # fmt: skip


def next_rooms(c: Curriculum, failures: Collection[str], budget: int) -> dict[str, int]:
    """How many more rooms of each domain and topic to make, by where a scorer failed while it was developed.

    It takes names of samples and no answers. The new rooms come from the generator with new numbers, so nothing of a failed
    sample is copied. A name that is not in the curriculum is refused, because it may belong to an evaluation."""
    known = {i.sample.id: i for i in c.items}
    need(budget > 0, "BUDGET_REFUSED", "a budget is a positive number of rooms")
    foreign = sorted({*failures} - {*known})
    if foreign:
        raise Refusal("EVALUATION_ONLY", f"{len(foreign)} names are not development samples of this curriculum")
    found = Counter(f"{known[f].room.domain}/{known[f].room.topic}" for f in {*failures})
    if not found:
        return {}
    total, out = sum(found.values()), defaultdict(int)
    for cell, n in found.items():
        out[cell] = budget * n // total
    # What rounding left goes to the cells that lost most by it.
    lost = sorted(found, key=lambda k: (-(budget * found[k] % total), k))
    for cell in itertools.islice(itertools.cycle(lost), budget - sum(out.values())):
        out[cell] += 1
    return {k: v for k, v in sorted(out.items()) if v}


@functools.cache
def curriculum() -> Curriculum:
    c = build()
    check_even(c.items)
    return c


CONTRACTS = "contracts/evaluation/domain-curriculum"


def committed() -> dict[str, bytes]:
    """The files in the repository: digests and counts, no scene and no answer."""
    c = curriculum()
    # One entry on each line, so that a difference can be read.
    text = canonical(manifest(c)).replace(',{"domain":', ',\n{"domain":')
    return {"curriculum.v1.json": (text + "\n").encode(), "results.v1.json": pretty(results(c))}
