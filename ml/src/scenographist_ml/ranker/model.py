"""Two small rankers of our own: the product's eight-parameter recipe, and one that sees the whole choice."""

from collections.abc import Callable, Mapping

import torch
from torch import Tensor, nn

from ..data.features import CANDIDATE_FEATURES, PRODUCT_FEATURES, SCENE_FEATURES
from ..errors import Refusal, need
from ..runtime.tensors import checked
from .batch import Batch


class Ranker(nn.Module):
    """Gives [lists, places] scores. Masked places get minus infinity, so no sort or softmax can pick them."""

    def raw(self, batch: Batch) -> Tensor:
        raise NotImplementedError

    def forward(self, batch: Batch) -> Tensor:
        dtype = next(self.parameters()).dtype
        lists, places = batch.mask.shape
        checked(batch.scene, (lists, len(SCENE_FEATURES)), dtype, "scene")
        checked(batch.candidates, (lists, places, len(CANDIDATE_FEATURES)), dtype, "candidates")
        need(batch.mask.dtype == torch.bool, "DTYPE_REFUSED", "a mask is true or false")
        scores = self.raw(batch)
        need(bool(torch.isfinite(scores[batch.mask]).all()), "NOT_FINITE", "a score is not finite")
        return scores.masked_fill(~batch.mask, -torch.inf)


class LinearRanker(Ranker):
    """`evals/ranker/recipe.v1.json` of the product: seven features and one bias, eight parameters."""

    def __init__(self) -> None:
        super().__init__()
        self.score = nn.Linear(len(PRODUCT_FEATURES), 1)

    def raw(self, batch: Batch) -> Tensor:
        out: Tensor = self.score(batch.candidates[..., : len(PRODUCT_FEATURES)])
        return out.squeeze(-1)


class CompactRanker(Ranker):
    """Encodes the scene and each candidate, adds the mean of all allowed candidates, and scores each one.

    The order in which candidates arrive cannot matter: every step treats them alike, and the mean has no order.
    """

    def __init__(self, width: int = 32) -> None:
        super().__init__()
        need(4 <= width <= 256, "CONFIG_REFUSED", "width is from 4 to 256")
        self.scene = nn.Sequential(nn.Linear(len(SCENE_FEATURES), width), nn.GELU())
        self.candidate = nn.Sequential(nn.Linear(len(CANDIDATE_FEATURES), width), nn.GELU(), nn.Linear(width, width), nn.GELU())
        self.head = nn.Sequential(nn.LayerNorm(3 * width), nn.Linear(3 * width, width), nn.GELU(), nn.Linear(width, 1))

    def raw(self, batch: Batch) -> Tensor:
        each: Tensor = self.candidate(batch.candidates)
        weight = batch.mask.unsqueeze(-1).to(each.dtype)
        around = (each * weight).sum(1, keepdim=True) / weight.sum(1, keepdim=True).clamp(min=1)
        room: Tensor = self.scene(batch.scene).unsqueeze(1)
        together = torch.cat([each, around.expand_as(each), room.expand_as(each)], dim=-1)
        out: Tensor = self.head(together)
        return out.squeeze(-1)


ARCHITECTURES: Mapping[str, Callable[[], Ranker]] = {"pairwise-linear/1": LinearRanker, "compact-set/1": CompactRanker}


def build(architecture: str, seed: int, dtype: torch.dtype = torch.float32) -> Ranker:
    """Random numbers from the seed. This is a starting point and no model: it has learned nothing."""
    if architecture not in ARCHITECTURES:
        raise Refusal("CONFIG_REFUSED", f"{architecture} is not an architecture")
    with torch.random.fork_rng(devices=[]):
        torch.manual_seed(seed)
        return ARCHITECTURES[architecture]().to(dtype)


def parameters(model: nn.Module) -> int:
    return sum(p.numel() for p in model.parameters())
