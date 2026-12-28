"""Two small rankers of our own: the product's eight-parameter recipe, and one that sees the whole choice."""

from collections.abc import Callable, Iterable, Mapping
from dataclasses import replace

import torch
from torch import Tensor, nn

from ..data.features import CANDIDATE_FEATURES, PRODUCT_FEATURES, SCENE_FEATURES
from ..errors import Refusal, need
from ..runtime.tensors import checked
from .batch import Batch

#: Spreads from the mean beyond which a feature is cut off.
FARTHEST = 10.0


class Spread:
    """Mean and spread of the columns of rows that come in parts, in float64 and without keeping a row.

    Two parts are joined by their counts, means and sums of squared distances (Chan, Golub and LeVeque). Summing the
    squares themselves would lose every digit of a small spread far from zero.
    """

    def __init__(self, width: int) -> None:
        self.count = 0
        self.mean = torch.zeros(width, dtype=torch.float64)
        self._squares = torch.zeros(width, dtype=torch.float64)

    def add(self, rows: Tensor) -> None:
        rows = rows.detach().to("cpu", torch.float64)
        if (n := len(rows)) == 0:
            return
        mean = rows.mean(0)
        away, total = mean - self.mean, self.count + n
        self._squares += (rows - mean).square().sum(0) + away.square() * (self.count * n / total)
        self.mean += away * (n / total)
        self.count = total

    def spread(self) -> Tensor:
        """Of these rows, and no estimate for others: divided by their count."""
        need(self.count > 1, "BATCH_REFUSED", "a spread needs two rows")
        out = (self._squares / self.count).sqrt()
        need(bool(torch.isfinite(self.mean).all() and torch.isfinite(out).all()), "NOT_FINITE", "a feature is too large to measure")
        return out


class Ranker(nn.Module):
    """Gives [lists, places] scores. Masked places get minus infinity, so no sort or softmax can pick them."""

    def __init__(self) -> None:
        super().__init__()
        # Part of the state, so a checkpoint can't be used with another scale. No optimizer touches them.
        for name, size in (("scene", len(SCENE_FEATURES)), ("candidate", len(CANDIDATE_FEATURES))):
            self.register_buffer(f"{name}_mean", torch.zeros(size))
            self.register_buffer(f"{name}_scale", torch.ones(size))

    def raw(self, batch: Batch) -> Tensor:
        raise NotImplementedError

    def _scaled(self, name: str, values: Tensor) -> Tensor:
        out: Tensor = (values - self.get_buffer(f"{name}_mean")) / self.get_buffer(f"{name}_scale")
        # A value far outside of what training held must not outweigh all others.
        return out.clamp(-FARTHEST, FARTHEST)

    def fit_scale(self, batches: Iterable[Batch]) -> None:
        """Mean and spread of each feature, over the lists and over the candidates that may be scored. Hand it training
        batches only. Each is looked at once and let go. Nothing changes before the last one was read."""
        seen = {"scene": Spread(len(SCENE_FEATURES)), "candidate": Spread(len(CANDIDATE_FEATURES))}
        for b in batches:
            seen["scene"].add(b.scene)
            seen["candidate"].add(b.candidates[b.mask])
        found = {name: (s.mean, s.spread()) for name, s in seen.items()}
        for name, (mean, spread) in found.items():
            self.get_buffer(f"{name}_mean").copy_(mean)
            # A feature that never changes says nothing here. It keeps its unit, so that a change later stays small.
            self.get_buffer(f"{name}_scale").copy_(torch.where(spread > 1e-6, spread, torch.ones_like(spread)))

    def forward(self, batch: Batch) -> Tensor:
        dtype = next(self.parameters()).dtype
        lists, places = batch.mask.shape
        checked(batch.scene, (lists, len(SCENE_FEATURES)), dtype, "scene")
        checked(batch.candidates, (lists, places, len(CANDIDATE_FEATURES)), dtype, "candidates")
        need(batch.mask.dtype == torch.bool, "DTYPE_REFUSED", "a mask is true or false")
        scores = self.raw(replace(batch, scene=self._scaled("scene", batch.scene), candidates=self._scaled("candidate", batch.candidates)))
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


def weights(model: nn.Module) -> dict[str, Tensor]:
    """What learning changes, without the scale of the features."""
    return {k: v.detach().clone() for k, v in model.named_parameters()}


def parameters(model: nn.Module) -> int:
    return sum(p.numel() for p in model.parameters())
