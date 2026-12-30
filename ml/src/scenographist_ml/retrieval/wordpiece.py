"""BERT's word pieces, for a `vocab.txt` or `tokenizer.json` that came with an admitted model.

The work is done by Hugging Face's `tokenizers`, which the published models were
built with. An earlier version of this file did it with Python's own Unicode
tables and gave other pieces for unusual characters. Nothing is fetched: the
library gets a vocabulary that was read and compared with its digest before.
"""

from collections.abc import Mapping
from typing import Any, Final

import tokenizers
from tokenizers.models import WordPiece as Model
from tokenizers.normalizers import BertNormalizer
from tokenizers.pre_tokenizers import BertPreTokenizer

from ..canonical import parse_json
from ..errors import Refusal, need

LONGEST_WORD: Final = 100
MAX_VOCABULARY: Final = 300_000
_SPECIAL: Final = ("[PAD]", "[UNK]", "[CLS]", "[SEP]")


def _refuse_unless(ok: bool, why: str) -> None:
    need(ok, "TOKENIZER_REFUSED", why)


def part_of(value: dict[str, Any], name: str) -> dict[str, Any]:
    found = value.get(name)
    if not isinstance(found, dict):
        raise Refusal("TOKENIZER_REFUSED", f"{name} is missing")
    return found


def _same(ids: Mapping[str, Any], token: dict[str, Any]) -> bool:
    return type(token.get("id")) is int and isinstance(token.get("content"), str) and ids.get(token["content"]) == token["id"]


class WordPiece:
    def __init__(self, ids: Mapping[str, int], *, lower: bool = True, strip_accents: bool | None = None, chinese: bool = True) -> None:
        _refuse_unless(
            5 <= len(ids) <= MAX_VOCABULARY and sorted(ids.values()) == list(range(len(ids))),
            "the vocabulary has a wrong size, a gap or a number twice",
        )
        _refuse_unless(all(t in ids for t in _SPECIAL), "a special token is missing")
        self.size, self.pad, self.cls, self.sep = len(ids), ids["[PAD]"], ids["[CLS]"], ids["[SEP]"]
        self._inner = tokenizers.Tokenizer(Model(vocab=dict(ids), unk_token="[UNK]", max_input_chars_per_word=LONGEST_WORD))  # noqa: S106
        self._inner.normalizer = BertNormalizer(clean_text=True, handle_chinese_chars=chinese, strip_accents=strip_accents, lowercase=lower)
        self._inner.pre_tokenizer = BertPreTokenizer()
        # Two versions of the library give different pieces for some characters, so a vector has to say which one it was.
        self.build = f"tokenizers {tokenizers.__version__}"

    @classmethod
    def read(cls, raw: bytes, *, json: bool = False) -> "WordPiece":
        return cls._json(raw) if json else cls._list(raw)

    @classmethod
    def _list(cls, raw: bytes) -> "WordPiece":
        """A `vocab.txt` doesn't say whether the model keeps capitals. The usual one doesn't."""
        try:
            words = raw.decode("utf-8").split("\n")
        except UnicodeDecodeError as error:
            raise Refusal("TOKENIZER_REFUSED", "the vocabulary is not UTF-8") from error
        if words and words[-1] == "":
            words.pop()
        words = [w.removesuffix("\r") for w in words]
        _refuse_unless(len(set(words)) == len(words), "the vocabulary has a word twice")
        capitals = any(w != w.lower() and not (w.startswith("[") and w.endswith("]")) for w in words)
        _refuse_unless(not capitals, "the vocabulary has capitals, so only a tokenizer.json says how to use it")
        return cls({w: i for i, w in enumerate(words)})

    @classmethod
    def _json(cls, raw: bytes) -> "WordPiece":
        """Only BERT's own arrangement. Whatever else the file asks for is refused and never left out in silence."""
        value = parse_json(raw)
        _refuse_unless(isinstance(value, dict), "not a tokenizer.json")
        _refuse_unless(
            value.get("padding") is None and value.get("truncation") is None, "padding and truncation must come from the embedding batch contract"
        )

        def part(name: str) -> dict[str, Any]:
            return part_of(value, name)

        model, normal = part("model"), part("normalizer")
        wanted = {"type": "WordPiece", "unk_token": "[UNK]", "continuing_subword_prefix": "##", "max_input_chars_per_word": LONGEST_WORD}
        _refuse_unless(all(model.get(k) == v for k, v in wanted.items()), "the model is not BERT's word pieces")
        flags = [normal.get(k) for k in ("lowercase", "handle_chinese_chars")]
        _refuse_unless(
            normal.get("type") == "BertNormalizer"
            and normal.get("clean_text") is True
            and all(isinstance(f, bool) for f in flags)
            and (normal.get("strip_accents") is None or isinstance(normal["strip_accents"], bool)),
            "the normalizer is not BERT's",
        )
        _refuse_unless(part("pre_tokenizer") == {"type": "BertPreTokenizer"}, "the text is parted in another way")
        ids = part_of(model, "vocab")
        _refuse_unless(all(type(i) is int for i in ids.values()), "the vocabulary is malformed")
        added = value.get("added_tokens")
        known = isinstance(added, list) and all(isinstance(t, dict) and t.get("special") is True and _same(ids, t) for t in added)
        _refuse_unless(known, "a token was added that is not one of the special ones")
        after = part("post_processor")
        around = {"[CLS]": ids.get("[CLS]"), "[SEP]": ids.get("[SEP]")}
        if after.get("type") == "BertProcessing":
            closed = after.get("cls") == ["[CLS]", around["[CLS]"]] and after.get("sep") == ["[SEP]", around["[SEP]"]]
        else:
            first = {"SpecialToken": {"id": "[CLS]", "type_id": 0}}
            special = {token: {"id": token, "ids": [idx], "tokens": [token]} for token, idx in around.items()}
            closed = (
                after.get("type") == "TemplateProcessing"
                and after.get("special_tokens") == special
                and after.get("single")
                == [
                    first,
                    {"Sequence": {"id": "A", "type_id": 0}},
                    {"SpecialToken": {"id": "[SEP]", "type_id": 0}},
                ]
            )
            pair = after.get("pair")
            closed = closed and pair == [
                *after["single"],
                {"Sequence": {"id": "B", "type_id": 1}},
                {"SpecialToken": {"id": "[SEP]", "type_id": 1}},
            ]
        _refuse_unless(closed, "the special tokens are placed in another way")
        return cls(ids, lower=normal["lowercase"], strip_accents=normal.get("strip_accents"), chinese=normal["handle_chinese_chars"])

    def pieces(self, text: str) -> list[int]:
        """Without the special tokens. Text that spells `[SEP]` stays text."""
        try:
            text.encode("utf-8")
        except UnicodeEncodeError as error:
            raise Refusal("TEXT_REFUSED", "half a character") from error
        return self._inner.encode(text, add_special_tokens=False).ids
