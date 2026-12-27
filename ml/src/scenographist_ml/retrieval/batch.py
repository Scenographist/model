"""Texts to vectors in batches with hard limits, and the cache that rights control."""

from collections.abc import Callable, Sequence
from dataclasses import dataclass, field
from typing import Literal

import numpy as np
from numpy.typing import NDArray

from ..canonical import sha256_hex
from ..errors import Refusal, need
from ..ingest import ProjectionStore
from .embed import Dtype, Encoder, EncoderIdentity, Floats

type Skipped = Literal["empty", "too-long", "no-direction"]
type Halves = NDArray[np.float16]


@dataclass(frozen=True, slots=True)
class BatchLimits:
    texts: int = 5_000
    rows: int = 32
    tokens: int = 16_384
    """In one batch, with the padding."""
    working_bytes: int = 512 * 1024 * 1024
    text_characters: int = 32 * 1024

    def __post_init__(self) -> None:
        for name, most in (
            ("texts", 100_000),
            ("rows", 1_024),
            ("tokens", 1_048_576),
            ("working_bytes", 8 * 1024**3),
            ("text_characters", 1024 * 1024),
        ):
            need(1 <= getattr(self, name) <= most, "LIMIT_REFUSED", f"{name} is out of range")


@dataclass(frozen=True, slots=True)
class Vectors:
    """`rows[i]` is the place in `matrix` for text i, or why it has none. A text is never cut without a word."""

    identity: EncoderIdentity
    dtype: Dtype
    matrix: Floats | Halves
    rows: tuple[int | Skipped, ...]
    cut: tuple[int, ...]
    batches: int
    tokens: int
    padded: int

    @property
    def digest(self) -> str:
        return sha256_hex(self.matrix.astype(self.matrix.dtype.newbyteorder("<")).tobytes())


def _go_on() -> None:
    return None


def plan(lengths: Sequence[int], encoder: Encoder, limits: BatchLimits) -> list[list[int]]:
    """Long texts first and together, so that little is padded. The same input gives the same plan."""
    out, batch, longest = list[list[int]](), list[int](), 0
    for i in sorted(range(len(lengths)), key=lambda i: (-lengths[i], i)):
        longest = max(longest, lengths[i])
        rows = len(batch) + 1
        if batch and (rows > limits.rows or rows * longest > limits.tokens or encoder.working_bytes(rows, longest) > limits.working_bytes):
            out.append(batch)
            batch, longest = [], lengths[i]
        batch.append(i)
        need(
            longest <= limits.tokens and encoder.working_bytes(1, longest) <= limits.working_bytes,
            "MEMORY_BUDGET_EXCEEDED",
            "one text alone is over the limit",
        )
    return [*out, batch] if batch else out


def checked(values: Floats, rows: int, identity: EncoderIdentity) -> Floats:
    need(values.shape == (rows, identity.dimension), "SHAPE_REFUSED", f"the encoder gave {values.shape} for {rows} texts of {identity.dimension}")
    need(values.dtype == np.float32, "DTYPE_REFUSED", f"the encoder gave {values.dtype}")
    need(bool(np.isfinite(values).all()), "NOT_FINITE", "the encoder gave NaN or infinity")
    return values


def embed_texts(
    encoder: Encoder,
    texts: Sequence[str],
    *,
    limits: BatchLimits | None = None,
    dtype: Dtype = "float32",
    long_text: Literal["skip", "cut"] = "skip",
    questions: bool = False,
    check: Callable[[], None] = _go_on,
) -> Vectors:
    """Vectors of length 1. `check` raises to stop, and is asked before every batch.

    This knows no caller, so whoever calls it asks `encoder.allow` first, best inside `check`.
    """
    limits = limits or BatchLimits()
    identity = encoder.identity
    need(len(texts) <= limits.texts, "TOO_MANY_TEXTS", f"over {limits.texts}")
    need(all(len(t) <= limits.text_characters for t in texts), "TEXT_TOO_LONG", f"over {limits.text_characters} characters")
    rows: list[int | Skipped] = []
    tokens, cut = list[list[int]](), list[int]()
    for i, text in enumerate(texts):
        if i % 64 == 0:
            check()
        row = encoder.tokenize(text, question=questions)
        if len(row) > identity.max_tokens:
            if long_text == "skip":
                rows.append("too-long")
                continue
            # The last token closes the text in every model here.
            row = [*row[: identity.max_tokens - 1], row[-1]]
            cut.append(i)
        rows.append(len(tokens) if row else "empty")
        if row:
            tokens.append(row)
    lengths = [len(t) for t in tokens]
    batches = plan(lengths, encoder, limits)
    matrix = np.zeros((len(tokens), identity.dimension), np.float32)
    for batch in batches:
        check()
        try:
            matrix[batch] = checked(encoder.encode([tokens[i] for i in batch]), len(batch), identity)
        except MemoryError as error:
            raise Refusal("MEMORY_BUDGET_EXCEEDED", "the machine has no memory for this batch") from error
    check()
    norms = np.linalg.norm(matrix.astype(np.float64), axis=1)
    keep = norms > 1e-12
    places = np.cumsum(keep) - 1
    unit = (matrix[keep] / norms[keep, None]).astype(np.float32)
    result: Floats | Halves = unit if dtype == "float32" else unit.astype(np.float16)
    final = tuple(("no-direction" if not keep[r] else int(places[r])) if isinstance(r, int) else r for r in rows)
    padded = sum(len(b) * max(lengths[i] for i in b) for b in batches)
    return Vectors(identity, dtype, result, final, tuple(cut), len(batches), sum(lengths), padded)


@dataclass(frozen=True, slots=True)
class Embedded:
    """Vectors for the records of one project. `subjects[i]` is what row i was made from."""

    identity: EncoderIdentity
    epoch: int
    dtype: Dtype
    subjects: tuple[str, ...]
    ids: tuple[str, ...]
    matrix: Floats | Halves
    skipped: dict[Skipped, int] = field(default_factory=dict)
    computed: int = 0
    reused: int = 0


class EmbeddingEngine:
    """Only text that a projection cleared for `embed` gets a vector, and the vector goes when the right goes."""

    def __init__(self, encoder: Encoder, store: ProjectionStore, *, limits: BatchLimits | None = None, dtype: Dtype = "float32") -> None:
        self._encoder, self._store, self._limits, self._dtype = encoder, store, limits or BatchLimits(), dtype

    @property
    def identity(self) -> EncoderIdentity:
        return self._encoder.identity

    def records(self, project: str, *, epoch: int, now_ms: int, check: Callable[[], None] = _go_on) -> Embedded:
        dtype: Dtype = self._dtype
        self._encoder.allow(project, epoch, now_ms)
        items = self._store.items(project, "embed", epoch=epoch, now_ms=now_ms)
        computed = [0]

        def compute(texts: Sequence[str]) -> list[Skipped | Floats | Halves]:
            computed[0] = len(texts)
            made = embed_texts(self._encoder, texts, limits=self._limits, dtype=dtype, check=check)
            return [made.matrix[r].copy() if isinstance(r, int) else r for r in made.rows]

        held = self._store.derive(
            project, "embed", items, (self.identity.digest, dtype), lambda some: compute([i.text for i in some]), epoch=epoch, now_ms=now_ms
        )
        good = [(i, d.value) for i, d in zip(items, held, strict=True) if not isinstance(d.value, str)]
        skipped = dict[Skipped, int]()
        for d in held:
            if isinstance(d.value, str):
                skipped[d.value] = skipped.get(d.value, 0) + 1
        matrix: Floats | Halves = np.array([v for _, v in good], np.dtype(dtype)) if good else np.zeros((0, self.identity.dimension), np.dtype(dtype))
        return Embedded(
            self.identity,
            epoch,
            dtype,
            tuple(i.subject for i, _ in good),
            tuple(i.id for i, _ in good),
            matrix,
            skipped,
            computed[0],
            len(items) - computed[0],
        )
