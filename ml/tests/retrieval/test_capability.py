import json
from pathlib import Path
from typing import Any

import numpy as np
import pytest

from scenographist_ml.canonical import canonical, digest_of
from scenographist_ml.errors import Refusal
from scenographist_ml.retrieval import HashEncoder
from scenographist_ml.retrieval.capability import EmbedCapability

from ..ingest.helpers import NOW, remade

CASES = Path(__file__).parents[3] / "contracts/native-compute/capabilities/retrieval-embed.cases.v1.json"


def text(**over: Any) -> str:
    fields: dict[str, Any] = {"schema": "sceno.model.embed-request/v1", "epoch": 4, "dtype": "float32", "question": None}
    return canonical(fields | over)


def worker(now: int = NOW) -> EmbedCapability:
    return EmbedCapability(HashEncoder(64), now_ms=lambda: now)


def test_the_shared_answer() -> None:
    """The TypeScript side reads the same file. The NumPy version is left out: it doesn't change a result that is equal byte for byte."""
    w = worker()
    replies = list[dict[str, Any]]()
    for ask in (text(question="Prüfstück lamp"), text(dtype="float16"), text(question="🎭")):
        with_records = json.loads(ask)["question"] != "🎭"
        reply, buffers = w.handle("synthetic", ask, {"projection": remade()} if with_records else {})
        value = json.loads(reply)
        value["identity"]["build"] = "numpy"
        replies.append({"request": ask, "reply": canonical(value), "buffers": {k: v.tobytes().hex() for k, v in buffers.items()}})
    written = (
        json.dumps(
            {"projection": remade().decode(), "identity": digest_of(json.loads(replies[0]["reply"])["identity"]), "answers": replies}, indent=1
        )
        + "\n"
    )
    if not CASES.exists():
        CASES.write_text(written, "utf-8")
        pytest.fail("the file was missing and is written now")
    assert CASES.read_text("utf-8") == written


def test_a_newer_epoch_removes_the_older_records_with_any_request() -> None:
    w = worker()
    w.handle("synthetic", text(), {"projection": remade()})
    assert json.loads(w.handle("synthetic", text(), {"projection": remade()})[0])["records"]["reused"] == 3
    w.handle("synthetic", text(epoch=5, question="lamp"), {})
    with pytest.raises(Refusal, match="STALE_EPOCH"):
        w.handle("synthetic", text(), {"projection": remade()})
    assert json.loads(w.handle("synthetic", text(epoch=5), {"projection": remade(epoch=5)})[0])["records"]["computed"] == 3


@pytest.mark.parametrize(
    ("project", "ask", "buffers", "code"),
    [
        ("other", text(), {"projection": remade()}, "PROJECTION_SCOPE"),
        ("", text(question="a"), {}, "EMBED_REQUEST_REFUSED"),
        ("synthetic", text(), {}, "EMBED_REQUEST_REFUSED"),
        ("synthetic", text(epoch=5), {"projection": remade()}, "EMBED_REQUEST_REFUSED"),
        ("synthetic", text(), {"projection": remade(use="cite")}, "PROJECTION_SCOPE"),
        ("synthetic", text(), {"projection": remade(), "weights": b""}, "EMBED_REQUEST_REFUSED"),
        ("synthetic", text(project="other"), {"projection": remade()}, "EMBED_REQUEST_REFUSED"),
        ("synthetic", text(dtype="int8"), {"projection": remade()}, "EMBED_REQUEST_REFUSED"),
        ("synthetic", text(epoch=True, question="a"), {}, "EMBED_REQUEST_REFUSED"),
        ("synthetic", text(question=" "), {}, "EMBED_REQUEST_REFUSED"),
        ("synthetic", text(question="a" * 4001), {}, "EMBED_REQUEST_REFUSED"),
        ("synthetic", "[]", {}, "EMBED_REQUEST_REFUSED"),
    ],
)
def test_requests_that_are_refused(project: str, ask: str, buffers: dict[str, bytes], code: str) -> None:
    with pytest.raises(Refusal, match=code):
        worker().handle(project, ask, buffers)


def test_the_clock_is_the_workers_own() -> None:
    with pytest.raises(Refusal, match="RIGHTS_EXPIRED"):
        worker(now=9_000).handle("synthetic", text(), {"projection": remade()})


def test_vectors_are_little_endian_rows_in_the_order_of_the_subjects() -> None:
    reply, buffers = worker().handle("synthetic", text(), {"projection": remade()})
    assert buffers["vectors"].shape == (len(json.loads(reply)["records"]["subjects"]), 64) and buffers["vectors"].dtype == np.dtype("<f4")
