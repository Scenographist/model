"""Where a text recognizer would connect, and the checks that its answer has to pass. None is admitted.

A recognized word is a guess about a picture. It may name a line. It never sets a scale until a person has read
the same: `measure` says `unconfirmed-text` instead of giving a length.
"""

import math
import re
from collections.abc import Sequence
from dataclasses import dataclass
from typing import Any, Literal, Protocol

import numpy as np
from numpy.typing import NDArray

from ..errors import Refusal, need
from ..text import visible

MAX_WORDS = 2000
MAX_TEXT = 200


@dataclass(frozen=True, slots=True)
class Word:
    text: str
    #: Left, top, right, bottom, in pixels of the image that was given.
    box: tuple[float, float, float, float]
    #: What the recognizer says about itself. It is kept, and nothing is decided by it.
    confidence: float


class TextReader(Protocol):
    """Runs on this machine, on pixels that the isolated decoder made. It gets no path, name or purpose of the file."""

    name: str
    sha256: str
    kind: Literal["fixture", "model"]

    def read(self, pixels: NDArray[np.uint8]) -> Sequence[Word]: ...


def load_reader(model_sha256: str) -> TextReader:
    raise Refusal("MODEL_BLOCKED", f"no text recognizer is admitted, so {model_sha256[:12]} is not opened")


def with_words(reading: dict[str, Any], words: Sequence[Word], reader: TextReader) -> dict[str, Any]:
    """Adds recognized words to what the decoder saw. One word that can't be true refuses all of them."""
    need(re.fullmatch(r"[0-9a-f]{64}", reader.sha256) and reader.kind in ("fixture", "model"), "OCR_REFUSED", "a reader without an identity")
    need(len(words) <= MAX_WORDS, "OCR_REFUSED", "too many words")
    width, height = float(reading["width"]), float(reading["height"])
    marks = []
    for w in words:
        left, top, right, bottom = w.box
        need(all(math.isfinite(v) for v in (*w.box, w.confidence)) and 0 <= w.confidence <= 1, "OCR_REFUSED", "a word without a place")
        need(0 <= left < right <= width and 0 <= top < bottom <= height, "OCR_REFUSED", "a word outside of the image")
        need(isinstance(w.text, str) and len(w.text) <= MAX_TEXT, "OCR_REFUSED", "a word that is too long")
        if visible(w.text):
            marks.append({"kind": "text", "points": [((left + right) / 2, (top + bottom) / 2)], "text": w.text, "readBy": reader.sha256})
    return {**reading, "marks": [*reading["marks"], *marks]}
