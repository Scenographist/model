"""A BERT encoder for admitted safetensors, such as bge-small or a MiniLM cross-encoder.

It runs a file only with a permit from the control plane, which checked the
signed grant of #219. The permit lists every file with its SHA-256. Nothing is
fetched: a file that isn't there is a refusal.
"""

from collections.abc import Mapping, Sequence
from dataclasses import dataclass
from pathlib import Path
from typing import Any, Final, Literal

import numpy as np
import torch
from safetensors.torch import load
from torch import Tensor
from torch.nn import functional as fn

from ..canonical import digest_of, parse_json, sha256_hex
from ..errors import Refusal, need
from ..runtime.artifacts import read_file
from .embed import EncoderIdentity, Floats
from .wordpiece import WordPiece

type Role = Literal["weights", "config", "tokenizer"]
MAX_WEIGHTS: Final = 2 * 1024**3
"""Enough for the small encoders this is for."""
_LIMITS: Final[Mapping[str, tuple[int, int]]] = {
    "vocab_size": (5, 300_000),
    "hidden_size": (8, 2048),
    "num_hidden_layers": (1, 48),
    "num_attention_heads": (1, 64),
    "intermediate_size": (8, 16_384),
    "max_position_embeddings": (8, 8192),
    "type_vocab_size": (1, 16),
}


@dataclass(frozen=True, slots=True)
class PermittedFile:
    name: str
    role: Role
    bytes: int
    sha256: str


@dataclass(frozen=True, slots=True)
class Permit:
    """What the control plane allows this process, taken from one checked grant."""

    grant_sha256: str
    model: str
    revision: str
    fixture: bool
    project: str
    purpose: Literal["evaluation", "serving"]
    epoch: int
    not_before_ms: int
    expires_at_ms: int
    max_memory_bytes: int
    files: tuple[PermittedFile, ...]


@dataclass(frozen=True, slots=True)
class BertConfig:
    vocab: int
    hidden: int
    layers: int
    heads: int
    inner: int
    positions: int
    types: int
    epsilon: float


def _config(raw: bytes) -> BertConfig:
    value = parse_json(raw)
    need(isinstance(value, dict) and value.get("model_type") == "bert", "CONFIG_REFUSED", "only BERT is implemented here")
    for key, (least, most) in _LIMITS.items():
        need(type(value.get(key)) is int and least <= value[key] <= most, "CONFIG_REFUSED", f"{key} is missing or out of range")
    need(value["hidden_size"] % value["num_attention_heads"] == 0, "CONFIG_REFUSED", "the heads do not divide the width")
    need(
        value.get("hidden_act") == "gelu" and value.get("position_embedding_type", "absolute") == "absolute",
        "CONFIG_REFUSED",
        "another variant of BERT",
    )
    epsilon = value.get("layer_norm_eps")
    need(isinstance(epsilon, float) and 0 < epsilon < 1e-3, "CONFIG_REFUSED", "layer_norm_eps is missing or out of range")
    vocab, hidden, layers, heads, inner, positions, types = (int(value[k]) for k in _LIMITS)
    return BertConfig(vocab, hidden, layers, heads, inner, positions, types, epsilon)


def expected_shapes(c: BertConfig, labels: int | None = None) -> dict[str, tuple[int, ...]]:
    """Every tensor that is used, by the name that the published files give it."""
    h = c.hidden
    out: dict[str, tuple[int, ...]] = {
        "embeddings.word_embeddings.weight": (c.vocab, h),
        "embeddings.position_embeddings.weight": (c.positions, h),
        "embeddings.token_type_embeddings.weight": (c.types, h),
        "embeddings.LayerNorm.weight": (h,),
        "embeddings.LayerNorm.bias": (h,),
    }
    for i in range(c.layers):
        at = f"encoder.layer.{i}."
        for name, (rows, cols) in {
            "attention.self.query": (h, h),
            "attention.self.key": (h, h),
            "attention.self.value": (h, h),
            "attention.output.dense": (h, h),
            "intermediate.dense": (c.inner, h),
            "output.dense": (h, c.inner),
        }.items():
            out |= {f"{at}{name}.weight": (rows, cols), f"{at}{name}.bias": (rows,)}
        for name in ("attention.output.LayerNorm", "output.LayerNorm"):
            out |= {f"{at}{name}.weight": (h,), f"{at}{name}.bias": (h,)}
    if labels is not None:
        out |= {"pooler.dense.weight": (h, h), "pooler.dense.bias": (h,), "classifier.weight": (labels, h), "classifier.bias": (labels,)}
    return out


def _weights(raw: bytes, shapes: Mapping[str, tuple[int, ...]]) -> dict[str, Tensor]:
    try:
        found = {k.removeprefix("bert."): v for k, v in load(raw).items()}
    except Exception as error:  # the reader has error types of its own
        raise Refusal("ARTIFACT_FORMAT_REFUSED", "not a safetensors file") from error
    # Published files also hold a table of positions and parts that nobody uses here.
    missing = [k for k, shape in shapes.items() if k not in found or tuple(found[k].shape) != shape]
    need(not missing, "ARTIFACT_SHAPE_MISMATCH", f"{len(missing)} tensors are missing or have another shape than the config says")
    out = {k: found[k] for k in shapes}
    need(all(t.dtype in (torch.float32, torch.float16) for t in out.values()), "DTYPE_REFUSED", "the weights are not float32 or float16")
    need(all(bool(torch.isfinite(t).all()) for t in out.values()), "NOT_FINITE", "the weights hold NaN or infinity")
    return {k: t.to(torch.float32) for k, t in out.items()}


class Bert:
    """The network alone: token ids and types in, the last hidden state out."""

    def __init__(self, config: BertConfig, weights: Mapping[str, Tensor]) -> None:
        self.config, self._w = config, weights

    def _linear(self, name: str, x: Tensor) -> Tensor:
        return fn.linear(x, self._w[f"{name}.weight"], self._w[f"{name}.bias"])

    def _norm(self, name: str, x: Tensor) -> Tensor:
        return fn.layer_norm(x, (self.config.hidden,), self._w[f"{name}.weight"], self._w[f"{name}.bias"], self.config.epsilon)

    def __call__(self, ids: Tensor, types: Tensor, mask: Tensor) -> Tensor:
        c, w = self.config, self._w
        rows, length = ids.shape
        x = fn.embedding(ids, w["embeddings.word_embeddings.weight"]) + w["embeddings.position_embeddings.weight"][:length]
        x = self._norm("embeddings.LayerNorm", x + fn.embedding(types, w["embeddings.token_type_embeddings.weight"]))
        seen = mask[:, None, None, :]
        for i in range(c.layers):
            at = f"encoder.layer.{i}."
            q, k, v = (
                self._linear(f"{at}attention.self.{part}", x).view(rows, length, c.heads, -1).transpose(1, 2) for part in ("query", "key", "value")
            )
            a = fn.scaled_dot_product_attention(q, k, v, attn_mask=seen).transpose(1, 2).reshape(rows, length, c.hidden)
            x = self._norm(f"{at}attention.output.LayerNorm", x + self._linear(f"{at}attention.output.dense", a))
            inner = fn.gelu(self._linear(f"{at}intermediate.dense", x))
            x = self._norm(f"{at}output.LayerNorm", x + self._linear(f"{at}output.dense", inner))
        return x


@dataclass(frozen=True, slots=True)
class _Opened:
    bert: Bert
    words: WordPiece
    weights: Mapping[str, Tensor]
    sha256: Mapping[str, str]
    build: str


def _covers(permit: Permit | None, project: str, epoch: int, now_ms: int) -> Permit:
    if permit is None:
        raise Refusal("MODEL_NOT_ADMITTED", "no permit was given, and nothing is downloaded")
    need(
        permit.project == project and permit.epoch == epoch, "MODEL_NOT_ADMITTED", "the permit is for another project or another state of the rights"
    )
    need(permit.not_before_ms <= now_ms < permit.expires_at_ms, "MODEL_NOT_ADMITTED", "the permit is not valid at this time")
    return permit


def _open(root: Path, permit: Permit, *, labels: int | None) -> _Opened:
    need(sorted(f.role for f in permit.files) == ["config", "tokenizer", "weights"], "MODEL_NOT_ADMITTED", "one file for each role is needed")
    need(
        sum(f.bytes for f in permit.files) * 2 <= permit.max_memory_bytes, "MEMORY_BUDGET_EXCEEDED", "the files do not fit into the permitted memory"
    )
    held = dict[str, bytes]()
    for f in permit.files:
        data = read_file(root, f.name, MAX_WEIGHTS)
        # Checked before anything interprets a byte of it.
        need(len(data) == f.bytes and sha256_hex(data) == f.sha256, "ARTIFACT_DIGEST_MISMATCH", f"the {f.role} file is not the permitted one")
        held[f.role] = data
    config = _config(held["config"])
    words = WordPiece.read(held["tokenizer"], json=next(f.name for f in permit.files if f.role == "tokenizer").endswith(".json"))
    need(words.size == config.vocab, "TOKENIZER_REFUSED", "the vocabulary does not belong to this config")
    weights = _weights(held["weights"], expected_shapes(config, labels))
    return _Opened(Bert(config, weights), words, weights, {f.role: f.sha256 for f in permit.files}, f"torch {torch.__version__} cpu, {words.build}")


def _identity(o: _Opened, permit: Permit, pooling: str, dimension: int, instruction: str) -> EncoderIdentity:
    return EncoderIdentity(
        evidence="fixture" if permit.fixture else "model",
        name=permit.model,
        revision=permit.revision,
        weights_sha256=o.sha256["weights"],
        tokenizer_sha256=o.sha256["tokenizer"],
        config_sha256=o.sha256["config"],
        build=o.build,
        dimension=dimension,
        max_tokens=o.bert.config.positions,
        pooling=pooling,
        instruction=instruction,
    )


def _padded(rows: Sequence[Sequence[int]], pad: int) -> tuple[Tensor, Tensor]:
    longest = max(len(r) for r in rows)
    ids = torch.full((len(rows), longest), pad, dtype=torch.int64)
    mask = torch.zeros((len(rows), longest), dtype=torch.bool)
    for i, row in enumerate(rows):
        ids[i, : len(row)] = torch.tensor(row, dtype=torch.int64)
        mask[i, : len(row)] = True
    return ids, mask


def _attention_bytes(c: BertConfig, rows: int, tokens: int) -> int:
    """Hidden states, the inner layer and one layer's attention, all in float32."""
    return 4 * rows * tokens * (4 * c.hidden + 2 * c.inner + 2 * c.heads * tokens)


class BertEncoder:
    """One vector for one text. bge takes the state of `[CLS]`, E5 and MiniLM the mean."""

    def __init__(
        self,
        root: Path,
        permit: Permit | None,
        *,
        project: str,
        epoch: int,
        now_ms: int,
        pooling: Literal["cls", "mean"] = "cls",
        instruction: str = "",
    ) -> None:
        self._permit = permit = _covers(permit, project, epoch, now_ms)
        o = _open(root, permit, labels=None)
        self._o, self._pooling = o, pooling
        self._front = o.words.pieces(instruction)
        self._identity = _identity(o, permit, pooling, o.bert.config.hidden, instruction)

    @property
    def identity(self) -> EncoderIdentity:
        return self._identity

    def allow(self, project: str, epoch: int, now_ms: int) -> None:
        _covers(self._permit, project, epoch, now_ms)

    def tokenize(self, text: str, *, question: bool = False) -> list[int]:
        pieces = self._o.words.pieces(text)
        return [self._o.words.cls, *(self._front if question else ()), *pieces, self._o.words.sep] if pieces else []

    def encode(self, rows: Sequence[Sequence[int]]) -> Floats:
        ids, mask = _padded(rows, self._o.words.pad)
        with torch.inference_mode():
            state = self._o.bert(ids, torch.zeros_like(ids), mask)
            if self._pooling == "cls":
                out = state[:, 0]
            else:
                weight = mask[:, :, None].to(state.dtype)
                out = (state * weight).sum(1) / weight.sum(1)
        return np.asarray(out.numpy(), np.float32)

    def working_bytes(self, rows: int, tokens: int) -> int:
        return _attention_bytes(self._o.bert.config, rows, tokens)


class BertCrossEncoder:
    """One score for a question and a text read together, as the MiniLM rerankers do."""

    def __init__(self, root: Path, permit: Permit | None, *, project: str, epoch: int, now_ms: int) -> None:
        self._permit = permit = _covers(permit, project, epoch, now_ms)
        o = _open(root, permit, labels=1)
        need(o.bert.config.types >= 2, "CONFIG_REFUSED", "a pair needs two token types")
        self._o = o
        self._identity = _identity(o, permit, "pair", 1, "")

    @property
    def identity(self) -> EncoderIdentity:
        return self._identity

    def allow(self, project: str, epoch: int, now_ms: int) -> None:
        _covers(self._permit, project, epoch, now_ms)

    def count(self, question: str, text: str) -> int:
        return len(self._o.words.pieces(question)) + len(self._o.words.pieces(text)) + 3

    def score(self, question: str, texts: Sequence[str]) -> Floats:
        words, w = self._o.words, self._o.weights
        first = [words.cls, *words.pieces(question), words.sep]
        rows = [[*first, *words.pieces(t), words.sep] for t in texts]
        ids, mask = _padded(rows, words.pad)
        types = torch.zeros_like(ids)
        types[:, len(first) :] = 1
        types[~mask] = 0
        with torch.inference_mode():
            state = self._o.bert(ids, types, mask)[:, 0]
            pooled = torch.tanh(fn.linear(state, w["pooler.dense.weight"], w["pooler.dense.bias"]))
            out = fn.linear(pooled, w["classifier.weight"], w["classifier.bias"])[:, 0]
        return np.asarray(out.numpy(), np.float32)

    def working_bytes(self, rows: int, tokens: int) -> int:
        return _attention_bytes(self._o.bert.config, rows, tokens)


def permit_from(value: Any) -> Permit:
    """A permit as the control plane sends it."""
    keys = {"grantSha256", "model", "revision", "fixture", "project", "purpose", "epoch", "notBefore", "expiresAt", "maxMemoryBytes", "files"}
    need(isinstance(value, dict) and value.keys() == keys, "PERMIT_REFUSED", "the fields are not those of a permit")
    text = all(isinstance(value[k], str) and 0 < len(value[k]) <= 128 for k in ("grantSha256", "model", "revision", "project"))
    numbers = all(type(value[k]) is int and value[k] >= 0 for k in ("epoch", "notBefore", "expiresAt", "maxMemoryBytes"))
    need(
        text and numbers and isinstance(value["fixture"], bool) and value["purpose"] in ("evaluation", "serving"),
        "PERMIT_REFUSED",
        "a field has a wrong value",
    )
    files = value["files"]
    shape = isinstance(files, list) and all(isinstance(f, dict) and f.keys() == {"name", "role", "bytes", "sha256"} for f in files)
    need(
        shape and all(isinstance(f["name"], str) and isinstance(f["sha256"], str) and type(f["bytes"]) is int for f in files),
        "PERMIT_REFUSED",
        "a file is malformed",
    )
    return Permit(
        value["grantSha256"],
        value["model"],
        value["revision"],
        value["fixture"],
        value["project"],
        value["purpose"],
        value["epoch"],
        value["notBefore"],
        value["expiresAt"],
        value["maxMemoryBytes"],
        tuple(PermittedFile(f["name"], f["role"], f["bytes"], f["sha256"]) for f in files),
    )


def permit_digest(permit: Permit) -> str:
    return digest_of([permit.grant_sha256, permit.project, permit.epoch, [[f.name, f.role, f.sha256] for f in permit.files]])
