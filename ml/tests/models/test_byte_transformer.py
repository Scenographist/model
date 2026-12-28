import math
from typing import Any

import numpy as np
import pytest
import torch
from torch.nn.functional import cross_entropy

from scenographist_ml.errors import Refusal
from scenographist_ml.models.byte_transformer import Block, ByteTransformer, random_transformer
from scenographist_ml.scientific.gradients import Array, numeric_gradient, worst_relative_error


def refused(code: str) -> Any:
    return pytest.raises(Refusal, match=f"^{code}:")


def test_attention_against_numpy() -> None:
    """One block, every step written out with NumPy."""
    torch.manual_seed(0)
    block, x = Block(8, 2).double(), torch.randn(1, 5, 8, dtype=torch.float64)
    p = {k: v.numpy() for k, v in block.state_dict().items()}

    def norm(v: Array, name: str) -> Array:
        out: Array = (v - v.mean(-1, keepdims=True)) / np.sqrt(v.var(-1, keepdims=True) + 1e-5) * p[f"{name}.weight"] + p[f"{name}.bias"]
        return out

    v = x[0].numpy()
    h = norm(v, "norm_1")
    q, k, w = (h @ p[f"{n}.weight"].T for n in ("query", "key", "value"))
    seen = np.zeros_like(v)
    for head in (slice(0, 4), slice(4, 8)):
        for t in range(5):
            s = np.array([q[t, head] @ k[u, head] / 2 for u in range(t + 1)])  # the root of 4 is 2
            a = np.exp(s) / np.exp(s).sum()
            seen[t, head] = a @ w[: t + 1, head]
    v = v + seen @ p["out.weight"].T
    up = norm(v, "norm_2") @ p["up.weight"].T + p["up.bias"]
    gelu = np.vectorize(lambda z: 0.5 * z * (1 + math.erf(z / math.sqrt(2))))
    want = v + gelu(up) @ p["down.weight"].T + p["down.bias"]
    assert np.abs(block(x)[0].detach().numpy() - want).max() < 1e-12


def test_a_byte_cannot_see_what_comes_after_it() -> None:
    model = random_transformer(1, context=16)
    a, b = torch.arange(10).unsqueeze(0), torch.arange(10).unsqueeze(0)
    b[0, 6:] = 99
    x, y = model(a), model(b)
    assert torch.allclose(x[0, :6], y[0, :6], atol=1e-6) and not torch.allclose(x[0, 6:], y[0, 6:], atol=1e-3)


def test_gradients_against_differences() -> None:
    model, tokens = random_transformer(2, width=8, heads=2, layers=1, context=8).double(), torch.tensor([[1, 5, 250, 5]])
    target = torch.tensor([5, 250, 5, 256])
    cross_entropy(model(tokens)[0], target).backward()  # type: ignore[no-untyped-call]
    r = np.random.default_rng(0)
    for name, p in model.named_parameters():
        d, keep = torch.tensor(r.normal(size=tuple(p.shape))), p.detach().clone()

        def at(t: Array, p: Any = p, keep: torch.Tensor = keep, d: torch.Tensor = d) -> float:
            with torch.no_grad():
                p.copy_(keep + float(t[0]) * d)
                value = float(cross_entropy(model(tokens)[0], target))
                p.copy_(keep)
            return value

        assert p.grad is not None
        assert worst_relative_error(np.array([float((p.grad * d).sum())]), numeric_gradient(at, np.zeros(1))) < 1e-7, name


def test_limits_and_seeds() -> None:
    model = random_transformer(3, context=8)
    assert torch.equal(model.embed.weight, random_transformer(3, context=8).embed.weight)
    assert model.next_logits(list(range(50))).shape == (257,)
    with refused("CONTEXT_EXCEEDED"):
        model(torch.zeros(1, 9, dtype=torch.int64))
    with refused("TOKEN_REFUSED"):
        model(torch.tensor([[300]]))
    with refused("SHAPE_REFUSED"):
        model(torch.zeros(1, 2))
    with refused("CONFIG_REFUSED"):
        ByteTransformer(width=30)
