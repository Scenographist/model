"""Expected texts were written by Node 22: `JSON.stringify(value)`, with keys sorted by the product's rule."""

import pytest

from scenographist_ml.canonical import canonical, digest_of, js_number, parse_json
from scenographist_ml.errors import Refusal


@pytest.mark.parametrize(("value", "text"), [
    (0.0, "0"), (-0.0, "0"), (2.0, "2"), (-1.5, "-1.5"), (0.1, "0.1"), (1e-6, "0.000001"), (1e-7, "1e-7"),
    (1.25e-9, "1.25e-9"), (123456789012345680000.0, "123456789012345680000"), (1e21, "1e+21"), (1.5e300, "1.5e+300"),
    (5e-324, "5e-324"), (0.30000000000000004, "0.30000000000000004"), (1234.5678, "1234.5678"), (100.0, "100"), (7, "7"),
])  # fmt: skip
def test_numbers_as_javascript_writes_them(value: float, text: str) -> None:
    assert js_number(value) == text


def test_object_keys_sort_by_utf16_unit() -> None:
    # U+1F600 is two units that start with D83D, which is below U+FF5E.
    assert canonical({"～": 1, "😀": 2, "b": [True, None], "a": 'é"\n'}) == '{"a":"é\\"\\n","b":[true,null],"😀":2,"～":1}'
    assert digest_of({"b": 1, "a": 2}) == digest_of({"a": 2, "b": 1})


@pytest.mark.parametrize("value", [float("nan"), float("inf"), 2**53])
def test_numbers_that_javascript_cannot_hold(value: float) -> None:
    with pytest.raises(Refusal):
        canonical(value)


@pytest.mark.parametrize("text", [
    '{"a":1,"a":2}', "[NaN]", "[1e999]", "[1,]", "[" * 65 + "]" * 65, b'"\xff"', '"' + "x" * 40 + '"',
])  # fmt: skip
def test_strict_json_refuses(text: str | bytes) -> None:
    with pytest.raises(Refusal) as caught:
        parse_json(text, max_bytes=140 if isinstance(text, str) and text[0] == "[" else 40)
    assert caught.value.code == "JSON_REFUSED"


def test_brackets_inside_text_are_not_depth() -> None:
    assert parse_json('["' + "[" * 200 + '\\"["]') == ["[" * 200 + '"[']
