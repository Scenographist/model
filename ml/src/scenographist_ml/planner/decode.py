"""Turns text from a model into one permitted step, and keeps a local model from writing any other.

A local model picks bytes. A tree of the permitted answers says which bytes may
come next, and all others get minus infinity. So it can't write an id, a number
or a tool that is not on the list. The parser checks the result again and takes
nothing on trust, because an answer may come from elsewhere.
"""

from __future__ import annotations

import itertools
from collections.abc import Callable, Mapping, Sequence
from dataclasses import dataclass
from typing import TYPE_CHECKING, Any

from ..canonical import Json, canonical, parse_json
from ..errors import Refusal, need
from .tools import TOOLS, FrozenScene

if TYPE_CHECKING:
    from torch import Tensor

END = 256
VOCABULARY = 257
MAX_ANSWERS = 8192
MAX_ANSWER_BYTES = 4096
MODEL_REASONS = ("not-confident", "needs-a-person", "no-suitable-edit")


@dataclass(frozen=True, slots=True)
class ToolCall:
    tool: str
    input: Mapping[str, Any]


@dataclass(frozen=True, slots=True)
class Choose:
    candidate: str


@dataclass(frozen=True, slots=True)
class Abstain:
    reason: str


type Step = ToolCall | Choose | Abstain


def parse_step(text: str, candidates: Sequence[str]) -> Step:
    """One strict JSON object of a known shape that names a known candidate."""
    try:
        v = parse_json(text, MAX_ANSWER_BYTES)
    except Refusal as refusal:
        raise Refusal("INVALID_OUTPUT", "not one strict JSON value") from refusal
    fields = set(v) if isinstance(v, dict) else set()
    if fields == {"tool", "input"} and isinstance(v["tool"], str) and isinstance(v["input"], dict):
        return ToolCall(v["tool"], v["input"])
    if fields == {"choose"}:
        need(isinstance(v["choose"], str) and v["choose"] in candidates, "UNKNOWN_CANDIDATE", "the model named an edit that is not on the list")
        return Choose(v["choose"])
    if fields == {"abstain"}:
        need(v["abstain"] in MODEL_REASONS, "INVALID_OUTPUT", "an unknown reason")
        return Abstain(v["abstain"])
    raise Refusal("INVALID_OUTPUT", "another shape than the three permitted ones")


def permitted_answers(scene: FrozenScene, candidates: Sequence[str], *, tools: Sequence[str] = tuple(TOOLS)) -> list[str]:
    """Every answer a local model may give. Free text is not among them, so `scene.find` searches by kind only."""
    ids, kinds = scene.ids(), sorted({str(o["kind"]) for o in scene.objects})
    inputs: dict[str, list[dict[str, Json]]] = {
        "scene.summary": [{}],
        "scene.find": [{"kind": k} for k in kinds],
        "scene.object": [{"id": i} for i in ids],
        "scene.distance": [{"a": a, "b": b} for a, b in itertools.combinations(sorted(ids), 2)],
    }
    out = [canonical({"tool": t, "input": given}) for t in tools for given in inputs[t]]
    out += [canonical({"choose": c}) for c in candidates] + [canonical({"abstain": r}) for r in MODEL_REASONS]
    need(len(out) <= MAX_ANSWERS, "TOO_MANY_ANSWERS", "the scene is too large for a closed list of answers")
    return out


type Tree = dict[int, "Tree"]


def build_tree(answers: Sequence[str]) -> Tree:
    root: Tree = {}
    for a in answers:
        data = a.encode()
        need(0 < len(data) <= MAX_ANSWER_BYTES, "TOO_MANY_ANSWERS", "an answer is too long")
        at = root
        for b in (*data, END):
            at = at.setdefault(b, {})
    return root


def mask_logits(logits: Tensor, allowed: Sequence[int]) -> Tensor:
    """Minus infinity everywhere else. Refuses numbers that are not finite where a choice is made."""
    need(logits.shape == (VOCABULARY,) and len(allowed) > 0, "SHAPE_REFUSED", "one number for each byte and the end")
    import torch  # noqa: PLC0415 - a planner without a model starts in a fraction of the time

    at = torch.tensor(allowed, dtype=torch.int64, device=logits.device)
    need(bool(torch.isfinite(logits[at]).all()), "NOT_FINITE", "a logit is not finite")
    return torch.full_like(logits, -torch.inf).index_copy(0, at, logits[at])


@dataclass(frozen=True, slots=True)
class Decoded:
    text: str
    #: Bytes that the model chose. The others were the only ones possible.
    chosen: int
    tokens: int


def decode(
    logits: Callable[[Sequence[int]], Tensor], prompt: Sequence[int], tree: Tree, max_tokens: int, check: Callable[[], None] = lambda: None
) -> Decoded:
    """Always takes the best permitted byte, the lowest one on a tie. Repeats exactly for equal logits."""
    import torch  # noqa: PLC0415

    out: list[int] = []
    at, chosen = tree, 0
    while True:
        check()
        need(len(out) < max_tokens, "BUDGET_EXCEEDED", "the answer is too long")
        allowed = sorted(at)
        if len(allowed) == 1:
            token = allowed[0]
        else:
            with torch.inference_mode():
                scores = mask_logits(logits([*prompt, *out]), allowed)
            token = allowed[int(torch.argmax(scores[allowed]))]
            chosen += 1
        if token == END:
            return Decoded(bytes(out).decode(), chosen, len(out) + 1)
        out.append(token)
        at = at[token]
