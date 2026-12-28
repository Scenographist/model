"""Explicit devices, types, seeds and limits for tensors.

The CPU is the reference. CUDA and MPS are used only when asked for by name and
present; there is no silent fallback in either direction.
"""

import importlib.util
import platform
from collections.abc import Iterator, Mapping
from contextlib import contextmanager
from dataclasses import dataclass
from typing import Literal

import torch
from torch import Tensor

from ..errors import Refusal, need

type DeviceName = Literal["cpu", "cuda", "mps"]
DTYPES: Mapping[str, torch.dtype] = {"float32": torch.float32, "float64": torch.float64}
MAX_TENSOR_BYTES = 256 * 1024 * 1024


@dataclass(frozen=True, slots=True)
class Placement:
    device: DeviceName = "cpu"
    dtype: str = "float32"

    @property
    def torch_dtype(self) -> torch.dtype:
        need(self.dtype in DTYPES, "DTYPE_REFUSED", f"{self.dtype} is not one of {', '.join(DTYPES)}")
        return DTYPES[self.dtype]

    @property
    def torch_device(self) -> torch.device:
        state = devices().get(self.device)
        if state is None or state != "available":
            raise Refusal("DEVICE_BLOCKED", f"{self.device}: {state or 'unknown device'}")
        need(self.device != "mps" or self.dtype != "float64", "DTYPE_REFUSED", "mps has no float64")
        return torch.device(self.device)


def devices() -> dict[str, str]:
    """What this machine can run. `blocked` says why, and is never reported as passed."""
    mlx = importlib.util.find_spec("mlx") is not None
    return {
        "cpu": "available",
        "cuda": "available" if torch.cuda.is_available() else "blocked: no CUDA device or no CUDA build",
        "mps": "available" if torch.backends.mps.is_available() else "blocked: no Apple GPU",
        "mlx": "blocked: installed, but its adapter belongs to issue 234" if mlx else "blocked: mlx is not installed",
    }


def environment() -> dict[str, str | int]:
    """Facts for a receipt. Holds no host name, user or path."""
    return {
        "python": platform.python_version(),
        "torch": str(torch.__version__),
        "machine": platform.machine(),
        "system": platform.system(),
        "threads": torch.get_num_threads(),
    }


def checked(t: Tensor, shape: tuple[int | None, ...], dtype: torch.dtype, name: str = "tensor") -> Tensor:
    """The tensor itself, or a refusal that names what is wrong. `None` accepts any length."""
    ok = t.dim() == len(shape) and all(want in (None, got) for want, got in zip(shape, t.shape, strict=True))
    need(ok, "SHAPE_REFUSED", f"{name} is {tuple(t.shape)}, not {shape}")
    need(t.dtype == dtype, "DTYPE_REFUSED", f"{name} is {t.dtype}, not {dtype}")
    need(t.numel() * t.element_size() <= MAX_TENSOR_BYTES, "TENSOR_TOO_LARGE", f"{name} is over the limit")
    if t.is_floating_point():
        need(bool(torch.isfinite(t).all()), "NOT_FINITE", f"{name} holds NaN or infinity")
    return t


def bounded_shape(shape: tuple[int, ...], dtype: torch.dtype) -> tuple[int, ...]:
    """Refuses a shape before anything is allocated for it."""
    count = 1
    for n in shape:
        need(n >= 0, "SHAPE_REFUSED", "a length is negative")
        count *= n
    need(count * dtype.itemsize <= MAX_TENSOR_BYTES, "TENSOR_TOO_LARGE", f"{shape} is over the limit")
    return shape


@contextmanager
def deterministic(seed: int) -> Iterator[torch.Generator]:
    """Deterministic kernels and a generator of its own. The global state is put back afterwards."""
    need(0 <= seed < 2**63, "SEED_REFUSED", "a seed is a whole number from 0 to 2^63")
    before, state = torch.are_deterministic_algorithms_enabled(), torch.get_rng_state()
    torch.use_deterministic_algorithms(True)
    torch.manual_seed(seed)
    try:
        yield torch.Generator("cpu").manual_seed(seed)
    finally:
        torch.set_rng_state(state)
        torch.use_deterministic_algorithms(before)
