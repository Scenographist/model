import json
from dataclasses import replace
from threading import Event
from typing import Any

import pytest

from scenographist_ml.canonical import canonical, digest_of
from scenographist_ml.protocol import Answer, Job, Tensor
from scenographist_ml.retrieval import rerank_worker
from scenographist_ml.retrieval.rerank import Reranked

from ..protocol.test_serve import Parent
from .test_worker import CASES, ROOT


@pytest.mark.parametrize(("interruption", "code"), [("cancel", "CANCELLED"), ("expire", "RIGHTS_EXPIRED")])
def test_last_batch_releases_neither_scores_nor_order(monkeypatch: pytest.MonkeyPatch, interruption: str, code: str) -> None:
    projection = json.loads(CASES["projection"])
    projection["use"] = "evaluate"
    del projection["digest"]
    projection["digest"] = digest_of(projection)
    raw = canonical(projection).encode()
    request = {
        "schema": "sceno.model.rerank-request/v1",
        "epoch": projection["epoch"],
        "question": "lighting plan",
        "projection": projection["digest"],
        "order": list(range(len(projection["items"]))),
    }
    spec = json.loads((ROOT / "retrieval-rerank.v1.json").read_bytes())
    reached, release = Event(), Event()
    original = rerank_worker.rerank
    clock = 1000

    def finish(*args: Any, **kwargs: Any) -> Reranked:
        result = original(*args, **kwargs)
        reached.set()
        assert release.wait(5)
        return result

    monkeypatch.setattr(rerank_worker, "rerank", finish)
    worker = rerank_worker.overlap_worker("a", "synthetic", now_ms=lambda: clock)
    capability = ("retrieval.rerank", 1)
    jobs: list[Job] = []

    def record(job: Job) -> Answer:
        jobs.append(job)
        return worker.handlers[capability](job)

    parent = Parent(replace(worker, handlers={capability: record}))
    try:
        sent = parent.ask(
            "retrieval.rerank",
            (Tensor("projection", "u8", (len(raw),), raw),),
            caller={"accountId": "a", "projectId": "synthetic"},
            profile={"id": "sceno-overlap", "revision": "1", "sha256": worker.profile_sha256},
            input={"schemaId": "rerank.request.v1", "schemaSha256": digest_of(spec["request"]), "text": canonical(request)},
            output={"schemaId": "rerank.reply.v1", "schemaSha256": digest_of(spec["reply"])},
            budget={"maxWallMs": 15000, "maxMemoryBytes": 512 * 1024**2, "maxOutputBytes": 8192},
        )
        assert reached.wait(5)
        if interruption == "cancel":
            parent.cancel(sent)
            assert jobs[0].cancelled.wait(5)
        else:
            clock = projection["expiresAt"]
        release.set()
        frame = parent.read()
        assert frame.control["error"]["code"] == code
        assert frame.control["output"] is None
        assert not frame.tensors
    finally:
        release.set()
        parent.close()
