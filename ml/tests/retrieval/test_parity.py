"""A new version of the tokenizer library may cut text differently. Then every stored vector is wrong, so this has to fail."""

from .parity import EACH, corpus, digests, tokens

FROZEN = {
    "plain": "09e2311896c789e2",
    "combining marks": "5efc3feb232f0848",
    "composed": "5efc3feb232f0848",
    "languages": "91f016ba993b9cb8",
    "punctuation": "7a3f52b860adec40",
    "invisible": "7843328221dde434",
    "long words": "1a7f2b40f508a519",
    "newer characters": "eca4abb8d7a87776",
}


def test_every_kind_of_text_gets_the_frozen_tokens() -> None:
    texts = corpus()
    assert all(len(set(t)) == EACH for t in texts.values())
    build, found = tokens(texts)
    assert (build, digests(found)) == ("tokenizers 0.23.3", FROZEN)
    # An accent written as a character of its own is the same text.
    assert found["combining marks"] == found["composed"]


def test_characters_no_rule_knows_are_kept_as_unknown_and_never_dropped() -> None:
    _, found = tokens(corpus())
    assert all(one for texts in found.values() for one in texts)
    # A word of more than 100 letters is one unknown token.
    assert any(1 in one for one in found["long words"]) and any(1 not in one for one in found["long words"])
