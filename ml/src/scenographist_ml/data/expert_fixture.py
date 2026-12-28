"""Made-up expert edits on made-up rooms, one for each way in which a source can end. No person made or judged any of them."""

import hashlib
from collections.abc import Mapping
from dataclasses import dataclass, field, replace
from pathlib import Path
from typing import Any

from ..canonical import Json, canonical, sha256_hex
from .candidates import Candidate, make
from .expert_pairs import EDIT, INTAKE, Intake, read_intake
from .generate import sample_of
from .labels import label
from .scene import Op, Scene, apply_ops
from .schema import Sample, judge

SEED = "expert-fixture-1"
#: Name, kind of generated room, and which room. Domains are those rooms' own.
CASES: Mapping[str, tuple[str, int]] = {
    "chosen": ("stage", 0), "tie": ("exhibition", 1), "unknown": ("film", 2), "all-rejected": ("circulation", 3), "outside": ("immersive", 4),
    "all-rejected-but-own": ("game", 5), "compound": ("virtual-production", 6), "cue": ("cues", 7), "evaluation-only": ("exhibition", 8),
    "sealed": ("stage", 9), "beside-sealed": ("circulation", 10), "stale": ("film", 11), "more-changed": ("lighting", 12),
    "another-result": ("immersive", 13), "not-permitted": ("exhibition", 14), "breaks-a-rule": ("circulation", 15),
}  # fmt: skip


@dataclass
class MadeUpRights:
    """An authority for made-up sources. A test takes a right away with `withdraw`."""

    clear: dict[str, str] = field(default_factory=dict)
    now: int = 1
    asked: list[str] = field(default_factory=list)

    def epoch(self) -> int:
        return self.now

    def reference(self, source: str, sha256: str, purpose: str) -> str | None:
        self.asked.append(source)
        return f"made-up-{source}" if purpose == "training" and self.clear.get(source) == sha256 else None

    def withdraw(self, source: str) -> None:
        self.clear.pop(source)
        self.now += 1


def _own_edit(s: Sample, *, parts: int) -> Candidate:
    """An allowed edit that is none of the shown ones: a small step of a thing that may move, and with 2 parts a note."""
    for o in s.task.scene.objects:
        for dx, dz in ((a * n / 9, b * n / 9) for n in range(1, 40) for a, b in ((1, 0), (-1, 0), (0, 1), (0, -1))):
            x, y, z = o.position
            ops = [Op("move", o.id, (round(x + dx, 4), y, round(z + dz, 4))), Op("set notes", o.id, "looked at on site")][:parts]
            c = make(ops)
            if not o.locked and judge(s.task, c).feasible:
                return c
    raise LookupError(s.id)


def _record(name: str, s: Sample) -> dict[str, Any]:
    task, own = s.task, label(s)
    allowed = [c for c in task.candidates if own.candidates[c.id].feasible and (c.ops or c.cues)]
    allowed.sort(key=lambda c: (-own.candidates[c.id].grade, c.id))
    outcome, accepted, rejected = "accepted", allowed[:1], [c.id for c in allowed[1:3]]
    match name:
        case "tie":
            outcome, accepted, rejected = "tie", allowed[:2], [c.id for c in allowed[2:3]]
        case "unknown":
            outcome, accepted, rejected = "unknown", [], []
        case "all-rejected":
            outcome, accepted, rejected = "rejected-all", [], [c.id for c in task.candidates]
        case "outside" | "all-rejected-but-own":
            accepted, rejected = [_own_edit(s, parts=1)], [c.id for c in (task.candidates if name != "outside" else allowed[:1])]
        case "compound":
            accepted = [_own_edit(s, parts=2)]
        case "breaks-a-rule":
            accepted = [next(c for c in task.candidates if c.ops and not own.candidates[c.id].feasible and judge(task, c).after)]
            rejected = []
    first = accepted[0] if accepted else make(())
    after = replace(apply_ops(task.scene, first.ops), revision=task.scene.revision + 1)
    if name == "more-changed":
        moved = {o.target for o in first.ops}
        after = _nudged(after, next(o.id for o in after.objects if o.id not in moved))
    elif name == "another-result":
        after = _nudged(after, first.ops[0].target)
    return {
        "schema": EDIT, "source": name, "baseRevision": task.scene.revision, "beforeSha256": task.scene.digest(), "before": task.scene.to_json(),
        "after": after.to_json(), "afterCues": {**task.timing.cues, **first.cues}, "brief": task.brief,
        "constraints": [c.to_json() for c in task.constraints], "objectives": [o.to_json() for o in task.objectives], "timing": task.timing.to_json(),
        "shown": [c.to_json() for c in task.candidates], "shownRevision": task.scene.revision - (name == "stale"), "outcome": outcome,
        "accepted": [{"ops": [o.to_json() for o in c.ops], "cues": dict(c.cues)} for c in accepted], "rejected": rejected,
        "_after": after,
    }  # fmt: skip


def _nudged(scene: Scene, i: str) -> Scene:
    x, y, z = scene.by_id()[i].position
    return replace(scene, objects=tuple(replace(o, position=(x + 0.5, y, z)) if o.id == i else o for o in scene.objects))


def write(folder: Path, names: tuple[str, ...] = tuple(CASES)) -> tuple[Intake, MadeUpRights]:
    """The intake and one file for each source, in a folder that must not exist yet."""
    folder.mkdir(parents=True)
    sources: list[Json] = []
    for name in names:
        kind, world = CASES[name]
        s = sample_of(kind, world, 0, SEED)
        record = _record(name, s)
        after: Scene = record.pop("_after")
        raw = canonical(record).encode()
        (folder / f"{name}.json").write_bytes(raw)
        shared = ["asset-lantern"] if name in ("sealed", "beside-sealed") else []
        sources.append({
            "id": name, "sha256": sha256_hex(raw), "bytes": len(raw), "purposes": ["evaluation"] if name == "evaluation-only" else ["training"],
            "consentSha256": hashlib.sha256(f"made-up consent for {name}".encode()).hexdigest(), "holder": "made-up-studio",
            "domain": s.task.scene.discipline, "family": f"family-{world}", "world": f"world-{world}", "assets": shared,
            "beforeSha256": s.task.scene.digest(), "afterSha256": after.digest(), "sealed": name == "sealed",
        })  # fmt: skip
    raw = canonical({"schema": INTAKE, "seed": SEED, "synthetic": True, "sources": sources}).encode()
    (folder / "intake.json").write_bytes(raw)
    intake = read_intake(raw, sha256_hex(raw))
    return intake, MadeUpRights({s.id: s.sha256 for s in intake.sources if s.id != "not-permitted"})
