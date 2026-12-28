"""Messages between things that have to do with each other, then one score for each edit."""

import torch
from torch import Tensor, nn

from ..data.features import SCENE_FEATURES
from ..errors import need
from .graph import EDGE_FEATURES, NODE_FEATURES, GraphBatch

NAME = "relational-set/1"


def spread_mean(values: Tensor, to: Tensor, count: int) -> Tensor:
    """Mean of the rows that go to each place. A place that gets none has zeros and no NaN."""
    out = values.new_zeros((count, values.shape[1])).index_add(0, to, values)
    many = values.new_zeros(count).index_add(0, to, torch.ones_like(to, dtype=values.dtype))
    return out / many.clamp(min=1).unsqueeze(1)


class Round(nn.Module):
    """Each thing hears from those it has a relation with. How many there are only matters for the cost."""

    def __init__(self, width: int) -> None:
        super().__init__()
        self.say = nn.Linear(width + len(EDGE_FEATURES), width)
        self.hear = nn.Linear(2 * width, width)

    def forward(self, things: Tensor, b: GraphBatch, about: Tensor) -> Tensor:
        said = nn.functional.gelu(self.say(torch.cat([things[b.source], about], dim=1)))
        heard = spread_mean(said, b.target, len(things))
        out: Tensor = things + nn.functional.gelu(self.hear(torch.cat([things, heard], dim=1)))
        return out


class RelationalRanker(nn.Module):
    """Gives [lists, places] scores as the other rankers do, with minus infinity where the mask is false."""

    def __init__(self, width: int = 20, rounds: int = 2) -> None:
        super().__init__()
        need(4 <= width <= 128 and 0 <= rounds <= 4, "CONFIG_REFUSED", "width is from 4 to 128 and rounds from 0 to 4")
        self.width = width
        self.thing = nn.Linear(len(NODE_FEATURES), width)
        self.rounds = nn.ModuleList(Round(width) for _ in range(rounds))
        self.scene = nn.Linear(len(SCENE_FEATURES), width)
        self.head = nn.Sequential(nn.LayerNorm(3 * width), nn.Linear(3 * width, width), nn.GELU(), nn.Linear(width, 1))

    def forward(self, b: GraphBatch) -> Tensor:
        lists, places = b.mask.shape
        need(b.nodes.shape[1:] == (len(NODE_FEATURES),) and b.edges.shape[1:] == (len(EDGE_FEATURES),), "SHAPE_REFUSED", "another graph")
        # Grows like a logarithm for large numbers. No scale has to be fitted, so none can leak from held-out data.
        about = torch.asinh(b.edges)
        things = nn.functional.gelu(self.thing(torch.asinh(b.nodes)))
        for one in self.rounds:
            things = one(things, b, about)
        each = spread_mean(things, b.home, lists * places).reshape(lists, places, self.width)
        weight = b.mask.unsqueeze(-1).to(each.dtype)
        around = (each * weight).sum(1, keepdim=True) / weight.sum(1, keepdim=True).clamp(min=1)
        room = nn.functional.gelu(self.scene(torch.asinh(b.scene))).unsqueeze(1)
        out: Tensor = self.head(torch.cat([each, around.expand_as(each), room.expand_as(each)], dim=-1)).squeeze(-1)
        need(bool(torch.isfinite(out[b.mask]).all()), "NOT_FINITE", "a score is not finite")
        return out.masked_fill(~b.mask, -torch.inf)


def build(seed: int, width: int = 20, rounds: int = 2, dtype: torch.dtype = torch.float32) -> RelationalRanker:
    """Random numbers from the seed. It has learned nothing."""
    with torch.random.fork_rng(devices=[]):
        torch.manual_seed(seed)
        return RelationalRanker(width, rounds).to(dtype)
