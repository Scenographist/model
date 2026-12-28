"""`retrieval.embed`: what a worker process answers. The frames around it belong to #222.

The caller's project comes from the authenticated frame and never from the text.
"""

import re
import time
from collections.abc import Callable, Mapping
from dataclasses import asdict
from typing import Any, Final

import numpy as np

from ..canonical import canonical, parse_json
from ..errors import need
from ..ingest import Projection, ProjectionStore, read_projection
from .batch import BatchLimits, EmbeddingEngine, Halves, embed_texts
from .embed import Dtype, Encoder, Floats

REQUEST: Final = "sceno.model.embed-request/v1"
REPLY: Final = "sceno.model.embed-reply/v1"
MAX_QUESTION: Final = 4_000
_PROJECT: Final = re.compile(r"[A-Za-z0-9][A-Za-z0-9._:-]{0,127}")


def clock_ms() -> int:
    return time.time_ns() // 1_000_000


class EmbedCapability:
    """One process, one encoder. Vectors of a project stay until its rights change or end, and texts only during the work."""

    def __init__(
        self, encoder: Encoder, *, store: ProjectionStore | None = None, limits: BatchLimits | None = None, now_ms: Callable[[], int] = clock_ms
    ) -> None:
        self._encoder, self._store, self._limits, self._now = encoder, store or ProjectionStore(), limits or BatchLimits(), now_ms

    def handle(
        self, project: str, text: str, buffers: Mapping[str, bytes], check: Callable[[], None] = lambda: None
    ) -> tuple[str, dict[str, Floats | Halves]]:
        need(_PROJECT.fullmatch(project), "EMBED_REQUEST_REFUSED", "the caller names no project")
        value = parse_json(text)
        need(
            isinstance(value, dict) and value.keys() == {"schema", "epoch", "dtype", "question"},
            "EMBED_REQUEST_REFUSED",
            "the fields are not those of the contract",
        )
        epoch, wanted, question = value["epoch"], value["dtype"], value["question"]
        need(
            value["schema"] == REQUEST and type(epoch) is int and epoch >= 0 and wanted in ("float32", "float16"),
            "EMBED_REQUEST_REFUSED",
            "a field has a wrong value",
        )
        need(
            question is None or (isinstance(question, str) and question.strip() and len(question) <= MAX_QUESTION),
            "EMBED_REQUEST_REFUSED",
            "the question is empty or too long",
        )
        need(buffers.keys() <= {"projection"}, "EMBED_REQUEST_REFUSED", "an unknown buffer")
        need(question is not None or "projection" in buffers, "EMBED_REQUEST_REFUSED", "there is nothing to embed")
        dtype: Dtype = "float32" if wanted == "float32" else "float16"
        self._store.sweep(self._now())
        # A newer epoch counts at once, also when nothing else comes with it.
        self._store.revoke(project, epoch)

        projection: Projection | None = None

        def go_on() -> None:
            check()
            now = self._now()
            self._encoder.allow(project, epoch, now)
            if projection is None:
                self._store.check_epoch(project, epoch)
            else:
                self._store.check_current(projection, now_ms=now)

        go_on()
        reply: dict[str, Any] = {
            "schema": REPLY,
            "project": project,
            "epoch": epoch,
            "dtype": dtype,
            "identity": asdict(self._encoder.identity),
            "records": None,
            "question": None,
        }
        out = dict[str, Floats | Halves]()
        try:
            if "projection" in buffers:
                now = self._now()
                projection = read_projection(buffers["projection"], project=project, use="embed", now_ms=now)
                need(projection.epoch == epoch, "EMBED_REQUEST_REFUSED", "the projection is of another epoch")
                self._store.receive(projection)
                made = EmbeddingEngine(self._encoder, self._store, limits=self._limits, dtype=dtype).records(
                    project, epoch=epoch, now_ms=now, check=go_on
                )
                reply["records"] = {
                    "projection": projection.digest,
                    "subjects": list(made.subjects),
                    "skipped": dict(made.skipped),
                    "computed": made.computed,
                    "reused": made.reused,
                }
                out["vectors"] = made.matrix
            if question is not None:
                # It is what the person typed, so it needs no projection. It is not kept.
                one = embed_texts(self._encoder, [question], limits=self._limits, dtype=dtype, questions=True, check=go_on)
                reply["question"] = "embedded" if isinstance(one.rows[0], int) else one.rows[0]
                out["question"] = one.matrix
            answer = canonical(reply)
            buffers_out: dict[str, Floats | Halves] = {k: v.astype(np.dtype(dtype).newbyteorder("<"), copy=False) for k, v in out.items()}
            # Last of all, when nothing is left to do but to hand it over.
            go_on()
            return answer, buffers_out
        finally:
            # Whatever happened, the texts of the records go now. Their vectors stay for as long as the right does.
            if projection is not None:
                self._store.settle(projection)
