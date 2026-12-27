"""Text from outside, shown as a person would see it."""

import re
import unicodedata


def plain(text: str) -> str:
    """No control, format or private characters. They could show a reader something else than what is there."""
    return "".join(" " if unicodedata.category(c) in ("Cc", "Cf", "Co", "Cs") else c for c in unicodedata.normalize("NFC", text))


def visible(text: str) -> str:
    """One line of at most 200 characters."""
    return re.sub(r"\s+", " ", plain(text)).strip()[:200]
