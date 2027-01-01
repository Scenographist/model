"""Bounded wire primitives for the affect contract."""

import re
from collections.abc import Mapping, Sequence
from fractions import Fraction
from typing import Any

from ...canonical import MAX_SAFE_INTEGER
from ...errors import Refusal, need

ID = re.compile(r"[A-Za-z0-9][A-Za-z0-9._:-]{0,127}")
HEX = re.compile(r"[0-9a-f]{64}")
LOCALE = re.compile(r"[A-Za-z]{2,8}(?:-[A-Za-z0-9]{1,8}){0,6}")
MAX_BYTES = 64 * 1024


def fields(value: object, names: str) -> Mapping[str, Any]:
    if not isinstance(value, dict) or value.keys() != set(names.split()):
        raise Refusal("AFFECT_SHAPE", "missing or unfamiliar fields")
    return value


def text(value: object, limit: int = 300) -> str:
    if not isinstance(value, str) or not 1 <= len(value) <= limit or value != value.strip() or not value.isprintable():
        raise Refusal("AFFECT_SHAPE", "expected short printable text")
    return value


def token(value: object, pattern: re.Pattern[str] = ID) -> str:
    result = text(value)
    need(pattern.fullmatch(result) is not None, "AFFECT_SHAPE", "invalid identifier")
    return result


def choice(value: object, options: Sequence[str]) -> str:
    result = text(value, 80)
    need(result in options, "AFFECT_SHAPE", "unknown enumeration value")
    return result


def integer(value: object, least: int = 0) -> int:
    if type(value) is not int or not least <= value <= MAX_SAFE_INTEGER:
        raise Refusal("AFFECT_SHAPE", "expected a bounded whole number")
    return value


def items(value: object, least: int, most: int) -> list[Any]:
    if not isinstance(value, list) or not least <= len(value) <= most:
        raise Refusal("AFFECT_SHAPE", "unexpected number of entries")
    return value


def optional_digest(value: object) -> str | None:
    return None if value is None else token(value, HEX)


def fraction_text(value: Fraction | None) -> str | None:
    return None if value is None else str(value)
