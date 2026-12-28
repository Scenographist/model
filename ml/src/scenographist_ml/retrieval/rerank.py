"""An optional second look at the first few hits. Off unless a caller turns it on."""

from collections.abc import Callable, Sequence
from dataclasses import dataclass
from typing import Final, Protocol

import numpy as np

from ..errors import need
from .embed import EncoderIdentity, Floats, HashEncoder

MAX_PAIRS: Final = 50


class CrossEncoder(Protocol):
    @property
    def identity(self) -> EncoderIdentity: ...
    def allow(self, project: str, epoch: int, now_ms: int) -> None: ...
    def count(self, question: str, text: str) -> int: ...
    def score(self, question: str, texts: Sequence[str]) -> Floats: ...
    def working_bytes(self, rows: int, tokens: int) -> int: ...


class OverlapScorer:
    """The share of the question's words and trigrams that a text holds. No model; it shows that the path works."""

    def __init__(self) -> None:
        self._hash = HashEncoder()

    @property
    def identity(self) -> EncoderIdentity:
        return EncoderIdentity("computed", "sceno-overlap", "1", None, None, None, f"numpy {np.__version__}", 1, 65_536, "pair", "")

    def allow(self, project: str, epoch: int, now_ms: int) -> None:
        """Arithmetic needs no permit."""

    def count(self, question: str, text: str) -> int:
        return len(self._hash.tokenize(question)) + len(self._hash.tokenize(text))

    def score(self, question: str, texts: Sequence[str]) -> Floats:
        wanted = set(self._hash.tokenize(question))
        return np.array([len(wanted & set(self._hash.tokenize(t))) / max(1, len(wanted)) for t in texts], np.float32)

    def working_bytes(self, rows: int, tokens: int) -> int:
        return rows * tokens * 16


@dataclass(frozen=True, slots=True)
class Reranked:
    identity: EncoderIdentity | None
    """None when nothing was reranked."""
    order: tuple[int, ...]
    """Every place that came in, exactly once."""
    scores: tuple[float, ...]
    """For the places in `order`, as many as were scored. They rank; they never say that a text answers."""
    unscored: int


def rerank(
    scorer: CrossEncoder | None,
    question: str,
    texts: Sequence[str],
    *,
    project: str,
    epoch: int,
    now_ms: Callable[[], int],
    top: int = 20,
    rows: int = 16,
    working_bytes: int = 512 * 1024 * 1024,
    check: Callable[[], None] = lambda: None,
) -> Reranked:
    """Reorders the first `top`. A text that doesn't fit the model keeps its place behind those that were scored.

    This doesn't know where the texts come from. `check` has to raise when the right to one of them ends. It is
    asked before every batch and once more before the scores leave.
    """
    if scorer is None:
        return Reranked(None, tuple(range(len(texts))), (), len(texts))
    need(1 <= top <= MAX_PAIRS and 1 <= rows <= MAX_PAIRS, "LIMIT_REFUSED", f"at most {MAX_PAIRS} pairs")
    scorer.allow(project, epoch, now_ms())
    need(question.strip(), "QUESTION_EMPTY", "there is no question")
    identity = scorer.identity
    pool = [i for i in range(min(top, len(texts))) if texts[i].strip() and scorer.count(question, texts[i]) <= identity.max_tokens]
    found = dict[int, float]()
    for at in range(0, len(pool), rows):
        check()
        scorer.allow(project, epoch, now_ms())
        batch = pool[at : at + rows]
        longest = max(scorer.count(question, texts[i]) for i in batch)
        need(scorer.working_bytes(len(batch), longest) <= working_bytes, "MEMORY_BUDGET_EXCEEDED", "the pairs do not fit into the limit")
        scores = scorer.score(question, [texts[i] for i in batch])
        need(scores.shape == (len(batch),) and scores.dtype == np.float32, "SHAPE_REFUSED", "one float32 score for each text is needed")
        need(bool(np.isfinite(scores).all()), "NOT_FINITE", "a score is NaN or infinity")
        found |= {i: float(s) for i, s in zip(batch, scores, strict=True)}
    check()
    scorer.allow(project, epoch, now_ms())
    first = sorted(found, key=lambda i: (-found[i], i))
    return Reranked(identity, (*first, *(i for i in range(len(texts)) if i not in found)), tuple(found[i] for i in first), len(texts) - len(found))
