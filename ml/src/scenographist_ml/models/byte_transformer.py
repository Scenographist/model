"""A small causal transformer over bytes. It exists to run real attention in tests; it has learned nothing."""

import torch
from torch import Tensor, nn
from torch.nn.functional import scaled_dot_product_attention

from ..errors import need

VOCABULARY = 257


class Block(nn.Module):
    def __init__(self, width: int, heads: int) -> None:
        super().__init__()
        self.heads = heads
        self.norm_1, self.norm_2 = nn.LayerNorm(width), nn.LayerNorm(width)
        self.query, self.key, self.value, self.out = (nn.Linear(width, width, bias=False) for _ in range(4))
        self.up, self.down = nn.Linear(width, 4 * width), nn.Linear(4 * width, width)

    def forward(self, x: Tensor) -> Tensor:
        lists, length, width = x.shape
        h = self.norm_1(x)

        def split(part: nn.Module) -> Tensor:
            out: Tensor = part(h).view(lists, length, self.heads, width // self.heads)
            return out.transpose(1, 2)

        seen = scaled_dot_product_attention(split(self.query), split(self.key), split(self.value), is_causal=True)
        x = x + self.out(seen.transpose(1, 2).reshape(lists, length, width))
        out: Tensor = x + self.down(nn.functional.gelu(self.up(self.norm_2(x))))
        return out


class ByteTransformer(nn.Module):
    def __init__(self, width: int = 32, heads: int = 4, layers: int = 2, context: int = 512) -> None:
        super().__init__()
        ok = width % heads == 0 and 8 <= width <= 256 and 1 <= layers <= 8 and 8 <= context <= 4096
        need(ok, "CONFIG_REFUSED", "sizes")
        self.context = context
        self.embed = nn.Embedding(VOCABULARY, width)
        self.position = nn.Embedding(context, width)
        self.blocks = nn.ModuleList(Block(width, heads) for _ in range(layers))
        self.norm = nn.LayerNorm(width)

    def forward(self, tokens: Tensor) -> Tensor:
        """[lists, length] whole numbers to [lists, length, 257] logits."""
        need(tokens.dim() == 2 and tokens.dtype == torch.int64, "SHAPE_REFUSED", "whole numbers in lists")
        need(0 < tokens.shape[1] <= self.context, "CONTEXT_EXCEEDED", f"1 to {self.context} bytes")
        need(bool(((tokens >= 0) & (tokens < VOCABULARY)).all()), "TOKEN_REFUSED", "not a byte")
        x = self.embed(tokens) + self.position(torch.arange(tokens.shape[1], device=tokens.device))
        for block in self.blocks:
            x = block(x)
        out: Tensor = self.norm(x) @ self.embed.weight.T
        return out

    def next_logits(self, tokens: list[int]) -> Tensor:
        """For the byte after these. Only the last ones that fit are read."""
        recent = torch.tensor([tokens[-self.context :]], dtype=torch.int64, device=self.embed.weight.device)
        out: Tensor = self(recent)[0, -1]
        return out


def random_transformer(seed: int, **sizes: int) -> ByteTransformer:
    with torch.random.fork_rng(devices=[]):
        torch.manual_seed(seed)
        return ByteTransformer(**sizes).eval()
