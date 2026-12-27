from collections.abc import Callable, Sequence
from dataclasses import replace
from pathlib import Path
from typing import Any

import numpy as np
import pytest

from scenographist_ml.errors import Refusal
from scenographist_ml.ingest import ProjectionStore
from scenographist_ml.retrieval import BatchLimits, Embedded, EmbeddingEngine, HashEncoder, OverlapScorer, embed_texts, rerank
from scenographist_ml.retrieval.batch import plan
from scenographist_ml.retrieval.bert import BertEncoder
from scenographist_ml.retrieval.embed import Encoder, EncoderIdentity, Floats

from ..ingest.helpers import projection
from .helpers import NOW, model

CALLER: dict[str, Any] = {"project": "synthetic", "epoch": 4, "now_ms": lambda: NOW}
TEXTS = ["moveLamp to the truss", "", "MOVE lamp", "Prüfstück 🎭 灯", "x" * 5000, " \n\t", "🎭", "naïve naïve"]


class Odd:
    """An encoder that does what a test tells it to."""

    def __init__(self, act: Callable[[int], Any], identity: EncoderIdentity | None = None, need: int = 1) -> None:
        self._act, self.identity, self._need, self.batches = act, identity or replace(HashEncoder(64).identity, max_tokens=100), need, list[int]()

    def allow(self, project: str, epoch: int, now_ms: int) -> None:
        pass

    def tokenize(self, text: str, *, question: bool = False) -> list[int]:
        return [ord(c) for c in text]

    def encode(self, rows: Sequence[Sequence[int]]) -> Floats:
        self.batches.append(len(rows))
        made: Floats = self._act(len(rows))
        return made

    def working_bytes(self, rows: int, tokens: int) -> int:
        return rows * tokens * self._need


def cosine(a: str, b: str, encoder: Encoder | None = None) -> float:
    m = embed_texts(encoder or HashEncoder(), [a, b]).matrix.astype(np.float64)
    return float(m[0] @ m[1])


def test_the_baseline_knows_spelling_and_nothing_else() -> None:
    assert cosine("moveLamp", "move lamp") == pytest.approx(1)
    assert cosine("clearanceBetween", "clearance") > 0.3 > cosine("clearance", "Umsatzsteuer")
    # The floor that a model has to beat: another word for the same thing gets nothing.
    assert abs(cosine("lamp", "fixture")) < 0.2


def test_every_text_gets_a_unit_vector_or_a_reason() -> None:
    got = embed_texts(HashEncoder(), TEXTS)
    assert [r if isinstance(r, str) else "ok" for r in got.rows] == ["ok", "empty", "ok", "ok", "ok", "empty", "empty", "ok"]
    assert np.allclose(np.linalg.norm(got.matrix, axis=1), 1, atol=1e-6) and got.matrix.dtype == np.float32
    assert embed_texts(HashEncoder(), TEXTS, dtype="float16").matrix.dtype == np.float16
    empty = embed_texts(HashEncoder(), [])
    assert empty.matrix.shape == (0, 512) and empty.batches == 0


def test_batches_change_neither_order_nor_result(tmp_path: Path) -> None:
    bert = BertEncoder(tmp_path, model(tmp_path), project="synthetic", epoch=4, now_ms=NOW)
    texts = [("lamp stage truss light " * (1 + i % 5)).strip()[: 4 + 7 * (i % 6)] for i in range(40)]
    for encoder, tolerance in ((HashEncoder(), 0.0), (bert, 1e-5)):
        alone = embed_texts(encoder, texts, limits=BatchLimits(rows=1), long_text="cut")
        together = embed_texts(encoder, texts, limits=BatchLimits(rows=16), long_text="cut")
        assert alone.rows == together.rows and together.batches < alone.batches
        assert np.abs(alone.matrix - together.matrix).max() <= tolerance
        assert embed_texts(encoder, texts, limits=BatchLimits(rows=16), long_text="cut").digest == together.digest


def test_a_long_text_is_skipped_or_cut_and_always_said(tmp_path: Path) -> None:
    bert = BertEncoder(tmp_path, model(tmp_path), project="synthetic", epoch=4, now_ms=NOW)
    texts = ["lamp " * 46, "lamp " * 47, "lamp " * 60]
    assert embed_texts(bert, texts).rows == (0, "too-long", "too-long")
    cut = embed_texts(bert, texts, long_text="cut")
    assert cut.rows == (0, 1, 2) and cut.cut == (1, 2)
    # Cut to one length, all three are the same text with the same closing token.
    assert np.allclose(cut.matrix[0], cut.matrix[2], atol=1e-5)


@pytest.mark.parametrize(
    ("act", "code"),
    [
        (lambda n: np.ones((n, 63), np.float32), "SHAPE_REFUSED"),
        (lambda n: np.ones((n + 1, 64), np.float32), "SHAPE_REFUSED"),
        (lambda n: np.ones((n, 64), np.float64), "DTYPE_REFUSED"),
        (lambda n: np.full((n, 64), np.nan, np.float32), "NOT_FINITE"),
        (lambda n: np.full((n, 64), np.inf, np.float32), "NOT_FINITE"),
    ],
)
def test_an_encoder_is_not_believed(act: Callable[[int], Any], code: str) -> None:
    with pytest.raises(Refusal, match=code):
        embed_texts(Odd(act), ["a", "b"])


def test_a_vector_without_direction_is_no_vector() -> None:
    got = embed_texts(Odd(lambda n: np.zeros((n, 64), np.float32)), ["a", "b"])
    assert got.rows == ("no-direction", "no-direction") and got.matrix.shape == (0, 64)


def test_limits_hold_before_memory_is_taken() -> None:
    def full(_: int) -> Any:
        raise MemoryError

    encoder = Odd(lambda n: np.ones((n, 64), np.float32), need=10)
    batches = plan([50, 10, 10, 90], encoder, BatchLimits(rows=3, tokens=100, working_bytes=1000))
    assert batches == [[3], [0, 1], [2]]
    for limits, texts, code in (
        (BatchLimits(texts=1), ["a", "b"], "TOO_MANY_TEXTS"),
        (BatchLimits(text_characters=3), ["abcd"], "TEXT_TOO_LONG"),
        (BatchLimits(working_bytes=99), ["a" * 10], "MEMORY_BUDGET_EXCEEDED"),
        (BatchLimits(tokens=9), ["a" * 10], "MEMORY_BUDGET_EXCEEDED"),
    ):
        with pytest.raises(Refusal, match=code):
            embed_texts(encoder, texts, limits=limits)
    assert encoder.batches == []
    with pytest.raises(Refusal, match="MEMORY_BUDGET_EXCEEDED"):
        embed_texts(Odd(full), ["a"])
    with pytest.raises(Refusal, match="LIMIT_REFUSED"):
        BatchLimits(rows=0)


def test_cancelling_stops_between_batches() -> None:
    encoder, left = Odd(lambda n: np.ones((n, 64), np.float32)), [3]

    def check() -> None:
        left[0] -= 1
        if left[0] == 0:
            raise Refusal("CANCELLED", "the caller cancelled")

    with pytest.raises(Refusal, match="CANCELLED"):
        embed_texts(encoder, ["a", "b", "c"], limits=BatchLimits(rows=1), check=check)
    assert encoder.batches == [1]


def engine(encoder: Encoder | None = None) -> tuple[EmbeddingEngine, ProjectionStore]:
    store = ProjectionStore()
    return EmbeddingEngine(encoder or HashEncoder(), store), store


def read(e: EmbeddingEngine, project: str = "synthetic", epoch: int = 4, now: int = NOW) -> Embedded:
    return e.records(project, epoch=epoch, now_ms=now)


def test_records_are_embedded_once_and_only_while_the_right_lasts() -> None:
    e, store = engine()
    with pytest.raises(Refusal, match="NOT_HELD"):
        read(e)
    store.receive(projection())
    first, again = read(e), read(e)
    assert (first.computed, first.reused, again.computed, again.reused) == (3, 0, 0, 3)
    assert np.array_equal(first.matrix, again.matrix) and first.subjects == tuple(i.subject for i in projection().items)
    wrongs: tuple[dict[str, Any], ...] = ({"project": "other"}, {"epoch": 5}, {"epoch": 3})
    for wrong in wrongs:
        with pytest.raises(Refusal, match="NOT_HELD"):
            read(e, **wrong)
    store.revoke("synthetic", 5)
    assert store.held() == 0
    with pytest.raises(Refusal, match="NOT_HELD"):
        read(e, epoch=5)


def test_text_cleared_for_citing_gets_no_vector() -> None:
    e, store = engine(Odd(lambda _: pytest.fail("a vector was made")))
    store.receive(projection(use="cite"))
    with pytest.raises(Refusal, match="NOT_HELD"):
        read(e)


def test_another_model_or_type_never_reads_the_cache() -> None:
    _, store = engine()
    store.receive(projection())
    made = [
        read(EmbeddingEngine(HashEncoder(), store)),
        read(EmbeddingEngine(HashEncoder(256), store)),
        read(EmbeddingEngine(HashEncoder(), store, dtype="float16")),
    ]
    assert [m.computed for m in made] == [3, 3, 3] and [m.matrix.shape[1] for m in made] == [512, 256, 512]


def test_a_withdrawal_during_the_batch_gives_no_vectors() -> None:
    store = ProjectionStore()

    def withdraw(n: int) -> Floats:
        store.revoke("synthetic", 5)
        return np.ones((n, 64), np.float32)

    store.receive(projection())
    odd = Odd(withdraw, replace(HashEncoder(64).identity, max_tokens=10_000))
    with pytest.raises(Refusal, match="ACCESS_WITHDRAWN"):
        read(EmbeddingEngine(odd, store))
    assert store.held() == 0


def test_reranking_is_off_and_never_changes_the_set() -> None:
    texts = ["nothing here", "", "move the lamp", "lamp", "last"]
    off = rerank(None, "move lamp", texts, **CALLER)
    assert off.order == (0, 1, 2, 3, 4) and off.identity is None and off.unscored == 5
    on = rerank(OverlapScorer(), "move lamp", texts, top=4, **CALLER)
    assert on.order == (2, 3, 0, 1, 4) and on.unscored == 2 and on.identity is not None
    assert sorted(on.order) == [0, 1, 2, 3, 4]
    with pytest.raises(Refusal, match="LIMIT_REFUSED"):
        rerank(OverlapScorer(), "a", texts, top=51, **CALLER)
    with pytest.raises(Refusal, match="QUESTION_EMPTY"):
        rerank(OverlapScorer(), " ", texts, **CALLER)


def test_a_scorer_is_not_believed(monkeypatch: pytest.MonkeyPatch) -> None:
    for values, code in ((np.array([np.nan], np.float32), "NOT_FINITE"), (np.ones(2, np.float32), "SHAPE_REFUSED"), (np.ones(1), "SHAPE_REFUSED")):
        monkeypatch.setattr(OverlapScorer, "score", lambda *_, v=values: v)
        with pytest.raises(Refusal, match=code):
            rerank(OverlapScorer(), "a", ["b"], **CALLER)
