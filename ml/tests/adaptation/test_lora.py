"""The arithmetic of an adapter on random numbers. No optimizer is made, so nothing is adapted."""

from typing import Any

import pytest
import torch
from torch import nn

from scenographist_ml.adaptation.lora import LoRALinear, adapt, adapter_state, base_digest, load_adapter, merge, quantized
from scenographist_ml.adaptation.study import may_start
from scenographist_ml.errors import Refusal
from scenographist_ml.models.byte_transformer import random_transformer
from scenographist_ml.ranker.grant import Grant, Request

TOKENS = torch.tensor([[3, 1, 4, 1, 5]])


def refused(code: str) -> Any:
    return pytest.raises(Refusal, match=f"^{code}:")


def test_by_hand() -> None:
    base = nn.Linear(2, 2, bias=False)
    base.weight.data = torch.tensor([[1.0, 0.0], [0.0, 1.0]])
    layer = LoRALinear(base, 1, 2.0, torch.Generator())
    layer.down.data, layer.up.data = torch.tensor([[1.0, 2.0]]), torch.tensor([[3.0], [-1.0]])
    # down x = 1 + 2 = 3, up of it (9, -3), times 2 / 1, plus x.
    assert layer(torch.tensor([[1.0, 1.0]])).tolist() == [[19.0, -5.0]]
    assert layer.merged().weight.tolist() == [[7.0, 12.0], [-2.0, -3.0]]


def test_a_new_adapter_changes_nothing_and_only_it_can_learn() -> None:
    model = random_transformer(1, context=16).double()
    before = model(TOKENS)
    names = adapt(model, ["query", "value"], 4, 8.0, seed=0)
    assert len(names) == 4 and torch.equal(model(TOKENS), before)
    model(TOKENS).square().mean().backward()
    learning = {n for n, p in model.named_parameters() if p.requires_grad}
    assert learning == {f"{n}.{part}" for n in names for part in ("down", "up")}
    assert all((p.grad is not None) == p.requires_grad for p in model.parameters())
    # up starts at zero, so the first gradient reaches up and not yet down.
    for n, p in model.named_parameters():
        if p.grad is not None:
            assert bool(p.grad.abs().sum() > 0) == n.endswith("up")


def test_merging_keeps_the_answers() -> None:
    model = random_transformer(1, context=16).double()
    plain = {n: p.shape for n, p in model.named_parameters()}
    adapt(model, ["query", "up"], 4, 8.0, seed=0)
    for n, p in model.named_parameters():
        if p.requires_grad and n.endswith(".up"):
            nn.init.normal_(p, std=0.1)
    before = model(TOKENS)
    merge(model)
    assert torch.allclose(model(TOKENS), before, atol=1e-12) and {n: p.shape for n, p in model.named_parameters()} == plain


def test_an_adapter_fits_one_base_only() -> None:
    a, b = random_transformer(1, context=16), random_transformer(2, context=16)
    own, other = base_digest(a), base_digest(b)
    adapt(a, ["query"], 2, 2.0, seed=0)
    state = adapter_state(a)
    assert len(state) == 4
    again = random_transformer(1, context=16)
    adapt(again, ["query"], 2, 2.0, seed=9)
    load_adapter(again, state, made_for=own, base=own)
    assert torch.equal(again(TOKENS), a(TOKENS))
    with refused("ADAPTER_REFUSED"):
        load_adapter(b, state, made_for=own, base=other)
    with refused("ADAPTER_REFUSED"):
        load_adapter(again, {}, made_for=own, base=own)


def test_settings_that_make_no_sense() -> None:
    model = random_transformer(1, context=16)
    for targets, rank in ((["nothing"], 2), ([], 2), (["query"], 0), (["query"], 65)):
        with refused("CONFIG_REFUSED"):
            adapt(model, targets, rank, 1.0, 0)
    with refused("QLORA_BLOCKED"):
        quantized()


def test_a_study_needs_a_gap_people_and_permission() -> None:
    request = Request("a" * 64, "b" * 64, "c" * 40, "c" * 64)
    today = may_start({"evidence": "synthetic", "scorers": {"wishes/1": {"ndcg": 0.99}}}, "wishes/1", request)
    against = today["against"]
    assert today["mayStart"] is False and isinstance(against, list) and len(against) == 3
    later = {"evidence": "measured-with-people", "scorers": {"wishes/1": {"ndcg": 0.8}}}
    assert may_start(later, "wishes/1", request, lambda r: Grant("g-1", r)) == {"mayStart": True, "against": []}
