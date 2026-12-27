"""Candidate edits: their identity, and what makes two of them the same."""

from collections.abc import Mapping, Sequence
from dataclasses import dataclass

from ..canonical import Json, canonical, sha256_hex
from ..errors import need
from .scene import MAX_OPS, Op


@dataclass(frozen=True, slots=True)
class Candidate:
    id: str
    ops: tuple[Op, ...]
    #: Proposed cue times in ticks. A cue that is not here keeps its time.
    cues: Mapping[str, int]

    def to_json(self) -> dict[str, Json]:
        return {"id": self.id, "ops": [o.to_json() for o in self.ops], "cues": dict(self.cues)}


def normalize(ops: Sequence[Op]) -> tuple[Op, ...]:
    """Drops an operation that repeats the last one on the same object. It changes nothing."""
    last: dict[str, Op] = {}
    out: list[Op] = []
    for op in ops:
        if last.get(op.target) != op:
            out.append(op)
        last[op.target] = op
    return tuple(out)


def candidate_id(ops: Sequence[Op], cues: Mapping[str, int] | None = None) -> str:
    """The product's id for a list of operations. Cue times are not operations there, so they get their own prefix."""
    plain: list[Json] = [o.to_json() for o in ops]
    if not cues:
        return f"cand-{sha256_hex(canonical(plain))[:16]}"
    return f"cue-{sha256_hex(canonical({'cues': dict(cues), 'ops': plain}))[:16]}"


def make(ops: Sequence[Op], cues: Mapping[str, int] | None = None) -> Candidate:
    need(len(ops) <= MAX_OPS, "TOO_MANY_OPS", f"a candidate has at most {MAX_OPS} operations")
    normal, times = normalize(ops), dict(sorted((cues or {}).items()))
    return Candidate(candidate_id(normal, times), normal, times)


def conflicts(ops: Sequence[Op]) -> list[str]:
    """Objects that are given two different values for one property."""
    seen: dict[tuple[str, str, str | None], Op] = {}
    out: list[str] = []
    for op in ops:
        key = (op.type, op.target, op.part)
        if key in seen and seen[key] != op and op.target not in out:
            out.append(op.target)
        seen[key] = op
    return out
