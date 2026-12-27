"""Tasks and labels as padded tensors. A padded or forbidden place is masked, and a mask is never a score."""

from collections.abc import Sequence
from dataclasses import dataclass

import torch
from torch import Tensor

from ..data.features import CANDIDATE_FEATURES, SCENE_FEATURES, table
from ..data.schema import MAX_CANDIDATES, Labels, Task
from ..errors import need
from ..planner.baseline import gate
from ..runtime.tensors import Placement, bounded_shape, checked

MAX_BATCH = 256
#: What one unit of each feature is divided by. Fixed by hand from the units, so nothing is learned from held-out data.
_SCALE = {"moved": 5.0, "opCount": 4.0, "distanceMissMetres": 2.0, "heightMissMetres": 2.0, "cueMissSeconds": 5.0, "missImprovement": 5.0,
          "tightestSlackMetres": 2.0, "neighbourChangeMetres": 5.0, "logObjects": 3.0, "logFloorArea": 5.0, "height": 5.0,
          "candidates": 10.0}  # fmt: skip


@dataclass(frozen=True, slots=True)
class Batch:
    scene: Tensor  # [lists, scene features]
    candidates: Tensor  # [lists, places, candidate features]
    mask: Tensor  # [lists, places]: a real candidate that passed every hard check
    grades: Tensor  # [lists, places], 0 where masked


def inputs(tasks: Sequence[Task], place: Placement = Placement()) -> Batch:  # noqa: B008 - frozen
    """Without labels. Whether a candidate may be scored comes from the gate, not from a label."""
    need(0 < len(tasks) <= MAX_BATCH, "BATCH_REFUSED", f"1 to {MAX_BATCH} tasks")
    width = max(1, *(len(t.candidates) for t in tasks))
    need(width <= MAX_CANDIDATES, "BATCH_REFUSED", "too many candidates")
    shape = bounded_shape((len(tasks), width, len(CANDIDATE_FEATURES)), torch.float64)
    # Built in float64 on the CPU, then moved once.
    scene = torch.zeros((len(tasks), len(SCENE_FEATURES)), dtype=torch.float64)
    candidates = torch.zeros(shape, dtype=torch.float64)
    mask = torch.zeros(shape[:2], dtype=torch.bool)
    for i, task in enumerate(tasks):
        about, rows = table(task)
        allowed = {c.id for c in gate(task).passed}
        scene[i] = torch.tensor(about, dtype=torch.float64)
        for j, (c, row) in enumerate(zip(task.candidates, rows, strict=True)):
            candidates[i, j] = torch.tensor(row, dtype=torch.float64)
            mask[i, j] = c.id in allowed
    scene /= torch.tensor([_SCALE.get(n, 1.0) for n in SCENE_FEATURES], dtype=torch.float64)
    candidates /= torch.tensor([_SCALE.get(n, 1.0) for n in CANDIDATE_FEATURES], dtype=torch.float64)
    device, dtype = place.torch_device, place.torch_dtype
    return Batch(
        checked(scene.to(device, dtype), (len(tasks), len(SCENE_FEATURES)), dtype, "scene"),
        checked(candidates.to(device, dtype), shape, dtype, "candidates"),
        mask.to(device), torch.zeros(shape[:2], dtype=torch.int64, device=device),
    )  # fmt: skip


def labelled(pairs: Sequence[tuple[Task, Labels]], place: Placement = Placement()) -> Batch:  # noqa: B008 - frozen
    batch = inputs([t for t, _ in pairs], place)
    for i, (task, labels) in enumerate(pairs):
        for j, c in enumerate(task.candidates):
            if batch.mask[i, j]:
                batch.grades[i, j] = labels.candidates[c.id].grade
    return batch
