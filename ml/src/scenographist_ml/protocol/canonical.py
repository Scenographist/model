"""One JSON text per value, equal to ``canonicalJson`` in ``src/core/json-schema.ts``.

Python differs from ECMAScript in three places that matter: it sorts keys by code
point and not by UTF-16 unit, it writes ``1.0`` and ``1e-07``, and it keeps
integers of any size.
"""

from __future__ import annotations

import json
import math
from decimal import Decimal
from typing import Any

MAX_SAFE_INTEGER = 2**53 - 1
MAX_DEPTH = 32


class ProtocolError(Exception):
    """An expected refusal. ``code`` is one of the codes in the contract."""

    def __init__(self, code: str, message: str) -> None:
        super().__init__(f"{code}: {message}")
        self.code = code
        self.message = message


def _malformed(why: str) -> ProtocolError:
    return ProtocolError("MALFORMED_JSON", why)


def number_text(value: int | float) -> str:
    """The text ECMAScript gives this number."""
    if isinstance(value, int) and abs(value) <= MAX_SAFE_INTEGER:
        return str(value)
    number = float(value)
    if not math.isfinite(number):
        raise _malformed("a number must be finite")
    if number == 0:
        return "0"
    # repr() gives the shortest digits that read back, as ECMAScript does.
    sign, digit_tuple, raw_exponent = Decimal(repr(number)).as_tuple()
    assert isinstance(raw_exponent, int)
    digits = "".join(map(str, digit_tuple)).rstrip("0")
    exponent = raw_exponent + len(digit_tuple) - len(digits)
    count, point = len(digits), len(digits) + exponent
    if count <= point <= 21:
        text = digits + "0" * (point - count)
    elif 0 < point <= 21:
        text = f"{digits[:point]}.{digits[point:]}"
    elif -6 < point <= 0:
        text = f"0.{'0' * -point}{digits}"
    else:
        mantissa = digits if count == 1 else f"{digits[0]}.{digits[1:]}"
        text = f"{mantissa}e{'+' if point > 0 else '-'}{abs(point - 1)}"
    return f"-{text}" if sign else text


def _string(value: str) -> str:
    try:
        value.encode("utf-8")
    except UnicodeEncodeError:
        raise _malformed("a text holds half of a surrogate pair") from None
    return json.dumps(value, ensure_ascii=False)


def _utf16(key: str) -> bytes:
    return key.encode("utf-16-be", "surrogatepass")


def canonical(value: Any) -> str:
    """JSON text with sorted keys, no spaces and ECMAScript numbers."""
    if value is None:
        return "null"
    if isinstance(value, bool):
        return "true" if value else "false"
    if isinstance(value, str):
        return _string(value)
    if isinstance(value, (int, float)):
        return number_text(value)
    if isinstance(value, (list, tuple)):
        return "[" + ",".join(map(canonical, value)) + "]"
    if isinstance(value, dict):
        if not all(isinstance(key, str) for key in value):
            raise _malformed("an object key must be a text")
        return "{" + ",".join(f"{_string(k)}:{canonical(value[k])}" for k in sorted(value, key=_utf16)) + "}"
    raise _malformed("not a JSON value")


def _depth(text: str) -> None:
    depth, inside, skip = 0, False, False
    for char in text:
        if skip:
            skip = False
        elif inside:
            if char == "\\":
                skip = True
            elif char == '"':
                inside = False
        elif char == '"':
            inside = True
        elif char in "[{":
            depth += 1
            if depth > MAX_DEPTH:
                raise _malformed(f"nested deeper than {MAX_DEPTH}")
        elif char in "]}":
            depth -= 1


def _number(text: str) -> float:
    value = float(text)
    if abs(value) > MAX_SAFE_INTEGER:
        raise _malformed("a number is too large to hold exactly")
    return value


def _integer(text: str) -> int:
    # Checked by length first: int() is slow on, and refuses, very long texts.
    if len(text) > 17 or abs(int(text)) > MAX_SAFE_INTEGER:
        raise _malformed("a number is too large to hold exactly")
    return int(text)


def _constant(text: str) -> float:
    raise _malformed(f"{text} is not JSON")


def _pairs(pairs: list[tuple[str, Any]]) -> dict[str, Any]:
    result = dict(pairs)
    if len(result) != len(pairs):
        raise _malformed("an object repeats a key")
    return result


def _well_formed(value: Any) -> None:
    if isinstance(value, str):
        _string(value)
    elif isinstance(value, list):
        for item in value:
            _well_formed(item)
    elif isinstance(value, dict):
        for key, item in value.items():
            _string(key)
            _well_formed(item)


def parse_json(text: str) -> Any:
    """Strict JSON: no repeated key, large number, deep nesting or lone surrogate."""
    _depth(text)
    try:
        value = json.loads(
            text,
            parse_float=_number,
            parse_int=_integer,
            parse_constant=_constant,
            object_pairs_hook=_pairs,
        )
    except ValueError:
        raise _malformed("not valid JSON") from None
    _well_formed(value)
    return value
