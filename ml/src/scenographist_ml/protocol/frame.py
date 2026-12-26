"""Frames: a 64-byte header, one canonical JSON document, and dense buffers."""

from __future__ import annotations

import hashlib
import hmac
import struct
from collections.abc import Sequence
from dataclasses import dataclass
from typing import Any, Final, Protocol

from .canonical import canonical
from .contract import ALIGN, KINDS, LIMITS, ProtocolError, check_buffers, check_control, layout, padded, read_control

HEADER_BYTES: Final = 64
KEY_BYTES: Final = 32
_HEADER: Final = struct.Struct("<4sBBHIIQQ")


class Readable(Protocol):
    def read(self, size: int, /) -> bytes | None: ...


@dataclass(frozen=True, slots=True)
class Tensor:
    """A dense array, row-major and little-endian. ``numpy.frombuffer(t.data, "<f4")`` reads it without a copy."""

    name: str
    dtype: str
    shape: tuple[int, ...]
    data: bytes | memoryview


@dataclass(frozen=True, slots=True)
class Frame:
    kind: str
    control: dict[str, Any]
    control_sha256: str
    tensors: tuple[Tensor, ...]


def _mac(key: bytes, head: bytes, control: bytes) -> bytes:
    digest = hmac.new(key, head, hashlib.sha256)
    digest.update(control)
    return digest.digest()


def describe(tensors: Sequence[Tensor]) -> list[dict[str, Any]]:
    infos: list[dict[str, Any]] = []
    offset = 0
    for t in tensors:
        fit = layout(t.dtype, t.shape)
        size = memoryview(t.data).nbytes
        if fit is None or fit[1] != size:
            raise ProtocolError("BUFFER_MISMATCH", f"{t.name}: the shape does not fit the data")
        infos.append(
            {
                "name": t.name,
                "dtype": t.dtype,
                "shape": list(t.shape),
                "strides": fit[0],
                "byteOrder": "little",
                "offset": offset,
                "byteLength": size,
                "sha256": hashlib.sha256(t.data).hexdigest(),
            }
        )
        offset += padded(size)
    return infos


def encode_frame(control: dict[str, Any], tensors: Sequence[Tensor], key: bytes, sequence: int) -> list[bytes | memoryview]:
    """The parts to write, in order. Buffers are not copied."""
    check_control(control["kind"], control)
    infos = control.get("buffers", [])
    if len(infos) != len(tensors):
        raise ProtocolError("BUFFER_MISMATCH", "the document describes another number of buffers")
    sizes = [memoryview(t.data).nbytes for t in tensors]
    payload = sum(map(padded, sizes))
    check_buffers(infos, payload)
    data = canonical(control).encode("utf-8")
    if len(data) > LIMITS["controlBytes"] or payload > LIMITS["payloadBytes"]:
        raise ProtocolError("FRAME_TOO_LARGE", "the frame is over the limit")
    head = _HEADER.pack(b"SNC1", KINDS.index(control["kind"]) + 1, 0, 1, len(data), len(tensors), payload, sequence)
    parts: list[bytes | memoryview] = [head, _mac(key, head, data), data, bytes(padded(len(data)) - len(data))]
    for t, size in zip(tensors, sizes, strict=True):
        parts += [t.data, bytes(padded(size) - size)]
    return [p for p in parts if len(p)]


class FrameReader:
    """Reads whole, checked frames from a blocking stream. After an error the channel is finished."""

    def __init__(self, stream: Readable, key: bytes, max_payload_bytes: int | None = None) -> None:
        if len(key) != KEY_BYTES:
            raise ProtocolError("BAD_KEY", f"a key has {KEY_BYTES} bytes")
        self._stream = stream
        self._key = key
        self._max_payload = LIMITS["payloadBytes"] if max_payload_bytes is None else max_payload_bytes
        self._sequence = 0

    def _read(self, size: int, start: bool = False) -> bytes | None:
        chunks: list[bytes] = []
        left = size
        while left:
            chunk = self._stream.read(min(left, 1 << 20))
            if not chunk:
                if start and left == size:
                    return None
                raise ProtocolError("TRUNCATED_FRAME", "the input ended inside a frame")
            chunks.append(chunk)
            left -= len(chunk)
        return chunks[0] if len(chunks) == 1 else b"".join(chunks)

    def read(self) -> Frame | None:
        """The next frame, or None at the end of the input."""
        header = self._read(HEADER_BYTES, start=True)
        if header is None:
            return None
        magic, code, zero, version, size, count, payload, sequence = _HEADER.unpack(header[:32])
        if magic != b"SNC1":
            raise ProtocolError("BAD_MAGIC", "not a frame of this protocol")
        if version != 1:
            raise ProtocolError("UNSUPPORTED_VERSION", "only version 1 is known")
        if not 1 <= code <= len(KINDS) or zero or size == 0 or payload % ALIGN:
            raise ProtocolError("BAD_FRAME", "the header contradicts itself")
        if size > LIMITS["controlBytes"] or count > LIMITS["buffers"] or payload > self._max_payload:
            raise ProtocolError("FRAME_TOO_LARGE", "the frame is over the limit")
        block = self._read(padded(size)) or b""
        text = block[:size]
        if not hmac.compare_digest(_mac(self._key, header[:32], text), header[32:]):
            raise ProtocolError("MAC_MISMATCH", "the frame was not made with this key")
        if sequence != self._sequence + 1:
            raise ProtocolError("SEQUENCE_MISMATCH", "a frame was repeated, lost or moved")
        if any(block[size:]):
            raise ProtocolError("BAD_FRAME", "the padding is not zero")
        kind = KINDS[code - 1]
        control = read_control(kind, text)
        infos = control.get("buffers", [])
        if len(infos) != count:
            raise ProtocolError("BUFFER_MISMATCH", "the header counts another number of buffers")
        check_buffers(infos, payload)
        self._sequence += 1
        view = memoryview(self._read(payload) or b"").toreadonly()
        tensors: list[Tensor] = []
        for b in infos:
            start, end = b["offset"], b["offset"] + b["byteLength"]
            if any(view[end : start + padded(b["byteLength"])]):
                raise ProtocolError("BAD_FRAME", "the padding is not zero")
            data = view[start:end]
            if hashlib.sha256(data).hexdigest() != b["sha256"]:
                raise ProtocolError("BUFFER_DIGEST_MISMATCH", f"{b['name']} is not what was described")
            tensors.append(Tensor(b["name"], b["dtype"], tuple(b["shape"]), data))
        return Frame(kind, control, hashlib.sha256(text).hexdigest(), tuple(tensors))
