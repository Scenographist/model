"""The same made-up texts for every version of the tokenizer, by kind: `python -m tests.retrieval.parity [other.json]`.

It prints a digest of all token numbers for each kind. With a file from another
installation it also counts the texts that got other tokens. The vocabulary has every
character of the texts, so a difference can't hide behind an unknown word.
"""

import hashlib
import json
import random
import sys
import unicodedata
from pathlib import Path

from scenographist_ml.retrieval.wordpiece import WordPiece

EACH = 250
_LATIN = "abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ"
_ACCENTS = "\u0300\u0301\u0302\u0303\u0308\u030a\u0327\u0328"


def corpus() -> dict[str, list[str]]:
    """Fixed by the seed. Characters come from written ranges and not from Python's tables, which change."""
    rng = random.Random(229)  # noqa: S311

    def text(pool: str, least: int = 1, most: int = 9) -> str:
        return " ".join("".join(rng.choice(pool) for _ in range(rng.randint(least, most))) for _ in range(rng.randint(2, 8)))

    def span(*ranges: tuple[int, int]) -> str:
        return "".join(chr(c) for a, b in ranges for c in range(a, b))

    marked = [" ".join("".join(c + rng.choice(_ACCENTS) * rng.randint(0, 2) for c in w) for w in text(_LATIN).split()) for _ in range(EACH)]
    languages = [
        span((0x3B1, 0x3CA)),
        span((0x430, 0x450)),
        span((0x5D0, 0x5EB)),
        span((0x627, 0x64B)),
        span((0x905, 0x93A), (0x93E, 0x94E)),
        span((0x4E00, 0x4E80)),
        span((0x3041, 0x3097)),
        span((0xAC00, 0xAC80)),
        span((0xE01, 0xE3B)),
    ]
    between = "\u00a0\u00ad\u200b\u200c\u200d\u200e\u2009\u2028\u202f\u2060\u3000\ufeff\ufe0f\t\r\n"
    return {
        "plain": [text(_LATIN + "0123456789") for _ in range(EACH)],
        "combining marks": marked,
        "composed": [unicodedata.normalize("NFC", t) for t in marked],
        "languages": [text(rng.choice(languages)) for _ in range(EACH)],
        "punctuation": [
            text(_LATIN[:8] + span((0x21, 0x30), (0x3A, 0x41), (0x5B, 0x61), (0x7B, 0x7F), (0x2010, 0x2028), (0x3001, 0x3012))) for _ in range(EACH)
        ],
        "invisible": ["".join(rng.choice(_LATIN) + (rng.choice(between) if rng.random() < 0.4 else "") for _ in range(24)) for _ in range(EACH)],
        "long words": [text(_LATIN[:26], 95, 105) for _ in range(EACH)],
        "newer characters": [
            text(span((0x1F900, 0x1FA00), (0x10D00, 0x10D28), (0x1E900, 0x1E944), (0x16E40, 0x16E9B), (0xA7C0, 0xA7DD))) for _ in range(EACH)
        ],
    }


def tokens(texts: dict[str, list[str]]) -> tuple[str, dict[str, list[list[int]]]]:
    seen = {
        c
        for t in (x for one in texts.values() for x in one)
        for form in (t, t.lower(), unicodedata.normalize("NFD", t.lower()))
        for c in form
        if not c.isspace()
    }
    words = ["[PAD]", "[UNK]", "[CLS]", "[SEP]", *sorted(seen), *(f"##{c}" for c in sorted(seen))]
    pieces = WordPiece({w: i for i, w in enumerate(words)})
    return pieces.build, {kind: [pieces.pieces(t) for t in one] for kind, one in texts.items()}


def digests(found: dict[str, list[list[int]]]) -> dict[str, str]:
    return {k: hashlib.sha256(json.dumps(v, separators=(",", ":")).encode()).hexdigest()[:16] for k, v in found.items()}


if __name__ == "__main__":
    build, found = tokens(corpus())
    print(build, json.dumps(digests(found), indent=1))
    if len(sys.argv) > 2:
        Path(sys.argv[2]).write_text(json.dumps(found))
    elif len(sys.argv) > 1:
        other = json.loads(Path(sys.argv[1]).read_text())
        print({k: sum(a != b for a, b in zip(v, other[k], strict=True)) for k, v in found.items()}, "of", EACH)
