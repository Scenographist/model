"""A tiny BERT with made-up weights. It is a fixture: what it says about a text means nothing."""

import json
from pathlib import Path
from typing import Any

import torch
from safetensors.torch import save

from scenographist_ml.canonical import sha256_hex
from scenographist_ml.retrieval.bert import Permit, PermittedFile, _config, expected_shapes

NOW = 1_000
WORDS = [
    "[PAD]",
    "[UNK]",
    "[CLS]",
    "[SEP]",
    "[MASK]",
    *"abcdefghijklmnopqrstuvwxyz0123456789.,()_-",
    *(f"##{c}" for c in "abcdefghijklmnopqrstuvwxyz0123456789"),
]
WORDS += ["lamp", "stage", "##ing", "light", "truss", "move", "uber"]
CONFIG: dict[str, Any] = {
    "model_type": "bert",
    "vocab_size": len(WORDS),
    "hidden_size": 32,
    "num_hidden_layers": 2,
    "num_attention_heads": 4,
    "intermediate_size": 64,
    "max_position_embeddings": 48,
    "type_vocab_size": 2,
    "layer_norm_eps": 1e-12,
    "hidden_act": "gelu",
}


def weights(seed: int = 0, labels: int | None = None) -> dict[str, torch.Tensor]:
    generator = torch.Generator().manual_seed(seed)
    return {k: torch.randn(shape, generator=generator) * 0.3 for k, shape in expected_shapes(_config(json.dumps(CONFIG).encode()), labels).items()}


def model(
    root: Path,
    tensors: dict[str, torch.Tensor] | None = None,
    *,
    labels: int | None = None,
    raw: dict[str, bytes] | None = None,
    names: dict[str, str] | None = None,
    **over: Any,
) -> Permit:
    """Writes the files and gives the permit for exactly these."""
    held = {
        "config": json.dumps(CONFIG).encode(),
        "tokenizer": "\n".join(WORDS).encode() + b"\n",
        "weights": save(tensors if tensors is not None else weights(labels=labels)),
    } | (raw or {})
    called = {"config": "config.json", "tokenizer": "vocab.txt", "weights": "model.safetensors"} | (names or {})
    files = []
    for role, data in held.items():
        (root / called[role]).write_bytes(data)
        files.append(PermittedFile(called[role], role, len(data), sha256_hex(data)))  # type: ignore[arg-type]
    fields: dict[str, Any] = {
        "grant_sha256": "a" * 64,
        "model": "fixture/tiny-bert",
        "revision": "0" * 40,
        "fixture": True,
        "project": "synthetic",
        "purpose": "evaluation",
        "epoch": 4,
        "not_before_ms": 0,
        "expires_at_ms": 9_000,
        "max_memory_bytes": 64 * 1024 * 1024,
        "files": tuple(files),
    }
    return Permit(**(fields | over))
