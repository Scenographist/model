"""Opt-in arithmetic reranking over the existing local worker channel."""

from collections.abc import Callable
from typing import Final

from ..canonical import canonical, digest_of, parse_json
from ..errors import Refusal, need
from ..ingest import read_projection
from ..protocol import Answer, Failure, Job, Worker
from .capability import clock_ms
from .rerank import MAX_PAIRS, OverlapScorer, rerank

REQUEST_SHA: Final = "acde6022bd78b16496c5860acca731b7d019925baafded030e4ebb3a6e6de155"
REPLY_SHA: Final = "f27f0040645052fbf861741f067333860de4858ca9223182fae094a95f2b03e8"
MAX_PAYLOAD: Final = 2 * 1024**2


def overlap_worker(account: str, project: str, *, now_ms: Callable[[], int] = clock_ms) -> Worker:
    """The process accepts only a fixture projection for this caller and evaluates it once."""
    need(account and project, "RERANK_SCOPE", "a worker needs an account and project")
    scorer = OverlapScorer()
    identity = scorer.identity.digest

    def handle(job: Job) -> Answer:
        job.check()
        ask = job.request
        try:
            need(ask["caller"] == {"accountId": account, "projectId": project} and ask["scene"] is None, "RERANK_SCOPE", "wrong scope")
            profile = ask["profile"]
            need(profile["id"] == "sceno-overlap" and profile["revision"] == "1", "PROFILE_NOT_SERVED", "wrong scorer")
            for field, name, sha in (("input", "rerank.request.v1", REQUEST_SHA), ("output", "rerank.reply.v1", REPLY_SHA)):
                need(ask[field]["schemaId"] == name and ask[field]["schemaSha256"] == sha, "RERANK_SCHEMA", "wrong schema")
            need(job.tensors.keys() == {"projection"}, "RERANK_BUFFER", "projection required")
            buffer = job.tensors["projection"]
            need(buffer.dtype == "u8" and buffer.shape == (memoryview(buffer.data).nbytes,), "RERANK_BUFFER", "wrong projection type")
            body = parse_json(ask["input"]["text"])
            need(isinstance(body, dict) and body.keys() == {"schema", "epoch", "question", "projection", "order"}, "RERANK_REQUEST", "wrong fields")
            epoch, question, order = body["epoch"], body["question"], body["order"]
            need(body["schema"] == "sceno.model.rerank-request/v1" and type(epoch) is int and epoch >= 0, "RERANK_REQUEST", "wrong request")
            need(isinstance(question, str) and 0 < len(question) <= 4000 and question.strip(), "RERANK_REQUEST", "wrong question")
            need(isinstance(order, list) and 1 <= len(order) <= MAX_PAIRS and all(type(i) is int for i in order), "RERANK_REQUEST", "wrong rows")
            projection = read_projection(bytes(buffer.data), project=project, use="evaluate", now_ms=now_ms())
            need(projection.fixture and projection.epoch == epoch and projection.digest == body["projection"], "RERANK_SCOPE", "wrong projection")
            need(sorted(order) == list(range(len(projection.items))), "RERANK_SCOPE", "rows do not match projection")

            def live() -> None:
                job.check()
                need(projection.issued_at <= now_ms() < projection.expires_at, "RIGHTS_EXPIRED", "the projection expired")

            live()
            made = rerank(
                scorer, question, [projection.items[i].text for i in order], project=project, epoch=epoch, now_ms=now_ms, top=len(order), check=live
            )
            result = canonical(
                {
                    "schema": "sceno.model.rerank-reply/v1",
                    "binding": digest_of([account, project, body]),
                    "scorer": identity,
                    "order": list(made.order),
                    "scores": list(made.scores),
                }
            )
            live()
            return Answer(result)
        except Refusal as error:
            raise Failure(error.code, "reranking refused") from None

    return Worker("sceno-overlap", "1", identity, "computed", {("retrieval.rerank", 1): handle}, identity, max_payload_bytes=MAX_PAYLOAD)
