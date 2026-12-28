"""Ranking losses over one list of candidates at a time. Masked places take no part, in value or in gradient."""

from typing import Any

import torch
from torch import Tensor
from torch.nn.functional import softplus

from ..errors import need

#: Memory that comparing the candidates of one batch may take for a moment, beside the scores themselves.
PAIR_BYTES = 64 * 1024 * 1024
#: Comparisons of one batch. More is a mistake in a recipe or in the data, and would take minutes for one step.
MAX_COMPARISONS = 2**32


def _aligned(scores: Tensor, grades: Tensor, mask: Tensor) -> Tensor:
    need(scores.shape == grades.shape == mask.shape and scores.dim() == 2, "SHAPE_REFUSED", "scores, grades and mask differ")
    # Zero instead of minus infinity: infinity times zero is NaN, and NaN gradients spread to every weight.
    return torch.where(mask, scores, torch.zeros_like(scores))


def table_bytes(lists: int, rows: int, places: int, dtype: torch.dtype) -> int:
    """The most that comparing `rows` candidates with `places` others in each list holds at once. The test measures it."""
    return lists * rows * places * (4 * dtype.itemsize + 4)


def pairwise_logistic(scores: Tensor, grades: Tensor, mask: Tensor, budget: int = PAIR_BYTES) -> Tensor:
    """log(1 + exp(worse - better)), the mean over the pairs of a list, then over the lists that have a pair.

    When the table of all pairs doesn't fit into `budget` bytes, it is worked out in parts. Both ways give the same numbers up
    to the last bits. In parts there is no second derivative.
    """
    need(scores.dim() == 2, "SHAPE_REFUSED", "scores are a table")
    lists, places = scores.shape
    # Before anything is allocated.
    need(lists * places * places <= MAX_COMPARISONS, "LOSS_REFUSED", f"{lists} lists of {places} are too many comparisons")
    s = _aligned(scores, grades, mask)
    if table_bytes(lists, places, places, s.dtype) > budget:
        need(table_bytes(1, 1, places, s.dtype) <= budget, "LOSS_REFUSED", "one candidate against its list is over the budget")
        out: Tensor = _InParts.apply(s, grades, mask, budget)
        return out
    better = (grades.unsqueeze(2) > grades.unsqueeze(1)) & mask.unsqueeze(2) & mask.unsqueeze(1)
    loss = softplus(s.unsqueeze(1) - s.unsqueeze(2)) * better
    pairs = better.sum((1, 2))
    # A list without a preference teaches nothing. Its loss is 0 and it is not counted.
    return (loss.sum((1, 2)) / pairs.clamp(min=1)).sum() / (pairs > 0).sum().clamp(min=1)


class _InParts(torch.autograd.Function):
    """Loss and gradient in one go. Leaving the gradient to autograd would keep every part until the end."""

    @staticmethod
    def forward(ctx: Any, s: Tensor, grades: Tensor, mask: Tensor, budget: int) -> Tensor:
        lists, places = s.shape
        one = table_bytes(1, 1, places, s.dtype)
        # As many lists as fit with one row each, and then as many rows as fit.
        some = min(lists, budget // one)
        rows = min(places, budget // (one * some))
        loss, slope, pairs = s.new_zeros(lists), torch.zeros_like(s), torch.zeros(lists, dtype=torch.int64, device=s.device)
        for a in range(0, lists, some):
            part = slice(a, a + some)
            own, grade, real = s[part], grades[part], mask[part]
            for b in range(0, places, rows):
                r = slice(b, b + rows)
                better = (grade[:, r, None] > grade[:, None, :]) & real[:, r, None] & real[:, None, :]
                gap = own[:, None, :] - own[:, r, None]
                loss[part] += (softplus(gap) * better).sum((1, 2))
                pairs[part] += better.sum((1, 2))
                pull = torch.sigmoid(gap).mul_(better)
                slope[part] += pull.sum(1)
                slope[part, r] -= pull.sum(2)
        share = pairs.clamp(min=1) * (pairs > 0).sum().clamp(min=1)
        ctx.save_for_backward(slope / share.unsqueeze(1))
        return (loss / share).sum()

    @staticmethod
    @torch.autograd.function.once_differentiable
    def backward(ctx: Any, gradient: Tensor) -> tuple[Tensor, None, None, None]:
        (slope,) = ctx.saved_tensors
        return gradient * slope, None, None, None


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
