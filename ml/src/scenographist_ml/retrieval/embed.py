"""What an encoder is, and the baseline that needs no model."""

import re
import unicodedata
from collections import Counter
from collections.abc import Sequence
from dataclasses import asdict, dataclass
from hashlib import blake2b
from typing import Final, Literal, Protocol

import numpy as np
from numpy.typing import NDArray

from ..canonical import digest_of
from ..errors import need

type Floats = NDArray[np.float32]
type Dtype = Literal["float32", "float16"]


@dataclass(frozen=True, slots=True)
class EncoderIdentity:
    """Everything that decides a vector. Two encoders with one identity give one result."""

    evidence: Literal["computed", "fixture", "model"]
    """`computed`: arithmetic without a model. `fixture`: a network with made-up weights. `model`: trained weights."""
    name: str
    revision: str
    weights_sha256: str | None
    tokenizer_sha256: str | None
    config_sha256: str | None
    build: str
    """Library and version that computes."""
    dimension: int
    max_tokens: int
    pooling: str
    instruction: str
    """Text put in front of a query, which several models were trained with. Empty for documents."""

    @property
    def digest(self) -> str:
        return digest_of(asdict(self))


class Encoder(Protocol):
    @property
    def identity(self) -> EncoderIdentity: ...
    def allow(self, project: str, epoch: int, now_ms: int) -> None:
        """Refuses a caller that the encoder's permit doesn't cover now. Asked for every request and before every batch."""
        ...

    def tokenize(self, text: str, *, question: bool = False) -> list[int]:
        """All tokens, special ones included. Never cut: the caller decides what to do with a long text.

        Only a question gets the instruction in front.
        """
        ...

    def encode(self, rows: Sequence[Sequence[int]]) -> Floats:
        """One vector for each row, not normalized."""
        ...

    def working_bytes(self, rows: int, tokens: int) -> int:
        """An upper estimate of the memory for one batch, known before anything is taken."""
        ...


_PARTS: Final = re.compile(r"[^\W\d_]+|\d+")
_CAMEL: Final = re.compile(r"(?<=[a-z0-9])(?=[A-Z])|(?<=[A-Z])(?=[A-Z][a-z])")
_MASK: Final = 2**32 - 1


def _feature(text: str) -> int:
    return int.from_bytes(blake2b(text.encode("utf-8", "surrogatepass"), digest_size=5).digest(), "little")


class HashEncoder:
    """Signed feature hashing of words, their parts and letter trigrams.

    It knows spelling and no meaning. It is the floor that a trained model must
    beat before it's worth its memory.
    """

    def __init__(self, dimension: int = 512, max_tokens: int = 65_536) -> None:
        need(64 <= dimension <= 8192, "DIMENSION_REFUSED", "between 64 and 8192")
        self._identity = EncoderIdentity("computed", "sceno-hash", "1", None, None, None, f"numpy {np.__version__}", dimension, max_tokens, "sum", "")

    @property
    def identity(self) -> EncoderIdentity:
        return self._identity

    def allow(self, project: str, epoch: int, now_ms: int) -> None:
        """Arithmetic needs no permit."""

    def tokenize(self, text: str, *, question: bool = False) -> list[int]:
        out = list[int]()
        # Reuse repeated words only within this text. A process-wide cache retains private queries.
        words: dict[str, list[int]] = {}
        # Camel case is taken apart before the case goes.
        for word in _PARTS.findall(_CAMEL.sub(" ", unicodedata.normalize("NFKC", text))):
            low = word.casefold()
            if low not in words:
                parts = [_feature(f"w{low}")]
                if len(low) > 3:
                    padded = f"^{low}$"
                    parts.extend(_feature(f"t{padded[i : i + 3]}") for i in range(len(padded) - 2))
                words[low] = parts
            out.extend(words[low])
        return out

    def encode(self, rows: Sequence[Sequence[int]]) -> Floats:
        out = np.zeros((len(rows), self._identity.dimension), np.float32)
        for vector, row in zip(out, rows, strict=True):
            counts = Counter(row)
            features = np.fromiter(counts.keys(), np.uint64, len(counts))
            weights = 1 + np.log(np.fromiter(counts.values(), np.float32, len(counts)))
            # The lower 32 bits choose the place and one above them the sign, so that collisions cancel on average.
            sign = np.where((features >> np.uint64(32)) & np.uint64(1), 1.0, -1.0).astype(np.float32)
            np.add.at(vector, (features & np.uint64(_MASK)) % np.uint64(self._identity.dimension), sign * weights)
        return out

    def working_bytes(self, rows: int, tokens: int) -> int:
        return rows * (self._identity.dimension * 4 + tokens * 16)
