"""What a ranking model may see (a sample) and what it is judged by (its labels).

They are two records in two files. A sample never holds a label, so a sample
cannot leak one into retrieval, a prompt or a feature.
"""

from collections.abc import Mapping, Sequence
from dataclasses import dataclass
from typing import Any, Literal

from ..canonical import Json, digest_of
from ..errors import Refusal, need
from .candidates import Candidate, make
from .scene import (
    SUPPORTED_OPS,
    TICKS_PER_SECOND,
    VOCABULARY,
    Constraint,
    Scene,
    Witness,
    apply_ops,
    constraint_failures,
    cue_rule_failures,
    read_constraint,
    read_op,
    read_scene,
    scene_violations,
    timing_problems,
    unknown_constraints,
)

SAMPLE_SCHEMA = "scenographist-model.scene-cue-sample/v2"
LABEL_SCHEMA = "scenographist-model.scene-cue-labels/v1"
MAX_CANDIDATES = 64
MAX_BRIEF = 4000


def closed(value: object, keys: Sequence[str], what: str) -> Mapping[str, Any]:
    if not isinstance(value, Mapping) or set(value) != set(keys):
        raise Refusal("SAMPLE_REFUSED", f"{what} has other fields")
    return value


@dataclass(frozen=True, slots=True)
class Objective:
    """A wish, not a rule. `distance` is between two centres on the floor and `height` is that of a centre, both in
    metres. `cue` is the time at which a cue should start, in ticks."""

    kind: Literal["distance", "height", "cue"]
    refs: tuple[str, ...]
    value: float

    def to_json(self) -> dict[str, Json]:
        return {"kind": self.kind, "refs": list(self.refs), "value": self.value}


@dataclass(frozen=True, slots=True)
class Timing:
    duration: int
    #: Cue id to its start. A visit that happens twice has two ids.
    cues: Mapping[str, int]
    #: Cues in a muted zone. Their times may not change.
    muted: frozenset[str] = frozenset()

    def to_json(self) -> dict[str, Json]:
        return {"durationTicks": self.duration, "cues": dict(self.cues), "muted": sorted(self.muted)}


@dataclass(frozen=True, slots=True)
class Task:
    """One question for a ranker: a frozen scene, a brief, rules, wishes and the edits to choose from."""

    scene: Scene
    brief: str
    constraints: tuple[Constraint, ...]
    objectives: tuple[Objective, ...]
    timing: Timing
    candidates: tuple[Candidate, ...]


@dataclass(frozen=True, slots=True)
class Rights:
    """Synthetic work made for this data set. Making it does not permit training on it."""

    basis: Literal["authored-synthetic"] = "authored-synthetic"
    training: Literal["not-granted"] = "not-granted"

    def to_json(self) -> dict[str, Json]:
        return {"basis": self.basis, "synthetic": True, "training": self.training, "privateMaterial": False}


@dataclass(frozen=True, slots=True)
class Sample:
    id: str
    family: str
    #: Known to the generator and written to the manifest only: "infeasible" would tell a reader what to answer.
    task_family: str | None
    source: str
    seed: str
    task: Task
    rights: Rights = Rights()
    #: Which room and which variant of it the generator made. In the manifest only.
    world: int | None = None
    variant: int | None = None

    def to_json(self) -> dict[str, Json]:
        t = self.task
        return {
            "schema": SAMPLE_SCHEMA, "id": self.id, "family": self.family,
            "lineage": {"generator": self.source.partition(":")[0], "seed": self.seed}, "rights": self.rights.to_json(),
            "vocabulary": VOCABULARY, "allowedOps": list(SUPPORTED_OPS),
            "sceneRevision": {"sceneId": t.scene.id, "revision": t.scene.revision, "sha256": t.scene.digest()},
            "scene": t.scene.to_json(), "brief": t.brief, "constraints": [c.to_json() for c in t.constraints],
            "objectives": [o.to_json() for o in t.objectives], "timing": t.timing.to_json(),
            "candidates": [c.to_json() for c in t.candidates],
        }  # fmt: skip


_SAMPLE_FIELDS = (
    "schema", "id", "family", "lineage", "rights", "vocabulary", "allowedOps", "sceneRevision", "scene",
    "brief", "constraints", "objectives", "timing", "candidates",
)  # fmt: skip


def read_timing(value: object) -> Timing:
    v = closed(value, ("durationTicks", "cues", "muted"), "timing")
    cues, muted = v["cues"], v["muted"]
    ok = isinstance(cues, Mapping) and all(isinstance(k, str) and type(t) is int for k, t in cues.items())
    need(ok and type(v["durationTicks"]) is int and 0 < v["durationTicks"] < 2**52, "SAMPLE_REFUSED", "ticks")
    need(
        isinstance(muted, list) and all(isinstance(i, str) for i in muted) and set(muted) <= set(cues),
        "SAMPLE_REFUSED",
        "a muted cue is not in the piece",
    )
    need(not timing_problems(cues, v["durationTicks"]), "SAMPLE_REFUSED", "a cue is outside the piece")
    return Timing(v["durationTicks"], dict(cues), frozenset(muted))


def read_objective(value: object, scene: Scene, timing: Timing) -> Objective:
    v = closed(value, ("kind", "refs", "value"), "an objective")
    kind, refs, number = v["kind"], v["refs"], v["value"]
    count = {"distance": 2, "height": 1, "cue": 1}.get(kind) if isinstance(kind, str) else None
    need(count and isinstance(refs, list) and len(refs) == count and all(isinstance(r, str) for r in refs), "SAMPLE_REFUSED", "an objective")
    known = timing.cues if kind == "cue" else scene.by_id()
    need(all(r in known for r in refs), "SAMPLE_REFUSED", "an objective names something that is not there")
    need(isinstance(number, int | float) and not isinstance(number, bool) and number >= 0, "SAMPLE_REFUSED", "value")
    return Objective(kind, tuple(refs), number)


def read_candidate(value: object) -> Candidate:
    v = closed(value, ("id", "ops", "cues"), "a candidate")
    need(isinstance(v["ops"], list) and isinstance(v["cues"], Mapping), "SAMPLE_REFUSED", "a candidate")
    need(all(type(t) is int for t in v["cues"].values()), "SAMPLE_REFUSED", "ticks are whole numbers")
    c = make([read_op(o) for o in v["ops"]], v["cues"])
    need(c.id == v["id"], "SAMPLE_REFUSED", "a candidate id is not the digest of its operations")
    return c


def read_sample(value: object) -> Sample:
    v = closed(value, _SAMPLE_FIELDS, "a sample")
    need(v["schema"] == SAMPLE_SCHEMA and v["vocabulary"] == VOCABULARY, "SAMPLE_REFUSED", "another version")
    need(v["allowedOps"] == list(SUPPORTED_OPS), "SAMPLE_REFUSED", "other operations")
    need(v["rights"] == Rights().to_json(), "SAMPLE_REFUSED", "rights that this data set cannot have")
    lineage = closed(v["lineage"], ("generator", "seed"), "lineage")
    ids = (v["id"], v["family"], lineage["generator"], lineage["seed"], v["brief"])
    need(all(isinstance(i, str) and 0 < len(i) <= MAX_BRIEF for i in ids), "SAMPLE_REFUSED", "text")
    scene = read_scene(v["scene"])
    need(
        v["sceneRevision"] == {"sceneId": scene.id, "revision": scene.revision, "sha256": scene.digest()},
        "STALE_REVISION", "the scene is not the revision that the sample names",
    )  # fmt: skip
    timing = read_timing(v["timing"])
    need(isinstance(v["candidates"], list) and len(v["candidates"]) <= MAX_CANDIDATES, "SAMPLE_REFUSED", "candidates")
    candidates = tuple(read_candidate(c) for c in v["candidates"])
    need(len({c.id for c in candidates}) == len(candidates), "SAMPLE_REFUSED", "a candidate appears twice")
    task = Task(
        scene, v["brief"], tuple(read_constraint(c) for c in v["constraints"]),
        tuple(read_objective(o, scene, timing) for o in v["objectives"]), timing, candidates,
    )  # fmt: skip
    return Sample(v["id"], v["family"], None, lineage["generator"], lineage["seed"], task)


@dataclass(frozen=True, slots=True)
class Verdict:
    """Whether one candidate may be shown, and every reason against it."""

    feasible: bool
    witnesses: tuple[Witness, ...]
    #: The scene after the edit, where it could be applied.
    after: Scene | None
    cues: Mapping[str, int]


def judge(task: Task, candidate: Candidate) -> Verdict:
    """The hard checks. No score takes part in them."""
    cues = {**task.timing.cues, **candidate.cues}
    out = timing_problems(cues, task.timing.duration) + cue_rule_failures(cues, task.constraints)
    for cue, tick in candidate.cues.items():
        if cue not in task.timing.cues:
            out.append({"code": "unknown-cue", "objects": [cue], "metres": None})
        elif cue in task.timing.muted and tick != task.timing.cues[cue]:
            out.append({"code": "cue-muted", "objects": [cue], "metres": None})
    try:
        after = apply_ops(task.scene, candidate.ops)
    except Refusal as refusal:
        code = refusal.code.lower().replace("_", "-")
        out.append({"code": code, "objects": sorted({o.target for o in candidate.ops}), "metres": None})
        return Verdict(False, tuple(out), None, cues)
    out += scene_violations(after) + constraint_failures(after, task.constraints)
    return Verdict(not out, tuple(out), after, cues)


def open_questions(task: Task, candidate: Candidate) -> list[str]:
    """Requirements that nobody has set and that this candidate touches. A person has to answer them first."""
    # The names of cues and of objects are apart.
    objects, cues = {o.target for o in candidate.ops}, {*candidate.cues}
    asked = [c for c in unknown_constraints(task.constraints) if (cues if c.kind == "cue-gap" else objects) & {*c.objects}]
    return [f"{c.objects[0]} and {c.objects[1]}" for c in asked]


def cue_error_seconds(task: Task, cues: Mapping[str, int]) -> float | None:
    """Mean distance of the wished cues from their time. None when no cue is wished for."""
    errors = [abs(cues[o.refs[0]] - o.value) / TICKS_PER_SECOND for o in task.objectives if o.kind == "cue"]
    return sum(errors) / len(errors) if errors else None


@dataclass(frozen=True, slots=True)
class CandidateLabel:
    feasible: bool
    witnesses: tuple[Witness, ...]
    #: 0 to 3. From a written formula, not from a person.
    grade: int
    cue_error_seconds: float | None

    def to_json(self) -> dict[str, Json]:
        return {
            "feasible": self.feasible, "witnesses": list(self.witnesses), "grade": self.grade,
            "cueErrorSeconds": self.cue_error_seconds,
        }  # fmt: skip


@dataclass(frozen=True, slots=True)
class Labels:
    sample: str
    #: Digest of the sample that these labels belong to.
    sample_sha256: str
    expected: Literal["rank", "abstain"]
    reason: str | None
    candidates: Mapping[str, CandidateLabel]

    def to_json(self) -> dict[str, Json]:
        return {
            "schema": LABEL_SCHEMA, "sample": self.sample, "sampleSha256": self.sample_sha256,
            "preference": "synthetic-formula/1", "expected": self.expected, "reason": self.reason,
            "candidates": {k: v.to_json() for k, v in self.candidates.items()},
        }  # fmt: skip


def sample_digest(sample: Sample) -> str:
    return digest_of(sample.to_json())
