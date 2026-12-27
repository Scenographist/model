"""The examples that the TypeScript side wrote."""

import json
from pathlib import Path
from typing import Any

from scenographist_ml.canonical import canonical, digest_of
from scenographist_ml.ingest import Projection, read_projection

CASES: dict[str, Any] = json.loads((Path(__file__).parents[3] / "contracts/research/projection-cases.v1.json").read_text("utf-8"))
NOW: int = CASES["now"]


def remade(**over: Any) -> bytes:
    """The good example with other values and a digest that fits them."""
    body: dict[str, Any] = {k: v for k, v in json.loads(CASES["cases"][0]["text"]).items() if k != "digest"} | over
    return canonical({**body, "digest": digest_of(body)}).encode()


def projection(**over: Any) -> Projection:
    return read_projection(remade(**over), project=over.get("project", "synthetic"), use=over.get("use", "embed"), now_ms=NOW)
