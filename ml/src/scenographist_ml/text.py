"""Text from outside, shown as a person would see it."""

import re
import unicodedata


def visible(text: str) -> str:
    """What a person would see: no control, format or private characters, one space between words."""
    kept = "".join(" " if unicodedata.category(c) in ("Cc", "Cf", "Co", "Cs") else c for c in unicodedata.normalize("NFC", text))
    return re.sub(r"\s+", " ", kept).strip()[:200]
