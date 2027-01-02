"""From an edit that an expert accepted to lists that a ranker could be trained on.

    intake (names, digests and rights, no scenes) -> who may be read -> worlds that belong together -> split
    -> each source: rights again, bytes, digest -> replay on a copy -> what was said about which edit -> shards

No source is opened that its owner did not clear for training, and a permission is asked again before each one. An edit
that nobody commented on stays "nobody said": it is neither a rejection nor half a choice. This compiles data. It
trains nothing, and `train` does not read what it writes.
"""

import math
import os
import shutil
import tempfile
from collections import Counter, defaultdict
from collections.abc import Iterator, Mapping, Sequence
from dataclasses import dataclass, field, replace
from itertools import combinations
from pathlib import Path
from random import Random
from typing import Any, Literal, Protocol

from ..canonical import Json, canonical, digest_of, parse_json, sha256_hex
from ..errors import Refusal, need
from .candidates import Candidate, conflicts, make
from .scene import KINDS, Op, Scene, SceneObject, apply_ops, read_constraint, read_op, read_scene
from .schema import MAX_BRIEF, MAX_CANDIDATES, Sample, Task, closed, judge, open_questions, read_candidate, read_objective, read_timing
from .splits import near_copy, split_of

INTAKE, EDIT, SHARD, MANIFEST, RECEIPT = (
    f"scenographist-model.expert-{k}/v1" for k in ("intake", "edit", "shard", "manifest", "receipt")
)  # fmt: skip
MAX_SOURCES, MAX_SOURCE_BYTES, MAX_BYTES = 5_000, 2 * 1024 * 1024, 512 * 1024 * 1024
#: Lists in one shard. A withdrawal takes whole shards away.
SHARD_LISTS = 32
#: Metres, degrees and other plain numbers that count as the same after a replay.
SAME = 1e-9
#: `evals/ranker/recipe.v1.json` of the product: generated alternatives for each accepted edit, and their seed.
NEGATIVES, NEGATIVE_SEED = 4, 7
type Outcome = Literal["accepted", "tie", "rejected-all", "unknown"]
type Pair = tuple[str, str]


class Rights(Protocol):
    """The authority of the owner, asked anew each time. No implementation for real sources exists in this repository."""

    def epoch(self) -> int:
        """Raised by any withdrawal."""
        ...

    def reference(self, source: str, sha256: str, purpose: str) -> str | None:
        """Of the permission to use exactly these bytes for exactly this, or None."""
        ...


class NoRights:
    """What is true today: nobody cleared anything."""

    def epoch(self) -> int:
        return 0

    def reference(self, source: str, sha256: str, purpose: str) -> str | None:
        return None


# What an owner hands in


@dataclass(frozen=True, slots=True)
class Source:
    """One line of the intake. Nothing of the scene is in it, so it can be read before anything is permitted."""

    id: str
    sha256: str
    size: int
    #: What the owner cleared it for, such as "training" or "evaluation".
    purposes: frozenset[str]
    consent_sha256: str
    #: An opaque name for whoever holds the rights.
    holder: str
    domain: str
    family: str
    world: str
    assets: tuple[str, ...]
    #: Digests of the scene before and after the edit.
    before: str
    after: str
    #: A case that must never be learned from, whatever else is cleared.
    sealed: bool
    #: Opaque originating contributor, independent of the holder of rights.
    contributor: str | None = None
    #: Opaque project origin shared across different worlds in one project.
    project: str | None = None
    #: Optional opaque near-copy component assigned by the data custodian before intake.
    near_copy_group: str | None = None


_SOURCE = (
    "id", "sha256", "bytes", "purposes", "consentSha256", "holder", "domain", "family", "world", "assets", "beforeSha256", "afterSha256", "sealed",
)  # fmt: skip
PURPOSES = frozenset({"training", "evaluation", "retrieval"})


def _hex(value: object) -> bool:
    return isinstance(value, str) and len(value) == 64 and set(value) <= set("0123456789abcdef")


def _name(value: object) -> bool:
    """An opaque id. A path, a sentence or an address does not fit."""
    return isinstance(value, str) and 0 < len(value) <= 64 and value.isascii() and all(c.isalnum() or c in "-_." for c in value) and value[0] != "."


def _source(value: object) -> Source:
    optional = tuple(k for k in ("contributor", "project", "nearCopyGroup") if isinstance(value, Mapping) and k in value)
    v = closed(value, (*_SOURCE, *optional), "a source")
    need(all(_name(v[k]) for k in optional), "INTAKE_REFUSED", "invalid lineage identity")
    names = all(_name(v[k]) for k in ("id", "holder", "domain", "family", "world"))
    lists = all(isinstance(v[k], list) and all(map(_name, v[k])) and len(set(v[k])) == len(v[k]) for k in ("purposes", "assets"))
    need(
        names and lists and all(_hex(v[k]) for k in ("sha256", "consentSha256", "beforeSha256", "afterSha256")), "INTAKE_REFUSED", "a name or digest"
    )
    need(type(v["bytes"]) is int and 0 < v["bytes"] <= MAX_SOURCE_BYTES and type(v["sealed"]) is bool, "INTAKE_REFUSED", "a size or a seal")
    need(set(v["purposes"]) <= PURPOSES, "INTAKE_REFUSED", "a purpose that nobody defined")
    return Source(
        v["id"], v["sha256"], v["bytes"], frozenset(v["purposes"]), v["consentSha256"], v["holder"], v["domain"], v["family"], v["world"],
        tuple(v["assets"]), v["beforeSha256"], v["afterSha256"], v["sealed"], v.get("contributor"), v.get("project"), v.get("nearCopyGroup"),
    )  # fmt: skip


@dataclass(frozen=True, slots=True)
class Intake:
    sources: tuple[Source, ...]
    seed: str
    synthetic: bool
    sha256: str


def read_intake(raw: bytes, sha256: str) -> Intake:
    """`sha256` is the digest that the owner approved, and not one that comes with the file."""
    need(sha256_hex(raw) == sha256, "INTAKE_REFUSED", "not the list that the owner approved")
    v = closed(parse_json(raw, 16 * 1024 * 1024), ("schema", "seed", "synthetic", "sources"), "an intake")
    need(v["schema"] == INTAKE and _name(v["seed"]) and type(v["synthetic"]) is bool, "INTAKE_REFUSED", "another version")
    need(isinstance(v["sources"], list) and 0 < len(v["sources"]) <= MAX_SOURCES, "INTAKE_REFUSED", "no source, or too many")
    sources = tuple(sorted(map(_source, v["sources"]), key=lambda s: s.id))
    need(
        v["synthetic"] or all(s.contributor is not None and s.project is not None for s in sources),
        "INTAKE_REFUSED",
        "real sources require contributor and project lineage",
    )
    for what in ("id", "sha256"):
        need(len({getattr(s, what) for s in sources}) == len(sources), "DUPLICATE_SOURCE", f"one {what} appears twice")
    need(sum(s.size for s in sources) <= MAX_BYTES, "INTAKE_REFUSED", "more than one compilation holds; split it by group")
    return Intake(sources, v["seed"], v["synthetic"], sha256)


# One edit


@dataclass(frozen=True, slots=True)
class Edit:
    """What the expert had before them, what they accepted, and what they said about the other edits."""

    before: Scene
    after: Scene
    task: Task
    #: Cue times of the approved state.
    cues: Mapping[str, int]
    outcome: Outcome
    #: What the expert accepted. More than one only for a tie, none when all were rejected or nobody knows.
    accepted: tuple[Candidate, ...]
    #: Ids of shown edits that the expert rejected by name.
    rejected: tuple[str, ...]


_EDIT = (
    "schema", "source", "baseRevision", "beforeSha256", "before", "after", "afterCues", "brief", "constraints", "objectives", "timing", "shown",
    "shownRevision", "outcome", "accepted", "rejected",
)  # fmt: skip


def read_edit(value: object, source: Source) -> Edit:
    """The record of one source. The before scene, the edit and the alternatives have to be about one revision."""
    v = closed(value, _EDIT, "an edit")
    need(v["schema"] == EDIT and v["source"] == source.id, "EDIT_REFUSED", "another version or another source")
    before, after = read_scene(v["before"]), read_scene(v["after"])
    need(
        before.digest() == source.before == v["beforeSha256"] and after.digest() == source.after, "STALE_REVISION", "not the scenes that were cleared"
    )
    need(
        v["baseRevision"] == before.revision and v["shownRevision"] == before.revision,
        "STALE_REVISION",
        "the edit or its alternatives are of another revision",
    )
    need(after.id == before.id and after.revision > before.revision, "STALE_REVISION", "the approved state does not follow the one before")
    need(isinstance(v["brief"], str) and 0 < len(v["brief"]) <= MAX_BRIEF, "EDIT_REFUSED", "a brief")
    need(all(isinstance(v[k], list) for k in ("constraints", "objectives", "shown", "accepted", "rejected")), "EDIT_REFUSED", "a list")
    need(
        len(v["shown"]) <= MAX_CANDIDATES - 1 and v["outcome"] in ("accepted", "tie", "rejected-all", "unknown"),
        "EDIT_REFUSED",
        "alternatives or outcome",
    )
    timing = read_timing(v["timing"])
    shown = tuple(map(read_candidate, v["shown"]))
    need(len({c.id for c in shown}) == len(shown), "EDIT_REFUSED", "an alternative appears twice")
    accepted = []
    for one in v["accepted"]:
        a = closed(one, ("ops", "cues"), "an accepted edit")
        need(
            isinstance(a["ops"], list) and isinstance(a["cues"], Mapping) and all(type(t) is int for t in a["cues"].values()),
            "EDIT_REFUSED",
            "an edit",
        )
        accepted.append(make([read_op(o) for o in a["ops"]], a["cues"]))
    count, rejected = len(accepted), tuple(v["rejected"])
    need(all(isinstance(i, str) for i in rejected), "EDIT_REFUSED", "a rejection names an alternative")
    need({"accepted": count == 1, "tie": count >= 2}.get(v["outcome"], count == 0), "EDIT_REFUSED", "the outcome and the edits disagree")
    need(
        len(set(rejected)) == len(rejected) and set(rejected) <= {c.id for c in shown}, "EDIT_REFUSED", "a rejection of something that was not shown"
    )
    need(v["outcome"] != "rejected-all" or (shown and len(rejected) == len(shown)), "EDIT_REFUSED", "not every alternative was rejected by name")
    need(v["outcome"] != "unknown" or not rejected, "EDIT_REFUSED", "somebody who said nothing also rejected nothing")
    cues = v["afterCues"]
    need(isinstance(cues, Mapping) and all(type(t) is int for t in cues.values()), "EDIT_REFUSED", "cue times")
    task = Task(
        before, v["brief"], tuple(map(read_constraint, v["constraints"])), tuple(read_objective(o, before, timing) for o in v["objectives"]),
        timing, shown,
    )  # fmt: skip
    return Edit(before, after, task, dict(cues), v["outcome"], tuple(accepted), rejected)


def _same(a: object, b: object) -> bool:
    if isinstance(a, tuple) and isinstance(b, tuple):
        return len(a) == len(b) and all(math.isclose(x, y, rel_tol=0, abs_tol=SAME) for x, y in zip(a, b, strict=True))
    return a == b


def differences(a: Scene, b: Scene) -> list[tuple[str, str]]:
    """Object and field, wherever two scenes say something else. Order and revision don't count."""
    one, two = a.by_id(), b.by_id()
    out = [(i, "exists") for i in sorted(one.keys() ^ two.keys())]
    names = [f for f in SceneObject.__dataclass_fields__ if f != "id"]
    out += [(i, f) for i in sorted(one.keys() & two.keys()) for f in names if not _same(getattr(one[i], f), getattr(two[i], f))]
    if a.discipline != b.discipline or not _same(a.bounds, b.bounds):
        out.append(("", "room"))
    return out


_CHANGES = {"move": "position", "resize": "size", "rotate": "rotation", "set material": "material", "set notes": "notes", "reparent": "parent"}


def replay(edit: Edit, one: Candidate) -> list[tuple[str, str]]:
    """Makes the accepted edit again on a copy of the scene before, and compares. Gives what the edit changed.

    A tie has one approved state for each of its edits, and the record holds the first."""
    need(not conflicts(one.ops), "REPLAY_CONFLICT", "the edit gives one object two values")
    need(set(one.cues) <= set(edit.task.timing.cues), "REPLAY_FAILED", "a cue that is not in the piece")
    need(not {i for i, t in one.cues.items() if t != edit.task.timing.cues[i]} & edit.task.timing.muted, "REPLAY_FAILED", "a muted cue moved")
    try:
        made = apply_ops(edit.before, one.ops)
    except Refusal as refusal:
        raise Refusal("REPLAY_FAILED", f"the edit can't be made again: {refusal.code}") from None
    touched = {(o.target, _CHANGES[o.type]) for o in one.ops}
    left = differences(made, edit.after)
    # Something else changed between the two states. Whoever approved the second one did not judge this edit alone.
    need(all(d in touched for d in left), "REPLAY_UNTOUCHED_CHANGED", "the approved state differs where the edit changed nothing")
    need(not left, "REPLAY_MISMATCH", "the edit does not lead to the approved state")
    need({**edit.task.timing.cues, **one.cues} == dict(edit.cues), "REPLAY_MISMATCH", "the cues are not those of the approved state")
    return differences(edit.before, made)


def _effect(edit: Edit, c: Candidate) -> str | None:
    """What an edit leaves behind, so that two ways to one state are one edit."""
    verdict = judge(edit.task, c)
    if verdict.after is None:
        return None
    return digest_of([[o.to_json() for o in sorted(verdict.after.objects, key=lambda o: o.id)], dict(sorted(verdict.cues.items()))])


# What may be learned from one edit


@dataclass(frozen=True, slots=True)
class Judged:
    """One list: a task with its candidates, and what was said about them."""

    source: Source
    task: Task
    outcome: Outcome
    #: Better and worse. Both were seen, and both were judged by name.
    said: tuple[Pair, ...]
    #: Better and worse, where the worse one was generated here and no person saw it.
    generated: tuple[Pair, ...]
    #: Shown edits that nobody said anything about.
    unsaid: tuple[str, ...]
    #: Whether what was accepted was among what was shown.
    inside: bool
    #: Fields that the accepted edit changed, and cues.
    changes: int


def _generated(edit: Edit, taken: set[str], seed: str) -> list[Candidate]:
    """Moves of one thing to a random allowed place. They are controls, and no answer of the expert."""
    r = Random(int(sha256_hex(f"{NEGATIVE_SEED}:{seed}")[:16], 16))  # noqa: S311
    w, d, _ = edit.before.bounds
    free = [o for o in edit.before.objects if not o.locked and KINDS[o.kind][0]]
    out: list[Candidate] = []
    for _ in range(40 * NEGATIVES if free else 0):
        o = free[r.randrange(len(free))]
        c = make([Op("move", o.id, (round(r.uniform(-w / 2, w / 2), 2), o.position[1], round(r.uniform(-d / 2, d / 2), 2)))])
        effect = _effect(edit, c)
        if effect and effect not in taken and judge(edit.task, c).feasible and not open_questions(edit.task, c):
            taken.add(effect)
            out.append(c)
        if len(out) == NEGATIVES:
            break
    return out


def judged(edit: Edit, source: Source, *, negatives: bool = True) -> Judged:
    """Pairs that somebody really decided. The rules of the task come first: a forbidden edit is in no pair."""
    task, changes = edit.task, 0
    #: What an edit leaves behind, to every shown edit that leaves it.
    shown: dict[str, list[str]] = defaultdict(list)
    for c in task.candidates:
        shown[_effect(edit, c) or c.id].append(c.id)
    chosen: list[str] = []
    done: set[str] = set()
    extra: list[Candidate] = []
    for n, one in enumerate(edit.accepted):
        if n == 0:
            changes = len(replay(edit, one)) + len({i for i, t in one.cues.items() if t != task.timing.cues[i]})
            need(changes, "EDIT_EMPTY", "the accepted edit changes nothing")
        need(not conflicts(one.ops), "REPLAY_CONFLICT", "the edit gives one object two values")
        # The same edit written in another way is the one that was shown.
        effect = _effect(edit, one) or one.id
        need(effect not in done, "EDIT_REFUSED", "a tie of one edit with itself")
        done.add(effect)
        twins = shown.get(effect, [])
        need(not set(twins) & set(edit.rejected), "EDIT_REFUSED", "an edit was accepted and rejected")
        if not twins:
            extra.append(one)
        chosen.append(one.id if one.id in twins or not twins else twins[0])
    whole = replace(task, candidates=(*task.candidates, *extra))
    # What the planner's gate lets through, and nothing else.
    allowed = {c.id for c in whole.candidates if not conflicts(c.ops) and judge(whole, c).feasible and not open_questions(whole, c)}
    need(set(chosen) <= allowed, "ACCEPTED_BREAKS_A_RULE", "the accepted edit breaks a rule of its own task, or a requirement is open")
    rejected = [i for i in edit.rejected if i in allowed]
    said = tuple((a, b) for a in chosen for b in rejected)
    made: list[Candidate] = []
    if negatives and edit.outcome in ("accepted", "tie"):
        taken = {e for c in whole.candidates if (e := _effect(edit, c))} | {e for e in [_effect(edit, make(()))] if e}
        made = _generated(edit, taken, source.id)[: MAX_CANDIDATES - len(whole.candidates)]
    unsaid = tuple(c.id for c in task.candidates if c.id not in {*chosen, *edit.rejected})
    return Judged(
        source, replace(whole, candidates=(*whole.candidates, *made)), edit.outcome, said, tuple((a, c.id) for a in chosen for c in made), unsaid,
        not extra, changes,
    )  # fmt: skip


# Who may be read, and which split a world is in


def together(sources: Sequence[Source]) -> dict[str, str]:
    """Source id to the name of its group. Sources belong together when they share a project, world, family, asset, contributor or
    scene, also through others. A group goes to one split as a whole."""
    parent = {s.id: s.id for s in sources}

    def find(i: str) -> str:
        while parent[i] != i:
            parent[i] = parent[parent[i]]
            i = parent[i]
        return i

    first: dict[tuple[str, str], str] = {}
    for s in sources:
        keys = [("world", s.world), ("family", s.family), ("scene", s.before), ("scene", s.after), *(("asset", a) for a in s.assets)]
        if s.contributor is not None:
            keys.append(("contributor", s.contributor))
        if s.project is not None:
            keys.append(("project", s.project))
        if s.near_copy_group is not None:
            keys.append(("near-copy", s.near_copy_group))
        for key in keys:
            a, b = sorted((find(first.setdefault(key, s.id)), find(s.id)))
            # The smallest id names the group, so the order of the list doesn't matter.
            parent[b] = a
    return {i: find(i) for i in parent}


@dataclass(slots=True)
class Compiled:
    lists: list[tuple[str, Judged]] = field(default_factory=list)
    #: Source id to a fixed word, for each that gave no list.
    refused: dict[str, str] = field(default_factory=dict)
    #: Source id to its permission.
    permissions: dict[str, str] = field(default_factory=dict)
    groups: dict[str, str] = field(default_factory=dict)


def _may(s: Source, groups: Mapping[str, str], closed_groups: set[str]) -> str | None:
    """Why this source is not even asked for."""
    if s.sealed:
        return "sealed"
    if "training" not in s.purposes:
        return "no-training-right"
    if groups[s.id] in closed_groups:
        return "related-to-held-out"
    return None


def _bytes(folder: Path, s: Source) -> bytes:
    where = folder / f"{s.id}.json"
    handle = os.open(where, os.O_RDONLY | getattr(os, "O_NOFOLLOW", 0))
    with os.fdopen(handle, "rb") as f:
        raw = f.read(s.size + 1)
    need(len(raw) == s.size and sha256_hex(raw) == s.sha256, "SOURCE_CHANGED", "not the bytes that were cleared")
    return raw


def gather(folder: Path, intake: Intake, rights: Rights, *, negatives: bool = True) -> Compiled:
    """Reads what may be read, one source at a time. A source that can't be used is counted and left out."""
    out = Compiled(groups=together(intake.sources))
    #: A world with a sealed or an evaluation-only case teaches nothing, also not through its other scenes.
    held_out = {out.groups[s.id] for s in intake.sources if s.sealed or "training" not in s.purposes}
    checked: dict[str, str] = {}
    denied: set[str] = set()
    for s in intake.sources:
        if why := _may(s, out.groups, held_out):
            out.refused[s.id] = why
            continue
        reference = rights.reference(s.id, s.sha256, "training")
        if not reference:
            out.refused[s.id] = "not-permitted"
            denied.add(out.groups[s.id])
            continue
        checked[s.id] = reference
    rooms: list[tuple[str, Sample]] = []
    for s in intake.sources:
        if s.id not in checked:
            continue
        if out.groups[s.id] in denied:
            out.refused[s.id] = "related-to-withdrawn"
            continue
        reference = checked[s.id]
        need(rights.reference(s.id, s.sha256, "training") == reference, "RIGHTS_WITHDRAWN", "before a source was read")
        out.permissions[s.id] = reference
        try:
            edit = read_edit(parse_json(_bytes(folder, s)), s)
            group = out.groups[s.id]
            rooms.append((group, Sample(s.id, group, None, "expert", "", edit.task)))
            one = judged(edit, s, negatives=negatives)
        except FileNotFoundError:
            out.refused[s.id] = "SOURCE_MISSING"
            continue
        except Refusal as refusal:
            out.refused[s.id] = refusal.code
            continue
        if not one.said and not one.generated:
            out.refused[s.id] = {"unknown": "nobody-said", "rejected-all": "all-rejected"}.get(one.outcome, "nothing-to-compare")
            continue
        out.lists.append((group, one))
    _copies(out, rooms)
    return out


def _copies(out: Compiled, known: Sequence[tuple[str, Sample]]) -> None:
    """Joins groups whose rooms are near copies of each other although nobody said that they are related."""
    alias: dict[str, str] = {}

    def name(g: str) -> str:
        while g in alias:
            g = alias[g]
        return g

    # Only rooms with as many things can be copies of each other.
    rooms: dict[int, list[tuple[str, Sample]]] = defaultdict(list)
    for group, sample in known:
        rooms[len(sample.task.scene.objects)].append((group, sample))
    for alike in rooms.values():
        for (g, a), (h, b) in combinations(alike, 2):
            x, y = sorted((name(g), name(h)))
            if x != y and near_copy(a, b):
                alias[y] = x
    out.lists = [(name(g), one) for g, one in out.lists]
    out.groups = {i: name(g) for i, g in out.groups.items()}


# What is written


def _row(one: Judged) -> dict[str, Json]:
    t = one.task
    return {
        "schema": SHARD, "list": _list_id(one), "scene": t.scene.to_json(), "brief": t.brief, "constraints": [c.to_json() for c in t.constraints],
        "objectives": [o.to_json() for o in t.objectives], "timing": t.timing.to_json(), "candidates": [c.to_json() for c in t.candidates],
        "outcome": one.outcome, "said": [list(p) for p in one.said], "generated": [list(p) for p in one.generated], "unsaid": list(one.unsaid),
    }  # fmt: skip


def _list_id(one: Judged) -> str:
    return f"list-{sha256_hex(one.source.sha256)[:16]}"


def _imbalance(counts: Mapping[str, int]) -> dict[str, Json]:
    total = sum(counts.values())
    return (
        {"most": max(counts.values()) / total, "effective": total**2 / sum(n * n for n in counts.values())}
        if total
        else {"most": None, "effective": None}
    )


def _receipt(intake: Intake, made: Compiled, manifest_sha256: str) -> dict[str, Json]:
    """Counts and fixed words. No name of a source, a scene or a person."""
    domain = {s.id: s.domain for s in intake.sources}
    rows: dict[str, Counter[str]] = defaultdict(Counter)
    for s in intake.sources:
        rows[s.domain].update({"sources": 1, "refused": 0, "lists": 0, "pairsSaid": 0, "pairsGenerated": 0})
    for _, one in made.lists:
        rows[one.source.domain].update({
            "lists": 1, "pairsSaid": len(one.said), "pairsGenerated": len(one.generated), "unsaid": len(one.unsaid),
                "acceptedNotShown": not one.inside,
            "acceptedChangesMore": one.changes > 1, f"outcome:{one.outcome}": 1,
        })  # fmt: skip
    for i in made.refused:
        rows[domain[i]]["refused"] += 1
    # Adding two counters would drop what is zero, and a zero is something to report.
    total: Counter[str] = Counter()
    for c in rows.values():
        total.update(c)
    body: dict[str, Json] = {
        "schema": RECEIPT, "synthetic": intake.synthetic, "intakeSha256": intake.sha256, "manifestSha256": manifest_sha256,
        "totals": dict(sorted(total.items())), "refused": dict(sorted(Counter(made.refused.values()).items())),
        "groups": len({g for g, _ in made.lists}), "domains": {d: dict(sorted(c.items())) for d, c in sorted(rows.items())},
        "imbalance": {k: _imbalance({d: c[k] for d, c in rows.items()}) for k in ("lists", "pairsSaid")},
    }  # fmt: skip
    return {**body, "sha256": digest_of(body)}


def export(folder: Path, out: Path, intake: Intake, rights: Rights, *, negatives: bool = True) -> tuple[dict[str, Json], dict[str, Json]]:
    """Compiles all sources into a new folder, or leaves nothing behind. Gives the manifest and the receipt.

    The same sources and seed give the same bytes. A withdrawal at any moment before the folder gets its name ends it.
    """
    need(not out.exists(), "DATASET_EXISTS", "a compiled set is never written over")
    start = rights.epoch()
    made = gather(folder, intake, rights, negatives=negatives)
    need(made.lists, "NOTHING_TO_LEARN", f"no source gave a list: {dict(sorted(Counter(made.refused.values()).items()))}")
    out.parent.mkdir(parents=True, exist_ok=True)
    staging = Path(tempfile.mkdtemp(prefix=f".{out.name}.", suffix=".staging", dir=out.parent))
    try:
        (staging / "shards").mkdir(parents=True)
        shards: list[Json] = []
        for split in ("train", "validation"):
            own = sorted((one for g, one in made.lists if _split(g, intake.seed) == split), key=_list_id)
            for at in range(0, len(own), SHARD_LISTS):
                part = own[at : at + SHARD_LISTS]
                raw = "".join(canonical(_row(one)) + "\n" for one in part).encode()
                name = sha256_hex(raw)
                (staging / "shards" / f"{name}.jsonl").write_bytes(raw)
                shards.append({
                    "sha256": name, "bytes": len(raw), "split": split,
                    "lists": [
                        {
                            "list": _list_id(one), "source": one.source.id, "sourceSha256": one.source.sha256, "group": made.groups[one.source.id],
                            "consentSha256": one.source.consent_sha256, "permission": made.permissions[one.source.id], "domain": one.source.domain,
                        } for one in part
                    ],
                })  # fmt: skip
        published = {group for group, _ in made.lists}
        groups: dict[str, list[dict[str, Json]]] = defaultdict(list)
        members = [s for s in sorted(intake.sources, key=lambda s: s.id) if made.groups[s.id] in published]
        for s in members:
            groups[made.groups[s.id]].append({"source": s.id, "sourceSha256": s.sha256, "permission": made.permissions[s.id]})
        origins = {sha256_hex(s.id): made.groups[s.id] for s in members}
        body: dict[str, Json] = {
            "schema": MANIFEST, "synthetic": intake.synthetic, "purpose": "training", "intakeSha256": intake.sha256, "seed": intake.seed,
            "epoch": start,
            "generatedAlternatives": {"perEdit": NEGATIVES if negatives else 0, "seed": NEGATIVE_SEED}, "shards": shards,
            "withdrawn": [], "replaces": None, "sourceGroups": origins, "groupPermissions": dict(groups),
        }  # fmt: skip
        manifest: dict[str, Json] = {**body, "sha256": digest_of(body)}
        receipt = _receipt(intake, made, str(manifest["sha256"]))
        (staging / "manifest.json").write_text(canonical(manifest) + "\n", "utf-8")
        (staging / "receipt.json").write_text(canonical(receipt) + "\n", "utf-8")
        # The last word: everything that went in is still permitted, one by one, and nobody withdrew anything meanwhile.
        for s in members:
            need(
                rights.reference(s.id, s.sha256, "training") == made.permissions[s.id],
                "RIGHTS_WITHDRAWN",
                "during the work",
            )
        need(rights.epoch() == start, "RIGHTS_WITHDRAWN", "a right was withdrawn during the work")
        staging.rename(out)
    except BaseException:
        shutil.rmtree(staging, ignore_errors=True)
        raise
    return manifest, receipt


def _split(group: str, seed: str) -> str:
    """Training and validation only. What is held out for a test is sealed and never comes here."""
    return "train" if split_of(group, seed) == "train" else "validation"


# What reads it, and what a withdrawal does


def read_manifest(root: Path) -> dict[str, Any]:
    v: dict[str, Any] = parse_json((root / "manifest.json").read_bytes(), 64 * 1024 * 1024)
    need(isinstance(v, dict) and v.get("schema") == MANIFEST and v.get("purpose") == "training", "MANIFEST_REFUSED", "another version")
    need(digest_of({k: x for k, x in v.items() if k != "sha256"}) == v.get("sha256"), "MANIFEST_REFUSED", "the manifest was changed")
    return v


@dataclass(frozen=True, slots=True)
class List:
    """What a ranker may see of one list, and what was said. The names of its source are not here."""

    id: str
    task: Task
    said: tuple[Pair, ...]
    generated: tuple[Pair, ...]

    def grades(self, *, generated: bool = False) -> dict[str, int]:
        """1 for accepted and 0 for rejected. Whoever is not in it was not judged and takes no part in a loss."""
        pairs = self.said + (self.generated if generated else ())
        return {b: 0 for _, b in pairs} | {a: 1 for a, _ in pairs}


def _read_list(value: object) -> List:
    fields = ("schema", "list", "scene", "brief", "constraints", "objectives", "timing", "candidates", "outcome", "said", "generated", "unsaid")
    v = closed(value, fields, "a list")
    need(v["schema"] == SHARD, "SAMPLE_REFUSED", "another version")
    scene, timing = read_scene(v["scene"]), read_timing(v["timing"])
    task = Task(
        scene, v["brief"], tuple(map(read_constraint, v["constraints"])), tuple(read_objective(o, scene, timing) for o in v["objectives"]), timing,
        tuple(map(read_candidate, v["candidates"])),
    )  # fmt: skip
    ids = {c.id for c in task.candidates}
    need(len(ids) == len(task.candidates), "SAMPLE_REFUSED", "a candidate appears twice")

    def comparisons(key: str) -> tuple[Pair, ...]:
        items = v[key]
        need(
            isinstance(items, list)
            and all(isinstance(p, list) and len(p) == 2 and all(isinstance(i, str) and i in ids for i in p) and p[0] != p[1] for p in items),
            "SAMPLE_REFUSED",
            "each pair must name two different candidates",
        )
        return tuple((a, b) for a, b in items)

    said, generated = comparisons("said"), comparisons("generated")
    positive = {a for a, _ in (*said, *generated)}
    negative = {b for _, b in (*said, *generated)}
    observed = {i for pair in said for i in pair}
    need(
        bool(positive)
        and v["outcome"] in ("accepted", "tie")
        and not positive & negative
        and len(said) == len(set(said))
        and len(generated) == len(set(generated))
        and not observed & {b for _, b in generated},
        "SAMPLE_REFUSED",
        "inconsistent judgments or generated controls",
    )
    need(
        isinstance(v["unsaid"], list) and all(isinstance(i, str) and i in ids - (positive | negative) for i in v["unsaid"]),
        "SAMPLE_REFUSED",
        "unjudged alternatives cannot carry a label",
    )
    return List(v["list"], task, said, generated)


def _group_permissions(manifest: Mapping[str, Any]) -> dict[str, list[Mapping[str, Any]]]:
    """Resolve all authoritative group members, including those without a published row."""
    listed: dict[str, list[Mapping[str, Any]]] = defaultdict(list)
    splits: dict[str, str] = {}
    seen: set[str] = set()
    for shard in manifest["shards"]:
        split = shard["split"]
        need(split in ("train", "validation"), "MANIFEST_REFUSED", "invalid expert split")
        for own in shard["lists"]:
            group, source = own["group"], own["source"]
            need(splits.setdefault(group, split) == split, "MANIFEST_REFUSED", "a source group crosses expert splits")
            need(source not in seen, "MANIFEST_REFUSED", "a source supplies multiple published rows")
            seen.add(source)
            listed[group].append(own)
    groups = manifest.get("groupPermissions", listed)
    need(isinstance(groups, Mapping) and groups.keys() == listed.keys(), "MANIFEST_REFUSED", "group permission coverage")
    keys = ("source", "sourceSha256", "permission")
    origins = {}
    for group, members in groups.items():
        need(isinstance(members, list), "MANIFEST_REFUSED", "group permission records")
        by_source = {}
        for own in members:
            need(
                isinstance(own, Mapping)
                and _name(own.get("source"))
                and _hex(own.get("sourceSha256"))
                and isinstance(own.get("permission"), str)
                and bool(own["permission"]),
                "MANIFEST_REFUSED",
                "a source has no bound group permission",
            )
            source = own["source"]
            alias = sha256_hex(source)
            need(alias not in origins, "MANIFEST_REFUSED", "a source belongs to more than one group record")
            origins[alias] = group
            by_source[source] = tuple(own[k] for k in keys)
        need(
            all(by_source.get(own["source"]) == tuple(own[k] for k in keys) for own in listed[group]),
            "MANIFEST_REFUSED",
            "a row does not match its group permission",
        )
    need(manifest.get("sourceGroups", origins) == origins, "MANIFEST_REFUSED", "re-export the set with complete group permissions")
    return dict(groups)


def read_lists(root: Path, split: str, manifest_sha256: str, rights: Rights) -> Iterator[List]:
    """The lists of one split. Every source of a shard has to be permitted now, or the shard is not opened.

    All published descendants in the same group must still have permission. The authority epoch invalidates cached
    group checks, including during iteration. Each exported source is also checked immediately before its list is given."""

    def still(own: Mapping[str, Any]) -> None:
        found = rights.reference(own["source"], own["sourceSha256"], "training")
        need(found == own["permission"], "RIGHTS_WITHDRAWN", "a source of this shard may not be used any more")

    need(split in ("train", "validation"), "PURPOSE_REFUSED", "train or validation")
    path = root / "manifest.json"
    revision = path.stat()
    manifest = read_manifest(root)

    def same_manifest() -> None:
        try:
            current = path.stat()
        except FileNotFoundError as error:
            raise Refusal("DATASET_CHANGED", "the named set was removed") from error
        need(
            (current.st_dev, current.st_ino, current.st_mtime_ns, current.st_ctime_ns)
            == (revision.st_dev, revision.st_ino, revision.st_mtime_ns, revision.st_ctime_ns),
            "DATASET_CHANGED",
            "the named set was replaced during iteration",
        )

    same_manifest()
    need(manifest["sha256"] == manifest_sha256, "DATASET_CHANGED", "not the set that was named")
    groups = _group_permissions(manifest)
    checked: dict[str, int] = {}

    def check_group(group: str) -> None:
        epoch = rights.epoch()
        if checked.get(group) != epoch:
            for origin in groups[group]:
                still(origin)
            need(rights.epoch() == epoch, "RIGHTS_WITHDRAWN", "rights changed while checking a source group")
            checked[group] = epoch

    for shard in manifest["shards"]:
        if shard["split"] != split:
            continue
        for own in shard["lists"]:
            check_group(own["group"])
        same_manifest()
        try:
            raw = (root / "shards" / f"{shard['sha256']}.jsonl").read_bytes()
        except FileNotFoundError as error:
            raise Refusal("DATASET_CHANGED", "a named shard disappeared") from error
        need(sha256_hex(raw) == shard["sha256"], "DATASET_CHANGED", "a shard was changed")
        rows = [_read_list(parse_json(line)) for line in raw.splitlines()]
        need([r.id for r in rows] == [own["list"] for own in shard["lists"]], "DATASET_CHANGED", "other lists than the manifest names")
        for own, row in zip(shard["lists"], rows, strict=True):
            check_group(own["group"])
            still(own)
            need(rights.epoch() == checked[own["group"]], "RIGHTS_WITHDRAWN", "rights changed before release")
            same_manifest()
            yield row


def withdraw(root: Path, sources: Sequence[str]) -> dict[str, Json]:
    """Removes every shard with a descendant in a withdrawn source group, then changes the dataset digest.

    Whatever names the old digest, such as a permission, a paused run or a finished ranker, no longer names a set that
    exists. The other lists of a removed shard come back with a new export.
    """
    manifest, gone = read_manifest(root), set(sources)
    need(gone and all(map(_name, gone)), "INTAKE_REFUSED", "name the sources")
    aliases = manifest.get("sourceGroups", {})
    hashes = {sha256_hex(source) for source in gone}
    groups = {aliases[key] for key in hashes if key in aliases}
    groups.update(own["group"] for shard in manifest["shards"] for own in shard["lists"] if own["source"] in gone)
    lost = [s for s in manifest["shards"] if any(own["group"] in groups for own in s["lists"])]
    kept = [s for s in manifest["shards"] if s not in lost]
    # The manifest goes first. If the rest fails, no reader finds the shards any more.
    body = {k: v for k, v in manifest.items() if k != "sha256"}
    body |= {"shards": kept, "withdrawn": sorted({*manifest["withdrawn"], *hashes}), "replaces": manifest["sha256"]}
    remaining = {own["group"] for shard in kept for own in shard["lists"]}
    if "sourceGroups" in body:
        body["sourceGroups"] = {key: group for key, group in aliases.items() if group in remaining}
    if "groupPermissions" in body:
        body["groupPermissions"] = {group: entries for group, entries in manifest["groupPermissions"].items() if group in remaining}
    new = {**body, "sha256": digest_of(body)}
    fresh = root / ".manifest.json.new"
    fresh.write_text(canonical(new) + "\n", "utf-8")
    fresh.replace(root / "manifest.json")
    for s in lost:
        (root / "shards" / f"{s['sha256']}.jsonl").unlink(missing_ok=True)
    # Its counts are those of the old set.
    (root / "receipt.json").unlink(missing_ok=True)
    return {
        "manifestSha256": new["sha256"], "replaces": manifest["sha256"], "shardsRemoved": [s["sha256"] for s in lost],
        "listsRemoved": sum(len(s["lists"]) for s in lost), "listsKept": sum(len(s["lists"]) for s in kept),
    }  # fmt: skip


def eligible(root: Path, manifest_sha256: str, rights: Rights) -> list[str]:
    """What stands against using something that was made from this set, such as a checkpoint. Empty when nothing does."""
    try:
        manifest = read_manifest(root)
    except (OSError, Refusal):
        return ["the set is not there any more"]
    if manifest["sha256"] != manifest_sha256:
        return ["the set was changed by a withdrawal" if manifest["withdrawn"] else "another set"]
    try:
        sources = [own for group in _group_permissions(manifest).values() for own in group]
    except Refusal:
        return ["the set lacks complete group permissions"]
    epoch = rights.epoch()
    lost = sum(rights.reference(own["source"], own["sourceSha256"], "training") != own["permission"] for own in sources)
    if rights.epoch() != epoch:
        return ["rights changed while checking the set"]
    try:
        if read_manifest(root)["sha256"] != manifest_sha256:
            return ["the set changed while checking group permissions"]
    except (OSError, Refusal):
        return ["the set is not there any more"]
    return [f"{lost} of {len(sources)} sources may not be used any more"] if lost else []
