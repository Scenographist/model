"""Small lists whose answers can be checked by hand. The numbers in them mean nothing."""

import torch

from scenographist_ml.data.features import CANDIDATE_FEATURES, SCENE_FEATURES
from scenographist_ml.ranker.batch import Batch


def random_batch(seed: int = 0, lists: int = 3, places: int = 5, dtype: torch.dtype = torch.float64) -> Batch:
    g = torch.Generator().manual_seed(seed)
    mask = torch.ones(lists, places, dtype=torch.bool)
    for i in range(lists):
        mask[i, places - i % 3 :] = False
    return Batch(
        torch.randn(lists, len(SCENE_FEATURES), generator=g, dtype=dtype),
        torch.randn(lists, places, len(CANDIDATE_FEATURES), generator=g, dtype=dtype),
        mask,
        torch.randint(0, 4, (lists, places), generator=g) * mask,
    )
