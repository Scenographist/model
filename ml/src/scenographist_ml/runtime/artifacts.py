"""Tensor files that can only hold tensors.

Weights are read as safetensors, which cannot carry code. Pickle, TorchScript and
everything else that could run something are refused by content, not by name. A
file is opened only with the digest and shapes that its manifest promised.
"""

import json
import os
import stat
from collections.abc import Mapping
from pathlib import Path
from typing import Any

import torch
from safetensors.torch import load, save
from torch import Tensor

from ..canonical import parse_json, sha256_hex
from ..errors import Refusal, need

MAX_ARTIFACT_BYTES = 64 * 1024 * 1024
MAX_HEADER_BYTES = 1024 * 1024
_TYPES = {"F32": torch.float32, "F64": torch.float64, "I64": torch.int64, "BOOL": torch.bool}
type Shapes = Mapping[str, tuple[str, tuple[int, ...]]]


def shapes_of(tensors: Mapping[str, Tensor]) -> dict[str, tuple[str, tuple[int, ...]]]:
    names = {v: k for k, v in _TYPES.items()}
    for name, t in tensors.items():
        need(t.dtype in names, "DTYPE_REFUSED", f"{name} is {t.dtype}")
    return {k: (names[t.dtype], tuple(t.shape)) for k, t in sorted(tensors.items())}


def to_bytes(tensors: Mapping[str, Tensor]) -> bytes:
    """Equal tensors give equal bytes: names are sorted and nothing about time or machine is written."""
    shapes_of(tensors)
    for name, t in tensors.items():
        need(not t.is_floating_point() or bool(torch.isfinite(t).all()), "NOT_FINITE", f"{name} is not finite")
    return save({k: tensors[k].detach().to("cpu").contiguous().clone() for k in sorted(tensors)})


def from_bytes(data: bytes, sha256: str, shapes: Shapes) -> dict[str, Tensor]:
    need(len(data) <= MAX_ARTIFACT_BYTES, "ARTIFACT_TOO_LARGE", f"over {MAX_ARTIFACT_BYTES} bytes")
    need(sha256_hex(data) == sha256, "ARTIFACT_DIGEST_MISMATCH", "the bytes are not the ones in the manifest")
    header = _header(data)
    found = {k: (v.get("dtype"), tuple(v.get("shape", ()))) for k, v in header.items()}
    need(found == dict(shapes), "ARTIFACT_SHAPE_MISMATCH", "names, types or shapes differ from the manifest")
    tensors = load(data)
    for name, t in tensors.items():
        need(not t.is_floating_point() or bool(torch.isfinite(t).all()), "NOT_FINITE", f"{name} is not finite")
    return tensors


def _header(data: bytes) -> dict[str, dict[str, Any]]:
    refused = Refusal("ARTIFACT_FORMAT_REFUSED", "not a plain safetensors file")
    size = int.from_bytes(data[:8], "little")
    # A pickle starts with 0x80 and a zip with PK: both read as an impossible header length.
    if len(data) < 10 or size > min(MAX_HEADER_BYTES, len(data) - 8) or data[8:9] != b"{":
        raise refused
    try:
        header = parse_json(data[8 : 8 + size].rstrip(b" "), MAX_HEADER_BYTES)
    except Refusal as error:
        raise refused from error
    # Free text in a header is not covered by the manifest, so there is none.
    if "__metadata__" in header or not all(isinstance(v, dict) for v in header.values()):
        raise refused
    return dict(header)


def write_new(path: Path, data: bytes) -> str:
    """Writes beside the target and renames, so that a stop halfway leaves no half file. Never overwrites."""
    need(not path.exists(), "ARTIFACT_EXISTS", f"{path.name} is already there")
    part = path.with_name(f".{path.name}.{os.getpid()}.part")
    try:
        with part.open("xb") as f:
            f.write(data)
            f.flush()
            os.fsync(f.fileno())
        os.link(part, path)
    finally:
        part.unlink(missing_ok=True)
    return sha256_hex(data)


def read_file(root: Path, name: str, max_bytes: int = MAX_ARTIFACT_BYTES) -> bytes:
    """One regular file directly inside `root`. No links, no parts of a path, no devices."""
    need(name == Path(name).name and name not in ("", ".", ".."), "PATH_REFUSED", "a plain file name is needed")
    try:
        fd = os.open(root / name, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK)
    except OSError as error:
        raise Refusal("ARTIFACT_UNREADABLE", f"{name} cannot be opened as a plain file") from error
    with os.fdopen(fd, "rb") as f:
        info = os.fstat(f.fileno())
        need(stat.S_ISREG(info.st_mode), "PATH_REFUSED", f"{name} is not a plain file")
        need(info.st_size <= max_bytes, "ARTIFACT_TOO_LARGE", f"{name} is over {max_bytes} bytes")
        data = f.read(max_bytes + 1)
    need(len(data) <= max_bytes, "ARTIFACT_TOO_LARGE", f"{name} grew while it was read")
    return data


def pretty(value: object) -> bytes:
    return (json.dumps(value, indent=1, sort_keys=True, ensure_ascii=False, allow_nan=False) + "\n").encode()
