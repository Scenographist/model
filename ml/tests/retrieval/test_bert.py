import json
import math
import pickle
from collections.abc import Callable
from dataclasses import replace
from pathlib import Path
from typing import Any

import numpy as np
import pytest
import torch
from numpy.typing import NDArray
from safetensors.torch import save
from tokenizers import Tokenizer, models, normalizers, pre_tokenizers, processors

from scenographist_ml.errors import Refusal
from scenographist_ml.retrieval import embed_texts, rerank
from scenographist_ml.retrieval.bert import BertCrossEncoder, BertEncoder, permit_from
from scenographist_ml.retrieval.wordpiece import WordPiece

from .helpers import CONFIG, NOW, WORDS, model, weights

type Array = NDArray[np.float64]


def reference(w: dict[str, torch.Tensor], ids: list[int], types: list[int]) -> Array:
    """The same network in plain NumPy and float64, one text at a time and without padding. Shares no code with the encoder."""
    v = {k: t.double().numpy() for k, t in w.items()}
    n, h, heads = len(ids), 32, 4

    def norm(name: str, x: Array) -> Array:
        centred = x - x.mean(1, keepdims=True)
        return np.asarray(centred / np.sqrt((centred**2).mean(1, keepdims=True) + 1e-12) * v[f"{name}.weight"] + v[f"{name}.bias"])

    x = (
        v["embeddings.word_embeddings.weight"][ids]
        + v["embeddings.position_embeddings.weight"][:n]
        + v["embeddings.token_type_embeddings.weight"][types]
    )
    x = norm("embeddings.LayerNorm", x)
    for i in range(2):
        at = f"encoder.layer.{i}."
        q, k, u = (x @ v[f"{at}attention.self.{p}.weight"].T + v[f"{at}attention.self.{p}.bias"] for p in ("query", "key", "value"))
        parts = []
        for head in range(heads):
            s = slice(head * h // heads, (head + 1) * h // heads)
            score = q[:, s] @ k[:, s].T / math.sqrt(h // heads)
            soft = np.exp(score - score.max(1, keepdims=True))
            parts.append(soft / soft.sum(1, keepdims=True) @ u[:, s])
        joined = np.concatenate(parts, 1)
        x = norm(f"{at}attention.output.LayerNorm", x + joined @ v[f"{at}attention.output.dense.weight"].T + v[f"{at}attention.output.dense.bias"])
        z = x @ v[f"{at}intermediate.dense.weight"].T + v[f"{at}intermediate.dense.bias"]
        gelu = z * 0.5 * (1 + np.vectorize(math.erf)(z / math.sqrt(2)))
        x = norm(f"{at}output.LayerNorm", x + gelu @ v[f"{at}output.dense.weight"].T + v[f"{at}output.dense.bias"])
    return np.asarray(x)


def opened(root: Path, permit: Any, **over: Any) -> BertEncoder:
    asked: dict[str, Any] = {"project": "synthetic", "epoch": 4, "now_ms": NOW} | over
    return BertEncoder(root, permit, **asked)


def test_the_network_agrees_with_a_second_one_in_every_row_of_a_padded_batch(tmp_path: Path) -> None:
    w, texts = weights(), ["lamp", "moving lamp on the stage (truss 3)", "a", "light, light, light"]
    permit = model(tmp_path, w)
    for pooling in ("cls", "mean"):
        encoder = opened(tmp_path, permit, pooling=pooling)
        rows = [encoder.tokenize(t) for t in texts]
        got = encoder.encode(rows)
        for vector, row in zip(got, rows, strict=True):
            state = reference(w, row, [0] * len(row))
            want = state[0] if pooling == "cls" else state.mean(0)
            assert np.abs(vector - want).max() < 1e-5


def test_the_pair_scorer_agrees_with_the_second_network(tmp_path: Path) -> None:
    w = weights(labels=1)
    scorer = BertCrossEncoder(tmp_path, model(tmp_path, w), project="synthetic", epoch=4, now_ms=NOW)
    words, texts = WordPiece.read("\n".join(WORDS).encode()), ["lamp", "a moving light on the truss"]
    for got, text in zip(scorer.score("light", texts), texts, strict=True):
        first, second = [2, *words.pieces("light"), 3], [*words.pieces(text), 3]
        state = reference(w, first + second, [0] * len(first) + [1] * len(second))[0]
        pooled = np.tanh(w["pooler.dense.weight"].double().numpy() @ state + w["pooler.dense.bias"].double().numpy())
        want = float(w["classifier.weight"].double().numpy()[0] @ pooled + float(w["classifier.bias"][0]))
        assert abs(float(got) - want) < 1e-5


@pytest.mark.parametrize(
    ("over", "asked"),
    [
        ({"project": "other"}, {}),
        ({}, {"project": "other"}),
        ({"epoch": 3}, {}),
        ({}, {"epoch": 5}),
        ({"expires_at_ms": NOW}, {}),
        ({"not_before_ms": NOW + 1}, {}),
        ({"files": ()}, {}),
    ],
)
def test_a_permit_that_does_not_fit_opens_nothing(
    tmp_path: Path, over: dict[str, Any], asked: dict[str, Any], monkeypatch: pytest.MonkeyPatch
) -> None:
    permit = model(tmp_path, **over)
    monkeypatch.setattr("scenographist_ml.retrieval.bert.read_file", lambda *_: pytest.fail("a file was opened"))
    with pytest.raises(Refusal, match="MODEL_NOT_ADMITTED"):
        opened(tmp_path, permit, **asked)


def test_without_a_permit_there_is_no_model_and_no_download(tmp_path: Path) -> None:
    with pytest.raises(Refusal, match="nothing is downloaded"):
        opened(tmp_path, None)


def test_files_that_are_not_the_permitted_ones(tmp_path: Path) -> None:
    permit = model(tmp_path)
    file = tmp_path / "model.safetensors"
    data = file.read_bytes()

    def refused(code: str) -> None:
        with pytest.raises(Refusal, match=code):
            opened(tmp_path, permit)

    file.write_bytes(data[:-1] + bytes([data[-1] ^ 1]))
    refused("ARTIFACT_DIGEST_MISMATCH")
    file.unlink()
    refused("ARTIFACT_UNREADABLE")
    (tmp_path / "elsewhere").write_bytes(data)
    file.symlink_to(tmp_path / "elsewhere")
    refused("ARTIFACT_UNREADABLE")
    with pytest.raises(Refusal, match="MEMORY_BUDGET_EXCEEDED"):
        opened(tmp_path, replace(permit, max_memory_bytes=1000))


def test_contents_that_are_permitted_and_still_wrong(tmp_path: Path) -> None:
    bad = weights()
    bad["embeddings.LayerNorm.bias"][0] = float("nan")
    wide = weights() | {"encoder.layer.1.output.dense.weight": torch.zeros(32, 65)}
    short = {k: v for k, v in weights().items() if "layer.1" not in k}
    config = json.dumps(CONFIG)
    cases: list[tuple[str, dict[str, bytes]]] = [
        ("NOT_FINITE", {"weights": save(bad)}),
        ("ARTIFACT_SHAPE_MISMATCH", {"weights": save(wide)}),
        ("ARTIFACT_SHAPE_MISMATCH", {"weights": save(short)}),
        ("DTYPE_REFUSED", {"weights": save({k: v.double() for k, v in weights().items()})}),
        ("ARTIFACT_FORMAT_REFUSED", {"weights": pickle.dumps({"a": 1})}),
        ("CONFIG_REFUSED", {"config": config.replace('"bert"', '"qwen3"').encode()}),
        ("CONFIG_REFUSED", {"config": config.replace('"hidden_size": 32', '"hidden_size": 10000000').encode()}),
        ("CONFIG_REFUSED", {"config": config.replace('"num_attention_heads": 4', '"num_attention_heads": 5').encode()}),
        ("JSON_REFUSED", {"config": b"not json"}),
        ("TOKENIZER_REFUSED", {"tokenizer": b"[PAD]\n[UNK]\n[CLS]\n[SEP]\nlamp\n"}),
        ("TOKENIZER_REFUSED", {"tokenizer": b"\xff\xfe\n" * 10}),
    ]
    for code, raw in cases:
        with pytest.raises(Refusal, match=code):
            opened(tmp_path, model(tmp_path, raw=raw))


def test_the_identity_names_every_part_and_says_fixture(tmp_path: Path) -> None:
    one = opened(tmp_path, model(tmp_path)).identity
    assert one.evidence == "fixture" and one.build.startswith("torch ")
    others = [opened(tmp_path, model(tmp_path, weights(1))).identity, opened(tmp_path, model(tmp_path), pooling="mean").identity]
    others += [opened(tmp_path, model(tmp_path), instruction="move").identity, opened(tmp_path, model(tmp_path, revision="1" * 40)).identity]
    assert len({i.digest for i in [one, *others]}) == 5


def test_word_pieces() -> None:
    words = WordPiece.read("\n".join(WORDS).encode())

    def spelled(text: str) -> list[str]:
        return [WORDS[i] for i in words.pieces(text)]

    assert spelled("Staging  LAMP\n") == ["s", "##t", "##a", "##g", "##ing", "lamp"]
    assert spelled("Über_move") == ["uber", "_", "move"]
    assert spelled("灯 lamp😀") == ["[UNK]", "[UNK]"]
    assert spelled("[SEP]") == ["[UNK]", "s", "##e", "##p", "[UNK]"]
    assert spelled("a" * 101) == ["[UNK]"] and spelled(" \t\0\u200b") == []


def published(vocabulary: list[str], *, lower: bool = True, change: Callable[[dict[str, Any]], None] | None = None) -> bytes:
    """A tokenizer.json as the library itself writes it for a BERT."""
    ids = {w: i for i, w in enumerate(vocabulary)}
    made = Tokenizer(models.WordPiece(vocab=ids, unk_token="[UNK]", max_input_chars_per_word=100))  # noqa: S106
    made.normalizer = normalizers.BertNormalizer(lowercase=lower)
    made.pre_tokenizer = pre_tokenizers.BertPreTokenizer()
    made.post_processor = processors.TemplateProcessing(
        single="[CLS]:0 $A:0 [SEP]:0", pair="[CLS]:0 $A:0 [SEP]:0 $B:1 [SEP]:1", special_tokens=[(t, ids[t]) for t in ("[CLS]", "[SEP]")]
    )
    made.add_special_tokens(["[PAD]", "[UNK]", "[CLS]", "[SEP]", "[MASK]"])
    value = json.loads(made.to_str())
    if change:
        change(value)
    return json.dumps(value).encode()


ODD = [
    "Staging LAMP",
    "Über_move (light)",
    "灯lamp",
    "a\u0301b\u200bc",
    "e\u0378d",
    "ǅ ﬁ İ ß",
    "lamp\u00a0truss\u2028move",
    "\U000e0061 lamp \ufffd",
    "x" * 101,
]


def test_pieces_and_cut_are_those_of_the_published_file(tmp_path: Path) -> None:
    raw = published(WORDS)
    theirs = Tokenizer.from_str(raw.decode())
    theirs.enable_truncation(CONFIG["max_position_embeddings"])
    ours = opened(tmp_path, model(tmp_path, raw={"tokenizer": raw}, names={"tokenizer": "tokenizer.json"}))
    texts = [*ODD, "move the light on the stage " * 9]
    for text in texts:
        assert ours.tokenize(text)[:47] == theirs.encode(text).ids[:47], text
    made = embed_texts(ours, texts, long_text="cut")
    whole = [theirs.encode(t).ids for t in texts]
    assert made.cut == tuple(i for i, t in enumerate(texts) if len(ours.tokenize(t)) > 48) and len(texts) - 1 in made.cut
    assert np.allclose(made.matrix, embed_unit(ours, whole), atol=1e-6)
    # The list alone gives the same pieces, and still another identity, because it is another file.
    listed = opened(tmp_path, model(tmp_path))
    assert [listed.tokenize(t) for t in texts] == [ours.tokenize(t) for t in texts] and listed.identity.digest != ours.identity.digest
    assert "tokenizers 0." in ours.identity.build


def embed_unit(encoder: BertEncoder, rows: list[list[int]]) -> Any:
    out = np.concatenate([encoder.encode([r]) for r in rows])
    return out / np.linalg.norm(out, axis=1, keepdims=True)


def test_a_model_that_keeps_capitals_is_not_read_as_one_that_does_not() -> None:
    cased = [*WORDS, "Lamp", *"ABCDEFGHIJKLMNOPQRSTUVWXYZ"]
    with pytest.raises(Refusal, match="TOKENIZER_REFUSED"):
        WordPiece.read("\n".join(cased).encode())
    words = WordPiece.read(published(cased, lower=False), json=True)
    assert [cased[i] for i in words.pieces("Lamp lamp")] == ["Lamp", "lamp"]


@pytest.mark.parametrize(
    "change",
    [
        lambda v: v["model"].update(type="BPE"),
        lambda v: v["model"].update(max_input_chars_per_word=50),
        lambda v: v["model"]["vocab"].pop("lamp"),
        lambda v: v["model"]["vocab"].update(lamp="7"),
        lambda v: v["normalizer"].update(type="NFKC"),
        lambda v: v["normalizer"].update(clean_text=False),
        lambda v: v.update(normalizer=None),
        lambda v: v.update(pre_tokenizer={"type": "Whitespace"}),
        lambda v: v["added_tokens"].append({"id": WORDS.index("lamp"), "content": "lamp", "special": False}),
        lambda v: v["added_tokens"][0].update(id=9),
        lambda v: v["post_processor"]["single"].pop(),
        lambda v: v["post_processor"]["pair"][-1]["SpecialToken"].update(type_id=0),
        lambda v: v.pop("post_processor"),
    ],
)
def test_another_arrangement_is_refused(change: Callable[[dict[str, Any]], None]) -> None:
    with pytest.raises(Refusal, match="TOKENIZER_REFUSED"):
        WordPiece.read(published(WORDS, change=change), json=True)


@pytest.mark.parametrize("field", ["padding", "truncation", "special_ids"])
def test_unserved_published_tokenizer_settings_refuse(field: str) -> None:
    def change(value: dict[str, Any]) -> None:
        if field == "padding":
            value[field] = {
                "strategy": {"Fixed": 48},
                "direction": "Right",
                "pad_to_multiple_of": None,
                "pad_id": 0,
                "pad_type_id": 0,
                "pad_token": "[PAD]",
            }
        elif field == "truncation":
            value[field] = {"direction": "Left", "max_length": 16, "strategy": "LongestFirst", "stride": 0}
        else:
            value["post_processor"]["special_tokens"]["[SEP]"]["ids"] = [WORDS.index("lamp")]

    with pytest.raises(Refusal, match="TOKENIZER_REFUSED"):
        WordPiece.read(published(WORDS, change=change), json=True)


def test_half_a_character_is_refused_and_the_next_text_is_read(tmp_path: Path) -> None:
    encoder = opened(tmp_path, model(tmp_path))
    with pytest.raises(Refusal, match="TEXT_REFUSED"):
        encoder.tokenize("lamp \ud83d")
    assert encoder.tokenize("lamp")


def test_a_permit_from_the_channel_is_closed() -> None:
    good = {
        "grantSha256": "a" * 64,
        "model": "m",
        "revision": "0" * 40,
        "fixture": True,
        "project": "p",
        "purpose": "evaluation",
        "epoch": 1,
        "notBefore": 0,
        "expiresAt": 9,
        "maxMemoryBytes": 10,
        "files": [{"name": "config.json", "role": "config", "bytes": 1, "sha256": "b" * 64}],
    }
    assert permit_from(good).files[0].role == "config"
    changes: tuple[dict[str, Any], ...] = (
        {"url": "https://example.invalid"},
        {"purpose": "training"},
        {"epoch": True},
        {"files": [{}]},
        {"model": ""},
        {"fixture": "no"},
    )
    for change in changes:
        with pytest.raises(Refusal, match="PERMIT_REFUSED"):
            permit_from(good | change)


def test_only_a_question_gets_the_instruction(tmp_path: Path) -> None:
    plain, told = opened(tmp_path, model(tmp_path)), opened(tmp_path, model(tmp_path), instruction="move")
    assert told.tokenize("lamp") == plain.tokenize("lamp")
    assert told.tokenize("lamp", question=True) == plain.tokenize("move lamp")
    assert embed_texts(told, ["lamp"], questions=True).digest == embed_texts(plain, ["move lamp"]).digest


def test_a_scorer_asks_for_its_permit_too(tmp_path: Path) -> None:
    permit = model(tmp_path, labels=1)
    scorer = BertCrossEncoder(tmp_path, permit, project=permit.project, epoch=permit.epoch, now_ms=NOW)
    assert rerank(scorer, "lamp", ["move lamp"], project=permit.project, epoch=permit.epoch, now_ms=lambda: NOW).unscored == 0
    for project, epoch, now in (
        ("other", permit.epoch, NOW),
        (permit.project, permit.epoch + 1, NOW),
        (permit.project, permit.epoch, permit.expires_at_ms),
    ):
        clock = iter([now])
        with pytest.raises(Refusal, match="MODEL_NOT_ADMITTED"):
            rerank(scorer, "lamp", ["move lamp"], project=project, epoch=epoch, now_ms=clock.__next__)
