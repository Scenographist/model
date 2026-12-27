"""Batch throughput: python -m tests.retrieval.bench FILE.json, a list of texts. Not a test; prints one JSON object."""

import json
import platform
import resource
import sys
import tempfile
import time
from pathlib import Path
from typing import Any

import torch

from scenographist_ml.retrieval import BatchLimits, Encoder, HashEncoder, embed_texts
from scenographist_ml.retrieval.bert import BertEncoder

from .helpers import CONFIG, NOW, WORDS, model


def measured(encoder: Encoder, texts: list[str], rows: int) -> dict[str, Any]:
    embed_texts(encoder, texts[:rows])
    start = time.perf_counter()
    got = embed_texts(encoder, texts, limits=BatchLimits(rows=rows), long_text="cut")
    seconds = time.perf_counter() - start
    return {
        "rows": rows,
        "texts": len(texts),
        "cut": len(got.cut),
        "tokens": got.tokens,
        "padding": round(got.padded / max(1, got.tokens) - 1, 3),
        "seconds": round(seconds, 2),
        "textsPerSecond": round(len(texts) / seconds, 1),
        "tokensPerSecond": round(got.tokens / seconds),
        "digest": got.digest,
        "peakMegabytes": resource.getrusage(resource.RUSAGE_SELF).ru_maxrss // 1024,
    }


def main() -> None:
    texts: list[str] = json.loads(Path(sys.argv[1]).read_text("utf-8"))
    out: dict[str, Any] = {"machine": platform.processor() or platform.machine(), "threads": torch.get_num_threads(), "torch": str(torch.__version__)}
    out["baseline"] = [measured(HashEncoder(), texts, rows) for rows in (1, 32)]
    # The shape of bge-small-en-v1.5 with made-up weights: the time is real, the vectors mean nothing.
    CONFIG.update(
        hidden_size=384, num_hidden_layers=12, num_attention_heads=12, intermediate_size=1536, max_position_embeddings=512, vocab_size=30522
    )
    WORDS.extend(f"filler{i}" for i in range(30522 - len(WORDS)))
    with tempfile.TemporaryDirectory() as folder:
        root = Path(folder)
        bert = BertEncoder(root, model(root, max_memory_bytes=1 << 30), project="synthetic", epoch=4, now_ms=NOW)
        out["shapeOfBgeSmall"] = [measured(bert, texts[:n], rows) for rows, n in ((1, 64), (8, 128), (32, 256))]
    print(json.dumps(out, indent=1))


if __name__ == "__main__":
    main()
