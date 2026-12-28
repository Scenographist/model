"""The numbers of every list in a file without a name, so that an epoch needs neither the text nor the memory.

Making the features of a list takes a thousand times longer than reading them back. The file is made by this process,
has no name in any folder and is gone with it, also after a kill. Only where each list starts stays in memory.
"""

import tempfile
from array import array
from collections.abc import Callable, Iterable, Sequence
from typing import Self

import torch
from torch import Tensor

from ..data.features import CANDIDATE_FEATURES, SCENE_FEATURES
from ..errors import need
from .batch import MAX_BATCH, Batch

MAX_SPOOL_BYTES = 8 * 1024 * 1024 * 1024
_SCENE, _EACH = len(SCENE_FEATURES), len(CANDIDATE_FEATURES)
_FLOAT = 4


class Spool:
    """Lists in the order in which they came. `guard` is asked before every read."""

    def __init__(self, guard: Callable[[], None]) -> None:
        self.guard = guard
        self._file = tempfile.TemporaryFile("w+b", buffering=1024 * 1024)
        self._at, self._places = array("Q", [0]), array("H")

    def add(self, one: Batch) -> None:
        """One list, as `labelled` made it."""
        lists, places = one.mask.shape
        need(lists == 1 and one.scene.dtype == one.candidates.dtype == torch.float32, "BATCH_REFUSED", "one list of single precision")
        raw = [one.scene.numpy().tobytes(), one.candidates.numpy().tobytes(), one.mask.numpy().tobytes()]
        raw.append(one.grades.to(torch.uint8).numpy().tobytes())
        size = sum(map(len, raw))
        need(self._at[-1] + size <= MAX_SPOOL_BYTES, "DATASET_TOO_LARGE", "the numbers need too much room on the disk")
        self._file.writelines(raw)
        self._at.append(self._at[-1] + size)
        self._places.append(places)

    def __len__(self) -> int:
        return len(self._places)

    @property
    def index_bytes(self) -> int:
        """What stays in memory for all lists together."""
        return self._at.itemsize * len(self._at) + self._places.itemsize * len(self._places)

    @property
    def disk_bytes(self) -> int:
        return self._at[-1]

    def read(self, which: Sequence[int]) -> Batch:
        """The same tensors as `labelled` gives for these lists together."""
        need(0 < len(which) <= MAX_BATCH and all(0 <= i < len(self) for i in which), "BATCH_REFUSED", f"1 to {MAX_BATCH} lists that are here")
        self.guard()
        width = max(self._places[i] for i in which)
        scene, each = torch.zeros(len(which), _SCENE), torch.zeros(len(which), width, _EACH)
        mask, grades = torch.zeros(len(which), width, dtype=torch.bool), torch.zeros(len(which), width, dtype=torch.int64)
        for row, i in enumerate(which):
            self._file.seek(self._at[i])
            raw, n = bytearray(self._file.read(self._at[i + 1] - self._at[i])), self._places[i]
            need(len(raw) == self._at[i + 1] - self._at[i], "DATASET_CHANGED", "the file with the numbers was cut short")
            one, two, three = _FLOAT * _SCENE, _FLOAT * (_SCENE + n * _EACH), _FLOAT * (_SCENE + n * _EACH) + n
            scene[row] = _numbers(raw[:one])
            each[row, :n] = _numbers(raw[one:two]).reshape(n, _EACH)
            mask[row, :n] = torch.frombuffer(raw[two:three], dtype=torch.bool)
            grades[row, :n] = torch.frombuffer(raw[three:], dtype=torch.uint8).to(torch.int64)
        return Batch(scene, each, mask, grades)

    def fill(self, lists: Iterable[Batch]) -> Self:
        for one in lists:
            self.add(one)
        return self

    def close(self) -> None:
        self._file.close()

    def __enter__(self) -> Self:
        return self

    def __exit__(self, *_: object) -> None:
        self.close()


def _numbers(raw: bytearray) -> Tensor:
    return torch.frombuffer(raw, dtype=torch.float32)
