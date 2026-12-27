"""How sure a ranker must be before it may answer. Chosen on the validation split, never on the test split."""

import math
from collections.abc import Sequence
from dataclasses import dataclass

import torch
from torch import Tensor

from ..errors import need
from ..evaluation.metrics import wilson


def best_temperature(scores: Tensor, chosen: Tensor, mask: Tensor) -> float:
    """The divisor that makes softmax(scores / t) fit the chosen places best. Dividing never changes an order."""
    need(bool(mask.gather(1, chosen.unsqueeze(1)).all()), "CALIBRATION_REFUSED", "a masked place was chosen")
    s = torch.where(mask, scores, torch.finfo(torch.float64).min / 4).to(torch.float64)

    def loss(log_t: float) -> float:
        cold = torch.where(mask, s / math.exp(log_t), s)
        return float(-torch.log_softmax(cold, 1).gather(1, chosen.unsqueeze(1)).mean())

    # Golden section over exp(-4) to exp(4). The loss is quasi-convex in t, since it is convex in 1/t.
    ratio = (math.sqrt(5) - 1) / 2
    low, high = -4.0, 4.0
    a, b = high - ratio * (high - low), low + ratio * (high - low)
    fa, fb = loss(a), loss(b)
    for _ in range(60):
        if fa < fb:
            high, b, fb = b, a, fa
            a = high - ratio * (high - low)
            fa = loss(a)
        else:
            low, a, fa = a, b, fb
            b = low + ratio * (high - low)
            fb = loss(b)
    return math.exp((low + high) / 2)


@dataclass(frozen=True, slots=True)
class Threshold:
    #: Smallest margin at which the ranker may answer. None: never, because the evidence is too thin.
    margin: float | None
    answered: int
    right: int
    lower95: float | None


def choose_margin(rows: Sequence[tuple[float, bool]], target: float) -> Threshold:
    """The smallest margin above which the share of right first places is at least `target`, at the lower end of its
    95 percent interval. Trying many margins makes this a little too kind, so the test split has to confirm it."""
    need(0 < target < 1, "CALIBRATION_REFUSED", "a target is between 0 and 1")
    need(all(math.isfinite(m) for m, _ in rows), "CALIBRATION_REFUSED", "a margin is not finite")
    for margin in sorted({m for m, _ in rows}):
        kept = [ok for m, ok in rows if m >= margin]
        found = wilson(sum(kept), len(kept))
        if found and found[0] >= target:
            return Threshold(margin, len(kept), sum(kept), found[0])
    return Threshold(None, 0, 0, None)
