"""One forward and one backward pass on made-up numbers, checked against NumPy. Proves the installation, not a model."""

import numpy as np
import torch

from ..canonical import sha256_hex
from ..errors import need
from ..scientific.gradients import Array, numeric_gradient, worst_relative_error
from .artifacts import from_bytes, shapes_of, to_bytes
from .tensors import deterministic, environment

SEED = 7
LIMIT = 1e-8


def _loss(w: Array, x: Array) -> float:
    return float(np.square(np.tanh(x @ w)).mean())


def _once() -> tuple[dict[str, torch.Tensor], float, float]:
    with deterministic(SEED) as g:
        x = torch.randn(8, 5, dtype=torch.float64, generator=g)
        w = torch.randn(5, 3, dtype=torch.float64, generator=g, requires_grad=True)
        loss = torch.tanh(x @ w).square().mean()
        loss.backward()  # type: ignore[no-untyped-call]
    if w.grad is None:
        raise RuntimeError("no gradient")
    at = w.detach().numpy()
    gradient = worst_relative_error(w.grad.numpy(), numeric_gradient(lambda v: _loss(v, x.numpy()), at))
    value = abs(float(loss.detach()) - _loss(at, x.numpy()))
    return {"gradient": w.grad, "weight": w.detach()}, value, gradient


def smoke() -> dict[str, object]:
    first, value, gradient = _once()
    second, _, _ = _once()
    data = to_bytes(first)
    need(data == to_bytes(second), "NOT_REPEATABLE", "one seed gave two results")
    need(value < LIMIT and gradient < LIMIT, "NOT_IN_AGREEMENT", "torch and NumPy differ")
    from_bytes(data, sha256_hex(data), shapes_of(first))
    return {
        "evidence": "synthetic",
        "seed": SEED,
        "valueError": value,
        "gradientError": gradient,
        "limit": LIMIT,
        "resultSha256": sha256_hex(data),
        "environment": environment(),
    }
