"""BERT's word pieces, for a `vocab.txt` that came with an admitted model."""

import unicodedata
from typing import Final

from ..errors import Refusal, need

LONGEST_WORD: Final = 100
MAX_VOCABULARY: Final = 300_000


def _punctuation(c: str) -> bool:
    # BERT also counts the ASCII signs that Unicode calls symbols, such as $ and +.
    return 33 <= ord(c) <= 47 or 58 <= ord(c) <= 64 or 91 <= ord(c) <= 96 or 123 <= ord(c) <= 126 or unicodedata.category(c).startswith("P")


def _ideograph(c: str) -> bool:
    n = ord(c)
    return 0x4E00 <= n <= 0x9FFF or 0x3400 <= n <= 0x4DBF or 0x20000 <= n <= 0x2CEAF or 0xF900 <= n <= 0xFAFF or 0x2F800 <= n <= 0x2FA1F


class WordPiece:
    def __init__(self, vocabulary: bytes, *, lower: bool = True) -> None:
        try:
            words = vocabulary.decode("utf-8").split("\n")
        except UnicodeDecodeError as error:
            raise Refusal("TOKENIZER_REFUSED", "the vocabulary is not UTF-8") from error
        if words and words[-1] == "":
            words.pop()
        words = [w.removesuffix("\r") for w in words]
        need(
            5 <= len(words) <= MAX_VOCABULARY and len(set(words)) == len(words),
            "TOKENIZER_REFUSED",
            "the vocabulary has a wrong size or a word twice",
        )
        self._ids = {w: i for i, w in enumerate(words)}
        need(all(t in self._ids for t in ("[PAD]", "[UNK]", "[CLS]", "[SEP]")), "TOKENIZER_REFUSED", "a special token is missing")
        self.size, self.pad = len(words), self._ids["[PAD]"]
        self._unknown, self.cls, self.sep = self._ids["[UNK]"], self._ids["[CLS]"], self._ids["[SEP]"]
        self._lower = lower
        self._known: dict[str, list[int]] = {}

    def _words(self, text: str) -> list[str]:
        out, word = list[str](), list[str]()

        def end() -> None:
            if word:
                out.append("".join(word))
                word.clear()

        for c in text:
            if c in "\t\n\r" or unicodedata.category(c) == "Zs":
                end()
            elif c in "\0\ufffd" or unicodedata.category(c) in ("Cc", "Cf", "Cn", "Co", "Cs"):
                continue
            elif _ideograph(c):
                end()
                out.append(c)
            else:
                word.append(c)
        end()
        return out

    def _pieces(self, word: str) -> list[int]:
        if len(word) > LONGEST_WORD:
            return [self._unknown]
        out, start = list[int](), 0
        while start < len(word):
            for end in range(len(word), start, -1):
                piece = self._ids.get(word[start:end] if start == 0 else f"##{word[start:end]}")
                if piece is not None:
                    out.append(piece)
                    start = end
                    break
            else:
                return [self._unknown]
        return out

    def pieces(self, text: str) -> list[int]:
        """Without the special tokens. Text that spells `[SEP]` stays text."""
        out = list[int]()
        for whole in self._words(text):
            word = whole
            if self._lower:
                word = "".join(c for c in unicodedata.normalize("NFD", whole.lower()) if unicodedata.category(c) != "Mn")
            part = ""
            for c in f"{word} ":
                if c != " " and not _punctuation(c):
                    part += c
                    continue
                for piece in (part, c.strip()):
                    if piece:
                        if piece not in self._known:
                            if len(self._known) >= 65_536:
                                self._known.clear()
                            self._known[piece] = self._pieces(piece)
                        out.extend(self._known[piece])
                part = ""
        return out
