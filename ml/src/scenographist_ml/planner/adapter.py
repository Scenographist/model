"""From a task to a proposal through a planner model, with the deterministic planner as judge and as fallback.

The model may ask four read-only tools and pick one edit that has already passed
every hard check. It cannot write an edit, so it cannot invent a dimension or an
id. A step that is not permitted ends the request; it is not repaired.
"""

from __future__ import annotations

import time
from collections.abc import Callable, Mapping, Sequence
from dataclasses import dataclass, replace
from pathlib import Path
from typing import TYPE_CHECKING, Literal, Protocol

from ..canonical import Json, canonical, digest_of, sha256_hex
from ..data.schema import Task
from ..errors import Refusal, need
from .baseline import Response, Revision, gate, plan
from .decode import Abstain, Choose, Tree, build_tree, decode, parse_step, permitted_answers
from .prompt import NOTHING, PROMPT_VERSION, Shown, build_prompt, prompt_digest
from .score import WISHES, explain_wishes, wishes
from .tools import TOOLS, Budget, FrozenScene, ToolSession, read_frozen

if TYPE_CHECKING:
    from ..models.byte_transformer import ByteTransformer

PLAN_SCHEMA = "scenographist-model.plan/v1"


@dataclass(frozen=True, slots=True)
class Turn:
    text: str
    tokens: int


@dataclass(frozen=True, slots=True)
class Ask:
    prompt: str
    scene: FrozenScene
    #: The edits it may choose from, and the tools it may still use.
    candidates: Sequence[str]
    tools: Sequence[str]
    #: Tokens left.
    left: int
    #: Refuses when the time is over or the caller stopped.
    check: Callable[[], None]


class PlannerModel(Protocol):
    """Whatever writes the next step. `kind` goes into the evidence: a fixture never passes for a model."""

    name: str
    sha256: str
    kind: Literal["fixture", "model"]

    def step(self, ask: Ask) -> Turn: ...


@dataclass(frozen=True, slots=True)
class Plan:
    """`response` is always the deterministic planner's. `choice` is the model's pick among its ranked edits."""

    response: Response
    status: Literal["proposed", "abstained", "refused", "cancelled", "unavailable"]
    choice: str | None
    reason: str | None
    model: Mapping[str, Json] | None
    evidence: Sequence[Mapping[str, Json]]
    usage: Mapping[str, Json]
    prompts: Sequence[str]

    def to_json(self) -> dict[str, Json]:
        return {
            "schema": PLAN_SCHEMA, "proposalOnly": True, "status": self.status, "choice": self.choice, "reason": self.reason,
            "baseline": self.response.to_json(), "model": self.model, "promptVersion": PROMPT_VERSION,
            "evidence": {"tools": list(self.evidence), "promptSha256": list(self.prompts)}, "usage": self.usage,
        }  # fmt: skip

    def digest(self) -> str:
        return digest_of(self.to_json())


type Rank = Callable[[Task, Revision], Response]


def by_wishes(task: Task, current: Revision) -> Response:
    return plan(task, current, wishes, WISHES, explain=explain_wishes)


def propose(
    task: Task, current: Callable[[], Revision], model: PlannerModel | None, *, budget: Budget = Budget(),  # noqa: B008 - frozen
    tools: Sequence[str] = tuple(TOOLS), declined: frozenset[str] = frozenset(), shown: Shown = NOTHING,
    cancelled: Callable[[], bool] = lambda: False, clock: Callable[[], float] = time.monotonic,
    rank: Rank = by_wishes, context: Json = None,
) -> Plan:  # fmt: skip
    """`declined` are edits that a person said no to. They are not offered a second time.

    `current` is asked at the start and at the end, because a scene may change while a model thinks.
    """
    need(set(tools) <= set(TOOLS), "TOOL_REFUSED", "an unknown tool")
    offered = replace(task, candidates=tuple(c for c in task.candidates if c.id not in declined))
    response = rank(offered, current())
    allowed = [r.candidate.id for r in response.ranked]
    prompts: list[str] = []
    tokens = 0

    def end(status: Literal["proposed", "abstained", "refused", "cancelled", "unavailable"], reason: str | None, choice: str | None = None) -> Plan:
        about: dict[str, Json] | None = {"id": model.name, "sha256": model.sha256, "kind": model.kind} if model else None
        usage: dict[str, Json] = {"turns": len(prompts), "outputTokens": tokens, "toolCalls": len(session.evidence)}
        return Plan(response, status, choice, reason, about, tuple(session.evidence), usage, tuple(prompts))

    scene = read_frozen(canonical(task.scene.to_json()))
    session = ToolSession(scene, budget, tools, cancelled, clock)
    if response.reason:
        return end("abstained", response.reason)
    if model is None:
        return end("unavailable", "model-unavailable")
    passed = [r.candidate for r in response.ranked]
    transcript: list[dict[str, Json]] = []
    try:
        for _ in range(budget.max_turns):
            session.check()
            prompt = build_prompt(offered, passed, transcript, shown=shown, context=context)
            prompts.append(prompt_digest(prompt))
            # Once the tool budget is spent, only a decision is left to write.
            left = tools if len(session.evidence) < budget.max_tool_calls else ()
            turn = model.step(Ask(prompt, scene, allowed, left, budget.max_output_tokens - tokens, session.check))
            tokens += turn.tokens
            need(tokens <= budget.max_output_tokens, "BUDGET_EXCEEDED", "too many tokens")
            step = parse_step(turn.text, allowed)
            if isinstance(step, Abstain):
                return end("abstained", step.reason)
            if isinstance(step, Choose):
                return _finish(offered, current, response, step.candidate, end)
            transcript.append({"tool": step.tool, "input": step.input, "result": session.call(step.tool, step.input)})
        raise Refusal("BUDGET_EXCEEDED", "too many turns without a decision")
    except Refusal as refusal:
        if refusal.code == "STALE_REVISION":
            raise
        return end("cancelled" if refusal.code == "CANCELLED" else "refused", refusal.code)


def _finish(task: Task, current: Callable[[], Revision], response: Response, choice: str, end: Callable[..., Plan]) -> Plan:
    """Checks again what was checked before the model ran. The product checks once more before it applies anything."""
    need(current() == response.revision, "STALE_REVISION", "the scene changed while the model was thinking")
    need(choice in {c.id for c in gate(task).passed}, "UNKNOWN_CANDIDATE", "the choice does not pass the hard checks")
    return end("proposed", None, choice)


class ByteModel:
    """A local network over bytes, held to the permitted answers. Built from random numbers here, so it is a fixture."""

    kind: Literal["fixture", "model"] = "fixture"

    def __init__(self, network: ByteTransformer, sha256: str) -> None:
        self.network, self.sha256, self.name = network, sha256, "random-bytes"
        self._trees: dict[str, Tree] = {}

    def step(self, ask: Ask) -> Turn:
        answers = permitted_answers(ask.scene, ask.candidates, tools=ask.tools)
        key = sha256_hex(canonical(answers))
        tree = self._trees.setdefault(key, build_tree(answers))
        found = decode(lambda t: self.network.next_logits(list(t)), ask.prompt.encode(), tree, ask.left, ask.check)
        return Turn(found.text, found.tokens)


def open_local(path: Path, sha256: str) -> PlannerModel:
    """Where an admitted open-weight model would be opened. It looks at nothing on the disk."""
    raise Refusal("MODEL_BLOCKED", f"no planner model is admitted, so {path.name} ({sha256[:12]}) is not opened")
