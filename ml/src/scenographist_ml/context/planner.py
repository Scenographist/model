"""Puts a scene context (#242) in front of the planner's model (#246).

The planner stays as it is: closed answers, its own gate, its own fallback. This
wraps its model. The context joins the prompt under `data`, and the digest of the
context becomes part of the model's digest, so a plan says what was read. The
context gives no edit, no tool and no rule.
"""

from collections.abc import Callable
from dataclasses import dataclass, replace
from typing import Final, Literal

from ..canonical import Json, canonical, digest_of, parse_json
from ..data.schema import Task
from ..errors import need
from ..planner.adapter import Ask, Plan, PlannerModel, Turn, propose
from ..planner.baseline import Revision
from ..planner.prompt import MAX_PROMPT_BYTES
from ..text import plain
from .bundle import SceneContext, as_data

NAME: Final = "context"


@dataclass(frozen=True, slots=True)
class Grounded:
    """The planner's model, with one context. `live` says whether the rights and the scene still are those of the context."""

    model: PlannerModel
    context: SceneContext
    live: Callable[[], bool]
    now_ms: Callable[[], int]

    @property
    def name(self) -> str:
        return f"{self.model.name}+{NAME}"

    @property
    def sha256(self) -> str:
        return digest_of({"model": self.model.sha256, "context": self.context.digest})

    @property
    def kind(self) -> Literal["fixture", "model"]:
        return self.model.kind

    def check(self) -> None:
        need(self.now_ms() < self.context.expires_at, "CONTEXT_EXPIRED", "the context ran out while a model was thinking")
        need(self.live() is True, "CONTEXT_WITHDRAWN", "a right or the scene changed under the context")

    def step(self, ask: Ask) -> Turn:
        self.check()
        prompt = parse_json(ask.prompt)
        need(
            isinstance(prompt, dict) and isinstance(prompt.get("data"), dict) and prompt["data"].get(NAME) is None,
            "PROMPT_SHAPE",
            "not the planner's prompt",
        )
        data: dict[str, Json] = {**prompt["data"], NAME: parse_json(as_data(self.context))}
        text = plain(canonical({**prompt, "data": data}))
        # Nothing is cut: a fact that is missing without a word would read as "there is nothing".
        need(len(text.encode()) <= MAX_PROMPT_BYTES, "PROMPT_TOO_LARGE", "the context does not fit; ask for a smaller one")
        turn = self.model.step(replace(ask, prompt=text))
        # A withdrawal while the model was writing voids what it wrote.
        self.check()
        return turn


def propose_grounded(
    task: Task, current: Callable[[], Revision], model: PlannerModel, context: SceneContext,
    *, live: Callable[[], bool], now_ms: Callable[[], int], propose_with: Callable[..., Plan] = propose,
) -> Plan:  # fmt: skip
    """A plan with a context, or a refusal. `context` came through `read_context`, which compared project, revision, digest and epoch.

    A context that leaves the question open refuses here: a model would fill the gap.
    """
    need(context.purpose == "plan", "CONTEXT_SCOPE", "the context was not made for a plan")
    need(
        (context.scene.scene, context.scene.revision) == (task.scene.id, task.scene.revision),
        "CONTEXT_STALE",
        "the task is about another state of a scene",
    )
    if not context.answerable:
        need(False, "CONTEXT_INSUFFICIENT", ", ".join(sorted({m.code for m in context.missing}))[:300])
    grounded = Grounded(model, context, live, now_ms)
    grounded.check()
    plan = propose_with(task, current, grounded)
    # Once more before it leaves. What was read may have been withdrawn during the last checks.
    need(now_ms() < context.expires_at, "CONTEXT_EXPIRED", "the context ran out")
    need(live() is True, "CONTEXT_WITHDRAWN", "a right or the scene changed under the context")
    return plan
