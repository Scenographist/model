"""The closed control documents and the rules a schema cannot say."""

from __future__ import annotations

import json
import re
from collections.abc import Sequence
from importlib import resources
from typing import Any, Final

from .canonical import ProtocolError, canonical, parse_json

CONTRACT_TEXT: Final[str] = resources.files(__package__).joinpath("protocol.v1.json").read_text("utf-8")
_CONTRACT: Final[dict[str, Any]] = json.loads(CONTRACT_TEXT)
PROTOCOL: Final[str] = _CONTRACT["protocol"]
LIMITS: Final[dict[str, int]] = _CONTRACT["limits"]
DTYPES: Final[dict[str, int]] = _CONTRACT["dtypes"]
KINDS: Final[tuple[str, ...]] = ("request", "response", "cancel", "ready")
ALIGN: Final = 64
_LARGEST: Final = 2**40

__all__ = ["ALIGN", "CONTRACT_TEXT", "DTYPES", "KINDS", "LIMITS", "PROTOCOL", "ProtocolError"]


def _is_type(value: Any, name: str) -> bool:
    if name == "null":
        return value is None
    if name == "boolean":
        return isinstance(value, bool)
    if name == "integer":
        return not isinstance(value, bool) and (isinstance(value, int) or (isinstance(value, float) and value.is_integer()))
    return isinstance(value, {"object": dict, "array": list, "string": str}[name])


def _problem(schema: dict[str, Any], value: Any, path: str) -> str | None:
    """The first problem, or None. Knows exactly the keywords that the contract uses."""
    if "oneOf" in schema:
        fits = sum(_problem(option, value, path) is None for option in schema["oneOf"])
        return None if fits == 1 else f"{path or '/'} fails oneOf"
    if "const" in schema and value != schema["const"]:
        return f"{path or '/'} fails const"
    if "enum" in schema and value not in schema["enum"]:
        return f"{path or '/'} fails enum"
    if "type" in schema and not _is_type(value, schema["type"]):
        return f"{path or '/'} fails type"
    if isinstance(value, str):
        pattern = schema.get("pattern")
        # In Python "$" also matches before a final line break; "\Z" does not.
        if pattern is not None and re.search(pattern.removesuffix("$") + r"\Z", value) is None:
            return f"{path} fails pattern"
        if not schema.get("minLength", 0) <= len(value) <= schema.get("maxLength", len(value)):
            return f"{path} fails length"
    elif isinstance(value, (int, float)) and not isinstance(value, bool):
        if not schema.get("minimum", value) <= value <= schema.get("maximum", value):
            return f"{path} fails range"
    elif isinstance(value, list):
        if not schema.get("minItems", 0) <= len(value) <= schema.get("maxItems", len(value)):
            return f"{path} fails items"
        for index, item in enumerate(value):
            if found := _problem(schema["items"], item, f"{path}/{index}"):
                return found
    elif isinstance(value, dict):
        properties = schema["properties"]
        if value.keys() != properties.keys():
            return f"{path or '/'} has a missing or unknown key"
        for key, item in value.items():
            if found := _problem(properties[key], item, f"{path}/{key}"):
                return found
    return None


def check_control(kind: str, value: Any) -> dict[str, Any]:
    if found := _problem(_CONTRACT["schemas"][kind], value, ""):
        raise ProtocolError("CONTRACT_VIOLATION", found)
    control: dict[str, Any] = value
    if kind == "ready" and any(d["available"] != (d["reason"] is None) for d in control["devices"]):
        raise ProtocolError("CONTRACT_VIOLATION", "a device gives a reason exactly when it is not available")
    return control


def read_control(kind: str, data: bytes) -> dict[str, Any]:
    try:
        text = data.decode("utf-8")
    except UnicodeDecodeError:
        raise ProtocolError("MALFORMED_JSON", "not UTF-8") from None
    value = parse_json(text)
    if canonical(value) != text:
        raise ProtocolError("NOT_CANONICAL", "the document is not in its one canonical form")
    return check_control(kind, value)


def padded(size: int) -> int:
    return -(-size // ALIGN) * ALIGN


def layout(dtype: str, shape: Sequence[int]) -> tuple[list[int], int] | None:
    """Row-major strides in bytes, and the size. None when it is too large."""
    strides: list[int] = []
    step = DTYPES[dtype]
    for size in reversed(shape):
        strides.insert(0, step)
        step *= size
        if step > _LARGEST:
            return None
    return strides, step


def check_buffers(buffers: Sequence[dict[str, Any]], payload_bytes: int) -> None:
    """The descriptors must describe exactly this payload: no gap, overlap or repeated name."""
    if len({b["name"] for b in buffers}) != len(buffers):
        raise ProtocolError("BUFFER_MISMATCH", "a buffer name is repeated")
    at = 0
    for b in buffers:
        if layout(b["dtype"], b["shape"]) != (b["strides"], b["byteLength"]):
            raise ProtocolError("BUFFER_MISMATCH", f"{b['name']}: shape, strides and length disagree")
        if b["offset"] != at:
            raise ProtocolError("BUFFER_MISMATCH", f"{b['name']}: wrong offset")
        at += padded(b["byteLength"])
    if at != payload_bytes:
        raise ProtocolError("BUFFER_MISMATCH", "the payload has another size")
