"""LoRA (Hu et al., 2021): a frozen matrix W plus a trainable B A · alpha / rank.

B starts at zero, so a new adapter changes nothing. QLoRA is not here: it needs
4-bit kernels on CUDA, which this workspace does not have.
"""

import math
from collections.abc import Mapping, Sequence

import torch
from torch import Tensor, nn

from ..canonical import sha256_hex
from ..errors import Refusal, need
from ..runtime.artifacts import to_bytes

MAX_RANK = 64


class LoRALinear(nn.Module):
    def __init__(self, base: nn.Linear, rank: int, alpha: float, generator: torch.Generator) -> None:
        super().__init__()
        need(0 < rank <= min(MAX_RANK, base.in_features, base.out_features) and 0 < alpha <= 1024, "CONFIG_REFUSED", "rank or alpha")
        self.base = base.requires_grad_(False)
        w = base.weight
        self.down = nn.Parameter(torch.empty(rank, base.in_features, dtype=w.dtype, device=w.device))
        self.up = nn.Parameter(torch.zeros(base.out_features, rank, dtype=w.dtype, device=w.device))
        nn.init.kaiming_uniform_(self.down, a=math.sqrt(5), generator=generator)
        self.scale = alpha / rank

    def forward(self, x: Tensor) -> Tensor:
        out: Tensor = self.base(x) + (x @ self.down.T @ self.up.T) * self.scale
        return out

    def merged(self) -> nn.Linear:
        """One plain matrix with the same answers, for a runtime that knows no adapters."""
        b = self.base
        out = nn.Linear(b.in_features, b.out_features, bias=b.bias is not None, dtype=b.weight.dtype, device=b.weight.device)
        with torch.no_grad():
            out.weight.copy_(b.weight + self.up @ self.down * self.scale)
            if b.bias is not None:
                out.bias.copy_(b.bias)
        return out


def base_digest(model: nn.Module) -> str:
    return sha256_hex(to_bytes(model.state_dict()))


def adapt(model: nn.Module, targets: Sequence[str], rank: int, alpha: float, seed: int) -> list[str]:
    """Freezes the whole model and puts an adapter around each linear layer whose name ends in a target."""
    names = [n for n, m in model.named_modules() if isinstance(m, nn.Linear) and n.rsplit(".", 1)[-1] in targets]
    need(names and {n.rsplit(".", 1)[-1] for n in names} == set(targets), "CONFIG_REFUSED", "a target is not a linear layer of this model")
    model.requires_grad_(False)
    generator = torch.Generator().manual_seed(seed)
    for n in names:
        parent, _, last = n.rpartition(".")
        base = model.get_submodule(n)
        if isinstance(base, nn.Linear):
            setattr(model.get_submodule(parent), last, LoRALinear(base, rank, alpha, generator))
    return names


def merge(model: nn.Module) -> None:
    for n, m in list(model.named_modules()):
        if isinstance(m, LoRALinear):
            parent, _, last = n.rpartition(".")
            setattr(model.get_submodule(parent), last, m.merged())


def adapter_state(model: nn.Module) -> dict[str, Tensor]:
    """Only what an adapter adds. It is worth nothing without the exact base that it was made for."""
    return {n: p.detach().clone() for n, p in model.named_parameters() if p.requires_grad}


def load_adapter(model: nn.Module, state: Mapping[str, Tensor], *, made_for: str, base: str) -> None:
    need(made_for == base, "ADAPTER_REFUSED", "the adapter was made for another base")
    own = {n: p for n, p in model.named_parameters() if p.requires_grad}
    need({n: p.shape for n, p in own.items()} == {n: t.shape for n, t in state.items()}, "ADAPTER_REFUSED", "names or shapes differ")
    with torch.no_grad():
        for n, p in own.items():
            p.copy_(state[n])


def quantized() -> None:
    raise Refusal("QLORA_BLOCKED", "4-bit training needs CUDA kernels that are not installed")
