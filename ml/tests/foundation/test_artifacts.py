import io
import json
import os
import pickle
from pathlib import Path
from typing import Any

import pytest
import torch
from safetensors.torch import save

from scenographist_ml.canonical import sha256_hex
from scenographist_ml.errors import Refusal
from scenographist_ml.runtime.artifacts import from_bytes, read_file, shapes_of, to_bytes, write_new

TENSORS = {"b": torch.tensor([1.5, -2.0]), "a": torch.arange(6, dtype=torch.float64).reshape(2, 3)}


def refused(code: str) -> Any:
    return pytest.raises(Refusal, match=f"^{code}:")


def load(data: bytes, shapes: Any = None) -> dict[str, torch.Tensor]:
    return from_bytes(data, sha256_hex(data), shapes or shapes_of(TENSORS))


def test_equal_tensors_give_equal_bytes() -> None:
    data = to_bytes(TENSORS)
    assert data == to_bytes(dict(reversed(TENSORS.items())))
    back = load(data)
    assert all(torch.equal(back[k], v) and back[k].dtype == v.dtype for k, v in TENSORS.items())
    # A part of a larger tensor is written alone, without the rest of its memory.
    assert to_bytes({"a": torch.arange(100.0)[2:4]}) == to_bytes({"a": torch.tensor([2.0, 3.0])})


class Harmful:
    def __reduce__(self) -> tuple[Any, tuple[str]]:
        return (os.mkdir, ("harm-was-done",))


def test_a_pickle_is_never_opened(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.chdir(tmp_path)
    whole = io.BytesIO()
    torch.save({"w": Harmful()}, whole)
    for data in (pickle.dumps(Harmful()), whole.getvalue(), b"", b"\x00" * 64, (2**63).to_bytes(8, "little") + b"{}"):
        with refused("ARTIFACT_FORMAT_REFUSED"):
            load(data)
    assert not list(tmp_path.iterdir())


def test_a_file_that_is_not_what_its_manifest_says() -> None:
    data = to_bytes(TENSORS)
    with refused("ARTIFACT_DIGEST_MISMATCH"):
        from_bytes(data[:-1] + b"\x01", sha256_hex(data), shapes_of(TENSORS))
    with refused("ARTIFACT_SHAPE_MISMATCH"):
        load(data, {"a": ("F64", (3, 2)), "b": ("F32", (2,))})
    with refused("ARTIFACT_SHAPE_MISMATCH"):
        load(data, {"b": ("F32", (2,))})
    with refused("ARTIFACT_FORMAT_REFUSED"):
        load(save(TENSORS, metadata={"note": "approved"}))
    bad = json.dumps({"b": {"dtype": "F32", "shape": [1], "data_offsets": [0, 4]}}).encode()
    nan = len(bad).to_bytes(8, "little") + bad + b"\x00\x00\xc0\x7f"
    with refused("NOT_FINITE"):
        load(nan, {"b": ("F32", (1,))})
    with refused("NOT_FINITE"):
        to_bytes({"a": torch.tensor([float("nan")])})
    with refused("DTYPE_REFUSED"):
        to_bytes({"a": torch.zeros(1, dtype=torch.complex64)})


def test_files(tmp_path: Path) -> None:
    digest = write_new(tmp_path / "w", b"one")
    assert digest == sha256_hex(b"one") and read_file(tmp_path, "w") == b"one"
    with refused("ARTIFACT_EXISTS"):
        write_new(tmp_path / "w", b"two")
    assert [p.name for p in tmp_path.iterdir()] == ["w"]
    (tmp_path / "link").symlink_to(tmp_path / "w")
    os.mkfifo(tmp_path / "pipe")
    for name, code in (
        ("link", "ARTIFACT_UNREADABLE"),
        ("none", "ARTIFACT_UNREADABLE"),
        ("pipe", "PATH_REFUSED"),
        ("../w", "PATH_REFUSED"),
        ("..", "PATH_REFUSED"),
    ):
        with refused(code):
            read_file(tmp_path, name)
    with refused("ARTIFACT_TOO_LARGE"):
        read_file(tmp_path, "w", 2)
