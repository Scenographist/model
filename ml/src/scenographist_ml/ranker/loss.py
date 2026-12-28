"""Ranking losses over one list of candidates at a time. Masked places take no part, in value or in gradient."""

from typing import Any

import torch
from torch import Tensor
from torch.nn.functional import softplus

from ..errors import need


def _aligned(scores: Tensor, grades: Tensor, mask: Tensor) -> Tensor:
    need(scores.shape == grades.shape == mask.shape and scores.dim() == 2, "SHAPE_REFUSED", "scores, grades and mask differ")
    # Zero instead of minus infinity: infinity times zero is NaN, and NaN gradients spread to every weight.
    return torch.where(mask, scores, torch.zeros_like(scores))


#: Most bytes that the comparison of all pairs may need beside its inputs. Above it the pairs are compared in tiles.
TEMPORARY_BYTES = 16 * 1024 * 1024


def pair_bytes(rows: int, places: int, dtype: torch.dtype) -> int:
    """For `rows` places against all places of their list: four numbers and four truth values for each pair."""
    return rows * places * (4 * dtype.itemsize + 4)


def pairwise_logistic(scores: Tensor, grades: Tensor, mask: Tensor, temporary_bytes: int = TEMPORARY_BYTES) -> Tensor:
    """log(1 + exp(worse - better)), the mean over the pairs of a list, then over the lists that have a pair.

    Equal grades are no pair. The memory for the pairs grows with the square of the places, so large batches go in tiles.
    A tile that can't hold one row of pairs is refused before anything is allocated.
    """
    need(scores.dim() == 2, "SHAPE_REFUSED", "scores, grades and mask differ")
    lists, places = scores.shape
    if pair_bytes(lists * places, places, scores.dtype) <= temporary_bytes:
        return pairwise_dense(scores, grades, mask)
    rows = temporary_bytes // max(1, pair_bytes(1, places, scores.dtype))
    need(rows >= 1, "BUDGET_REFUSED", "not even one place can be compared within the memory that is allowed")
    out: Tensor = _Tiled.apply(_aligned(scores, grades, mask), grades, mask, rows)
    return out


class _Tiled(torch.autograd.Function):
    """The same loss, and its slope worked out on the way. Automatic slopes would keep every tile until the end."""

    @staticmethod
    def forward(ctx: Any, s: Tensor, grades: Tensor, mask: Tensor, rows: int) -> Tensor:
        lists, places = s.shape
        loss, slope = torch.zeros(lists, dtype=torch.float64, device=s.device), torch.zeros(lists, places, dtype=torch.float64, device=s.device)
        pairs = torch.zeros(lists, dtype=torch.int64, device=s.device)
        # A row is one place of one list, compared with all places of that list.
        for start in range(0, lists * places, rows):
            row = torch.arange(start, min(start + rows, lists * places), device=s.device)
            of, at = row // places, row % places
            better = (grades[of, at].unsqueeze(1) > grades[of]) & mask[of, at].unsqueeze(1) & mask[of]
            behind = s[of] - s[of, at].unsqueeze(1)
            loss.index_add_(0, of, (softplus(behind) * better).sum(1).to(torch.float64))
            pairs.index_add_(0, of, better.sum(1))
            push = torch.sigmoid(behind) * better
            slope.index_add_(0, of, push.to(torch.float64))
            slope.index_put_((of, at), -push.sum(1).to(torch.float64), accumulate=True)
        share = 1 / (pairs.clamp(min=1) * (pairs > 0).sum().clamp(min=1)).to(torch.float64)
        ctx.save_for_backward((slope * share.unsqueeze(1)).to(s.dtype))
        return (loss * share).sum().to(s.dtype)

    @staticmethod
    @torch.autograd.function.once_differentiable
    def backward(ctx: Any, given: Tensor) -> tuple[Tensor, None, None, None]:
        (slope,) = ctx.saved_tensors
        return given * slope, None, None, None


def pairwise_dense(scores: Tensor, grades: Tensor, mask: Tensor) -> Tensor:
    """All pairs of all lists at once. The reference for the tiles."""
    s = _aligned(scores, grades, mask)
    better = (grades.unsqueeze(2) > grades.unsqueeze(1)) & mask.unsqueeze(2) & mask.unsqueeze(1)
    loss = softplus(s.unsqueeze(1) - s.unsqueeze(2)) * better
    pairs = better.sum((1, 2))
    # A list without a preference teaches nothing. Its loss is 0 and it is not counted.
    return (loss.sum((1, 2)) / pairs.clamp(min=1)).sum() / (pairs > 0).sum().clamp(min=1)


def listwise_softmax(scores: Tensor, grades: Tensor, mask: Tensor) -> Tensor:
    """Cross entropy between the scores and the gains 2^g - 1 (ListNet, top one)."""
    s = _aligned(scores, grades, mask)
    gain = (2.0 ** grades.to(s.dtype) - 1) * mask
    total = gain.sum(1, keepdim=True)
    counted = (total.squeeze(1) > 0) & (mask.sum(1) > 1)
    log_p = torch.log_softmax(torch.where(mask, s, torch.finfo(s.dtype).min / 4), dim=1)
    loss = -(gain / total.clamp(min=1) * torch.where(mask, log_p, torch.zeros_like(s))).sum(1)
    return (loss * counted).sum() / counted.sum().clamp(min=1)


LOSSES = {"pairwise-logistic": pairwise_logistic, "listwise-softmax": listwise_softmax}
