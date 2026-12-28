"""A worker for tests/integration/withdrawal: one JSON line in, one out. The encoder counts words and the planner is a script.

It asks its parent `live` in the middle of a plan, as a real worker would ask the control plane.
"""

import base64
import json
import sys
from dataclasses import replace
from typing import Any, Literal

from scenographist_ml.canonical import canonical, digest_of
from scenographist_ml.context import read_context
from scenographist_ml.context.planner import propose_grounded
from scenographist_ml.data.generate import sample_of
from scenographist_ml.errors import Refusal, need
from scenographist_ml.ingest import ProjectionStore, read_projection
from scenographist_ml.planner.adapter import Ask, Turn, propose
from scenographist_ml.planner.baseline import revision_of
from scenographist_ml.retrieval import EmbeddingEngine, HashEncoder, embed_texts
from scenographist_ml.retrieval.rerank import OverlapScorer, rerank

STORE = ProjectionStore()
ENGINE_ENCODER = HashEncoder(64)
ENGINE = EmbeddingEngine(ENGINE_ENCODER, STORE)


def say(value: dict[str, Any]) -> None:
    print(json.dumps(value), flush=True)


def hear() -> dict[str, Any]:
    line = sys.stdin.readline()
    if not line:
        raise SystemExit(0)
    value: dict[str, Any] = json.loads(line)
    return value


class Script:
    name, sha256 = "script", "0" * 64
    kind: Literal["fixture", "model"] = "fixture"

    def __init__(self, line: str) -> None:
        self.line = line

    def step(self, ask: Ask) -> Turn:
        say({"now": "thinking", "sees": len(json.loads(ask.prompt)["data"]["context"]["items"])})
        hear()
        return Turn(self.line, 10)


def live() -> bool:
    say({"ask": "live"})
    return hear()["live"] is True


def answer(m: dict[str, Any]) -> dict[str, Any]:
    now = m.get("now", 0)
    if m["op"] == "receive":
        got = STORE.receive(read_projection(m["bytes"].encode(), project=m["project"], use="embed", now_ms=now))
        return {"added": got.added}
    if m["op"] == "embed":
        made = ENGINE.records(m["project"], epoch=m["epoch"], now_ms=now)
        out: dict[str, Any] = {"ids": list(made.ids), "computed": made.computed, "reused": made.reused}
        if m.get("vectors"):
            out |= {
                "encoder": made.identity.digest,
                "dimension": made.identity.dimension,
                "vectors": base64.b64encode(made.matrix.tobytes()).decode(),
            }
        return out
    if m["op"] == "question":
        asked = embed_texts(ENGINE_ENCODER, [m["text"]], questions=True)
        return {"encoder": asked.identity.digest, "vectors": base64.b64encode(asked.matrix.tobytes()).decode()}
    if m["op"] == "drop":
        return {"gone": STORE.drop(m["project"], m["digest"]), "held": STORE.held()}
    if m["op"] == "rerank":

        def check() -> None:
            say({"now": "ranking"})
            hear()
            need(live(), "ACCESS_WITHDRAWN", "a text was withdrawn")

        ranked = rerank(OverlapScorer(), m["question"], m["texts"], project=m["project"], epoch=m["epoch"], now_ms=lambda: now, check=check)
        need(live(), "ACCESS_WITHDRAWN", "a text was withdrawn")
        return {"order": list(ranked.order)}
    c = read_context(
        m["bytes"].encode(),
        project=m["project"],
        scene=m["scene"],
        revision=m["revision"],
        scene_sha256=m["sceneSha256"],
        purpose="plan",
        epoch=m["epoch"],
        now_ms=now,
    )
    task = sample_of("exhibition", 2, 0, "propose").task
    task = replace(task, scene=replace(task.scene, id=c.scene.scene, revision=c.scene.revision))
    best = propose(task, lambda: revision_of(task), None).response.ranked[0].candidate.id
    plan = propose_grounded(task, lambda: revision_of(task), Script(canonical({"choose": best})), c, live=live, now_ms=lambda: now)
    return {"status": plan.status, "reason": plan.reason, "choice": plan.choice, "digest": digest_of([c.digest, plan.choice])}


while True:
    message = hear()
    try:
        say({"done": answer(message)})
    except Refusal as refusal:
        say({"done": {"refused": str(refusal).split(":")[0]}})
