"""A change of a show, given on as a whole or not at all."""

from collections.abc import Mapping, Sequence
from dataclasses import dataclass
from typing import Any

from ...canonical import Json, canonical
from ...errors import Refusal
from .score import read


def product_score(raw: Mapping[str, Any]) -> Mapping[str, Any]:
    """The product's score, if that is all there is. Leaving out what it can't hold would be another show."""
    line = read(raw)
    if line.beyond:
        raise Refusal("PRODUCT_CANNOT", "; ".join(f"{k} {v}" for k, v in sorted(line.beyond.items())))
    score: Mapping[str, Any] = raw["score"]
    return score


@dataclass(frozen=True, slots=True)
class Handover:
    #: `edit` when only the room changes. `manual` when a cue does, because the product has no operation for one.
    status: str
    #: What the product's own edit path may do. Empty in a manual one, also when most of it could be done.
    operations: tuple[Json, ...]
    #: Everything that a person has to do together, or not at all.
    together: tuple[Json, ...]
    cues: tuple[str, ...]
    #: What the product has no words for, by cue.
    unsupported: Mapping[str, str]
    #: The digest of the show that this starts from.
    base: str


def hand_over(before: Mapping[str, Any], after: Mapping[str, Any], operations: Sequence[Json]) -> Handover:
    old, new = read(before), read(after)
    cues = tuple(sorted(k for k in old.cues.keys() | new.cues.keys() if old.cues.get(k) != new.cues.get(k)))
    rest = _rest(before) != _rest(after)
    if not cues and not rest:
        return Handover("edit", tuple(operations), (), (), {}, old.digest)
    steps: list[Json] = [{"set": k, "to": _raw(after, k)} for k in cues]
    if rest:
        steps.append({"set": "score", "to": _rest(after)})
    return Handover("manual", (), (*operations, *steps), cues, {k: v for k, v in new.beyond.items() if k in cues}, old.digest)


def _rest(raw: Mapping[str, Any]) -> str:
    return canonical({k: v for k, v in raw["score"].items() if k != "cues"})


def _raw(raw: Mapping[str, Any], id: str) -> Json:
    found = [c for c in (*raw["score"]["cues"], *raw.get("follows", [])) if c["id"] == id]
    if not found:
        return None
    return {**found[0], **({"most": raw["most"][id]} if id in raw.get("most", {}) else {})}
