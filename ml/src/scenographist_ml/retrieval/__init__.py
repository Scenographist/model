"""Vectors and pair scores for cleared text (#229).

`embed` has the baseline and the contract, `bert` the real encoder, `batch` the
limits and the cache, `rerank` the optional cross-encoder. Importing this loads
no tensor library but NumPy, and nothing here can download anything.
"""

from .batch import BatchLimits, Embedded, EmbeddingEngine, Vectors, embed_texts
from .embed import Encoder, EncoderIdentity, HashEncoder
from .rerank import CrossEncoder, OverlapScorer, Reranked, rerank

__all__ = [
    "BatchLimits",
    "CrossEncoder",
    "Embedded",
    "EmbeddingEngine",
    "Encoder",
    "EncoderIdentity",
    "HashEncoder",
    "OverlapScorer",
    "Reranked",
    "Vectors",
    "embed_texts",
    "rerank",
]
