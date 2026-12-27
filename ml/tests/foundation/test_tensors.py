"""Real tensors on the CPU. Expected values were worked out by hand or come from NumPy, not from the code under test."""

import math
from collections.abc import Mapping
from typing import Any

import numpy as np
import pytest
import torch

from scenographist_ml.errors import Refusal
from scenographist_ml.runtime import tensors
from scenographist_ml.runtime.tensors import Placement, bounded_shape, checked, deterministic, devices, environment
from scenographist_ml.scientific.gradients import Array, numeric_gradient, worst_relative_error


def refused(code: str) -> Any:
    return pytest.raises(Refusal, match=f"^{code}:")


def test_a_product_and_its_gradient_by_hand() -> None:
    a = torch.tensor([[1.0, 2.0], [3.0, 4.0]], dtype=torch.float64, requires_grad=True)
    b = torch.tensor([[5.0], [6.0]], dtype=torch.float64)
    out = a @ b
    assert out.tolist() == [[17.0], [39.0]]
    out.sum().backward()  # type: ignore[no-untyped-call]
    assert a.grad is not None and a.grad.tolist() == [[5.0, 6.0], [5.0, 6.0]]


def test_gradients_against_numpy_differences() -> None:
    r = np.random.default_rng(11)
    w, x = r.normal(size=(3, 4)), r.normal(size=(5, 4))

    def f(at: Array) -> float:
        """The same function in NumPy: softmax cross entropy of tanh(x wT) against class 1."""
        z = np.tanh(x @ at.T)
        return float(np.mean(np.log(np.exp(z).sum(1)) - z[:, 1]))

    weight = torch.tensor(w, requires_grad=True)
    loss = torch.nn.functional.cross_entropy(torch.tanh(torch.tensor(x) @ weight.T), torch.ones(5, dtype=torch.int64))
    loss.backward()  # type: ignore[no-untyped-call]
    assert float(loss.detach()) == pytest.approx(f(w), abs=1e-12)
    assert weight.grad is not None
    assert worst_relative_error(weight.grad.numpy(), numeric_gradient(f, w)) < 1e-8
    # The check notices a wrong gradient.
    assert worst_relative_error(1.01 * weight.grad.numpy(), numeric_gradient(f, w)) > 1e-4


def test_the_differences_themselves() -> None:
    found = numeric_gradient(lambda v: float(v[0] ** 3 + math.sin(v[1])), np.array([2.0, 0.0]))
    assert found == pytest.approx([12.0, 1.0], abs=1e-8)


def test_shape_type_and_finite() -> None:
    t = torch.zeros(2, 3)
    assert checked(t, (2, None), torch.float32) is t
    with refused("SHAPE_REFUSED"):
        checked(t, (3, 2), torch.float32)
    with refused("SHAPE_REFUSED"):
        checked(t, (6,), torch.float32)
    with refused("DTYPE_REFUSED"):
        checked(t, (2, 3), torch.float64)
    for bad in (math.nan, math.inf):
        with refused("NOT_FINITE"):
            checked(torch.tensor([bad]), (1,), torch.float32)


def test_a_shape_is_refused_before_memory_is_taken() -> None:
    with refused("TENSOR_TOO_LARGE"):
        bounded_shape((2**40, 2**20), torch.float32)
    with refused("SHAPE_REFUSED"):
        bounded_shape((-1, 4), torch.float32)
    # A view of one number can claim any size.
    with refused("TENSOR_TOO_LARGE"):
        checked(torch.zeros(1).expand(2**30), (None,), torch.float32)


def test_seeds() -> None:
    before = torch.get_rng_state()
    draws = []
    for seed in (5, 5, 6):
        with deterministic(seed) as g:
            assert torch.are_deterministic_algorithms_enabled()
            draws.append((torch.rand(4), torch.rand(4, generator=g)))
    assert torch.equal(draws[0][0], draws[1][0]) and torch.equal(draws[0][1], draws[1][1])
    assert not torch.equal(draws[0][0], draws[2][0])
    assert torch.equal(before, torch.get_rng_state()) and not torch.are_deterministic_algorithms_enabled()
    with refused("SEED_REFUSED"), deterministic(-1):
        pass


def test_devices_that_are_not_here_are_blocked(monkeypatch: pytest.MonkeyPatch) -> None:
    def fake() -> Mapping[str, str]:
        return {"cpu": "available", "cuda": "blocked: no CUDA device or no CUDA build", "mps": "available"}

    assert devices()["cpu"] == "available" and Placement().torch_device == torch.device("cpu")
    monkeypatch.setattr(tensors, "devices", fake)
    with refused("DEVICE_BLOCKED"):
        _ = Placement("cuda").torch_device
    with refused("DTYPE_REFUSED"):
        _ = Placement("mps", "float64").torch_device
    with refused("DTYPE_REFUSED"):
        _ = Placement(dtype="float16").torch_dtype


def test_the_environment_names_no_machine() -> None:
    assert set(environment()) == {"python", "torch", "machine", "system", "threads"}
