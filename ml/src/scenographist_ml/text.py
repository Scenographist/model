"""Text from outside, shown as a person would see it."""

import re
import unicodedata

#: Drawn as nothing, though Unicode counts them as marks, letters or separators.
_BLANK = re.compile("[\u034f\u115f\u1160\u17b4\u17b5\u180b-\u180f\u2028\u2029\u2800\u3164\ufe00-\ufe0f\uffa0\U000e0000-\U000e0fff]")


def plain(text: str) -> str:
    """No control, format, private or blank characters. They could show a reader something else than what is there."""
    return "".join(" " if unicodedata.category(c) in ("Cc", "Cf", "Co", "Cs") else c for c in _BLANK.sub(" ", unicodedata.normalize("NFC", text)))


def visible(text: str) -> str:
    """One line of at most 200 characters."""
    return re.sub(r"\s+", " ", plain(text)).strip()[:200]
