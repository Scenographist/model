"""Ranking losses over one list of candidates at a time. Masked places take no part, in value or in gradient."""

import torch
from torch import Tensor
from torch.nn.functional import softplus

from ..errors import need


def _aligned(scores: Tensor, grades: Tensor, mask: Tensor) -> Tensor:
    need(scores.shape == grades.shape == mask.shape and scores.dim() == 2, "SHAPE_REFUSED", "scores, grades and mask differ")
    # Zero instead of minus infinity: infinity times zero is NaN, and NaN gradients spread to every weight.
    return torch.where(mask, scores, torch.zeros_like(scores))


def pairwise_logistic(scores: Tensor, grades: Tensor, mask: Tensor) -> Tensor:
    """log(1 + exp(worse - better)), the mean over the pairs of a list, then over the lists that have a pair."""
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
