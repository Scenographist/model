"""Offline baseline for retrieval.embed on the existing native channel.

The host binds a process to one account and project. Only a hash encoder is
available here. No request chooses a model, a file, an identity or a clock.
"""

from collections.abc import Callable
from typing import Final

from ..errors import Refusal, need
from ..ingest import LIMITS, ProjectionStore
from ..protocol import Answer, Failure, Job, Tensor, Worker
from .capability import EmbedCapability, clock_ms
from .embed import HashEncoder

# Digests of the canonical schema objects in retrieval-embed.v1.json.
REQUEST_SHA: Final = "4babaab721794c76e5e24d0913524f182536cfd7faa35cc177f947f2dc271bc3"
REPLY_SHA: Final = "8648774d07b3384395c8e709368c52a3f151999b2d44092b4dd1cd36dbe1cde2"


def hash_worker(account: str, project: str, store: ProjectionStore, *, now_ms: Callable[[], int] = clock_ms) -> Worker:
    """The host owns the store so it can also invalidate records between requests."""
    need(account and project, "EMBED_SCOPE", "a worker needs an account and project")
    encoder = HashEncoder(64)
    capability = EmbedCapability(encoder, store=store, now_ms=now_ms)

    def handle(job: Job) -> Answer:
        job.check()
        request = job.request
        if request["caller"] != {"accountId": account, "projectId": project}:
            raise Failure("EMBED_SCOPE", "wrong caller")
        if request["profile"]["id"] != encoder.identity.name or request["profile"]["revision"] != encoder.identity.revision:
            raise Failure("PROFILE_NOT_SERVED", "wrong encoder")
        for field, name, digest in (("input", "embed.request.v1", REQUEST_SHA), ("output", "embed.reply.v1", REPLY_SHA)):
            if request[field]["schemaId"] != name or request[field]["schemaSha256"] != digest:
                raise Failure("EMBED_SCHEMA", "wrong embedding schema")
        buffers: dict[str, bytes] = {}
        for name, tensor in job.tensors.items():
            if name != "projection" or tensor.dtype != "u8" or tensor.shape != (memoryview(tensor.data).nbytes,):
                raise Failure("EMBED_BUFFER", "expected a flat projection byte array")
            buffers[name] = bytes(tensor.data)
        try:
            text, outputs = capability.handle(project, request["input"]["text"], buffers, job.check)
        except Refusal as error:
            raise Failure(error.code, "embedding request refused") from None
        tensors = []
        for name, matrix in outputs.items():
            job.check()
            # A zero-row matrix is valid. A view with a zero dimension cannot be cast to bytes.
            dtype = "f16" if matrix.itemsize == 2 else "f32"
            data = memoryview(matrix).cast("B") if matrix.size else b""
            tensors.append(Tensor(name, dtype, matrix.shape, data))
        return Answer(text, tensors)

    return Worker(
        "sceno-hash",
        "1",
        encoder.identity.digest,
        "computed",
        {("retrieval.embed", 1): handle},
        encoder.identity.digest,
        max_payload_bytes=LIMITS["bytes"],
    )
