import builtins
import json
import subprocess
from typing import Any

import pytest

from scenographist_ml.canonical import digest_of
from scenographist_ml.errors import Refusal
from scenographist_ml.ingest import LIMITS, read_projection

from .helpers import CASES, NOW, projection, remade


@pytest.mark.parametrize("case", CASES["cases"], ids=lambda c: c["name"])
def test_the_shared_examples(case: dict[str, Any]) -> None:
    raw, project, use, now = case["text"].encode(), case.get("project", "synthetic"), case.get("use", "embed"), case.get("now", NOW)
    if case["refused"] is None:
        got = read_projection(raw, project=project, use=use, now_ms=now)
        assert (got.project, got.use) == (project, use)
        return
    with pytest.raises(Refusal) as caught:
        read_projection(raw, project=project, use=use, now_ms=now)
    assert caught.value.code == case["refused"]
    # A refusal may end up in a log.
    assert "Claim" not in str(caught.value) and "passwd" not in str(caught.value)


def test_the_content_arrives_unchanged() -> None:
    got = projection()
    assert [i.subject for i in got.items] == CASES["subjects"]
    assert {i.kind: i.verification for i in got.items} == {"claim": "unverified", "symbol": "source-text"}
    assert any("µm Toleranz 🎭" in i.text for i in got.items)
    symbol = next(i for i in got.items if i.kind == "symbol")
    assert (symbol.locator.source, symbol.locator.start_line, symbol.locator.end_line) == ("gpu/a.py", 1, 2)


@pytest.mark.parametrize("raw", [b"", b"[]", b"null", b"{}", b"\xff\xfe", b"[" * 100_000, b" " * (LIMITS["bytes"] + 1), b'{"a":NaN}'])
def test_garbage_is_a_refusal_and_never_another_error(raw: bytes) -> None:
    with pytest.raises(Refusal):
        read_projection(raw, project="synthetic", use="embed", now_ms=NOW)


def test_every_field_is_checked() -> None:
    """Each field of each level, set to each kind of wrong value: a refusal, or a value that the contract allows."""
    item = projection().items[0]
    assert item.sources
    good: dict[str, Any] = json.loads(CASES["cases"][0]["text"])
    loose = {"license", "conflictGroup", "revision", "canonicalId", "id", "subject", "source", "corrections"}
    for path in (
        [("top", k) for k in good if k not in ("digest", "items")]
        + [("item", k) for k in good["items"][0]]
        + [("locator", k) for k in good["items"][0]["locator"]]
    ):
        wrongs: tuple[Any, ...] = (None, True, -1, 1.5, "", [], {}, [None], [[]], {"a": 1}, "x" * 40_000)
        for wrong in wrongs:
            first = {**good["items"][0], "locator": dict(good["items"][0]["locator"])}
            top: dict[str, Any] = {}
            {"top": top, "item": first, "locator": first["locator"]}[path[0]][path[1]] = wrong
            try:
                read_projection(remade(**{"items": [first, *good["items"][1:]], **top}), project="synthetic", use="embed", now_ms=NOW)
            except Refusal:
                continue
            assert path[1] in loose or (path, wrong) == (("top", "fixture"), True), (path, wrong)


def test_reading_opens_nothing(monkeypatch: pytest.MonkeyPatch) -> None:
    raw = remade()

    def never(*_: object, **__: object) -> None:
        raise AssertionError("a projection must not open or start anything")

    monkeypatch.setattr(builtins, "open", never)
    monkeypatch.setattr(subprocess, "Popen", never)
    assert read_projection(raw, project="synthetic", use="embed", now_ms=NOW).digest == digest_of(
        {k: v for k, v in json.loads(raw).items() if k != "digest"}
    )
