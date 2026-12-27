"""Strict JSON in, canonical JSON out.

The canonical text is byte for byte what the product's `canonical()` writes, so
that a digest made here equals one made there. JavaScript prints numbers in its
own way (`2` for 2.0, `1e-7`, `1e+21`), hence `js_number`.
"""

import hashlib
import json
import math
from collections.abc import Mapping, Sequence
from typing import Any

from .errors import Refusal, need

type Json = None | bool | int | float | str | Sequence["Json"] | Mapping[str, "Json"]

MAX_JSON_BYTES = 2 * 1024 * 1024
MAX_DEPTH = 64
MAX_SAFE_INTEGER = 2**53 - 1


def js_number(value: int | float) -> str:
    """`JSON.stringify` of a number. Refuses what JavaScript would write as null."""
    if isinstance(value, int):
        need(abs(value) <= MAX_SAFE_INTEGER, "NUMBER_NOT_EXACT", "an integer is larger than JavaScript can hold")
        return str(value)
    need(math.isfinite(value), "NUMBER_NOT_FINITE", "JSON has no NaN or infinity")
    if value == 0:
        return "0"
    # repr gives the shortest digits that read back, as JavaScript does. Only the layout differs.
    mantissa, _, exponent = repr(abs(value)).partition("e")
    whole, _, fraction = mantissa.partition(".")
    digits = (whole + fraction).lstrip("0")
    point = len(whole) + int(exponent or 0) - (len(whole + fraction) - len(digits))
    digits = digits.rstrip("0")
    n = len(digits)
    if n <= point <= 21:
        text = digits + "0" * (point - n)
    elif 0 < point <= 21:
        text = f"{digits[:point]}.{digits[point:]}"
    elif -6 < point <= 0:
        text = "0." + "0" * -point + digits
    else:
        e = point - 1
        text = digits[0] + (f".{digits[1:]}" if n > 1 else "") + ("e+" if e >= 0 else "e-") + str(abs(e))
    return f"-{text}" if value < 0 else text


def canonical(value: Json) -> str:
    if value is None or isinstance(value, bool | str):
        return json.dumps(value, ensure_ascii=False)
    if isinstance(value, int | float):
        return js_number(value)
    if isinstance(value, Mapping):
        # JavaScript sorts by UTF-16 code unit.
        keys = sorted(value, key=lambda k: k.encode("utf-16-be", "surrogatepass"))
        return "{" + ",".join(f"{canonical(k)}:{canonical(value[k])}" for k in keys) + "}"
    return "[" + ",".join(canonical(v) for v in value) + "]"


def sha256_hex(data: str | bytes) -> str:
    return hashlib.sha256(data.encode() if isinstance(data, str) else data).hexdigest()


def digest_of(value: Json) -> str:
    return sha256_hex(canonical(value))


def _object(pairs: list[tuple[str, Any]]) -> dict[str, Any]:
    out = dict(pairs)
    need(len(out) == len(pairs), "JSON_REFUSED", "a key appears twice")
    return out


def _constant(name: str) -> None:
    raise Refusal("JSON_REFUSED", f"{name} is not JSON")


def _finite(text: str) -> float:
    value = float(text)
    need(math.isfinite(value), "JSON_REFUSED", "a number is too large")
    return value


def parse_json(text: str | bytes, max_bytes: int = MAX_JSON_BYTES) -> Any:
    """Reads JSON from outside: bounded, no repeated keys, no NaN, no deep nesting."""
    raw = text.encode("utf-8", "surrogatepass") if isinstance(text, str) else text
    need(len(raw) <= max_bytes, "JSON_REFUSED", f"over {max_bytes} bytes")
    depth = deepest = 0
    quoted = escaped = False
    for byte in raw:
        if quoted:
            if escaped:
                escaped = False
            elif byte == 0x5C:
                escaped = True
            elif byte == 0x22:
                quoted = False
        elif byte == 0x22:
            quoted = True
        elif byte in b"[{":
            depth += 1
            deepest = max(deepest, depth)
        elif byte in b"]}":
            depth -= 1
    need(deepest <= MAX_DEPTH, "JSON_REFUSED", f"nested deeper than {MAX_DEPTH}")
    try:
        return json.loads(raw.decode("utf-8"), object_pairs_hook=_object, parse_constant=_constant, parse_float=_finite)
    except ValueError as error:
        raise Refusal("JSON_REFUSED", "not strict JSON in UTF-8") from error
