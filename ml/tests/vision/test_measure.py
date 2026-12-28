import json
from dataclasses import replace
from pathlib import Path
from typing import Any

import pytest

from scenographist_ml.vision.measure import Measured, measure, page_unit, read_dimension
from scenographist_ml.vision.observe import Observation, Source

FILE = json.loads((Path(__file__).resolve().parents[3] / "contracts/ml/vision/measure-cases.v1.json").read_text())


@pytest.mark.parametrize("case", FILE["cases"], ids=lambda c: c["name"])
def test_shared_cases(case: dict[str, Any]) -> None:
    source = Source("a", "d" * 64, "png", 0, case["view"], "p")
    found = [Observation(i, "segment", label, ((a, b), (c, d)), FILE["sigma"], source, (0, 0, 0, 0)) for i, label, a, b, c, d in case["lines"]]
    found += [Observation(f"n{i}", "text", t, ((500, 20 * i),), FILE["sigma"], source, (0, 0, 0, 0)) for i, t in enumerate(case.get("notes", []))]
    m = measure(case["target"], case["axis"], found)
    if isinstance(m, Measured):
        assert m.metres == pytest.approx(case["metres"], abs=1e-9)
        assert m.witnesses and m.anchor not in m.witnesses and m.sigma > 0
    else:
        assert m.reason == case["reason"]


def test_dimensions() -> None:
    found = read_dimension("width 420 cm")
    assert found is not None and found[0] == "width" and found[1] == pytest.approx(4.2)
    for text in (
        "4",
        "4 yd",
        "",
        "width",
        "12'-13\"",
        "12'-6 5/4\"",
        "1/2 in",
        "12'6",
        "about 4 m",
        "4 m wide",
        "٤ m",
        "-4 m",
        "0 m",
        "4 m\n",
        "2000 m",
    ):
        assert read_dimension(text) is None, text


def test_feet_and_inches() -> None:
    texts = {
        "12'-6\"": 150,
        "12' 6 1/2\"": 150.5,
        "12' - 6\"": 150,
        "12 ft 6 in": 150,
        "12'": 144,
        "18 in": 18,
        "12\u20326\u2033": 150,
        "depth 3 ft": 36,
    }
    for text, inches in texts.items():
        found = read_dimension(text)
        assert found is not None and found[1] / 0.0254 == pytest.approx(inches), text
    assert [d[1] for d in (read_dimension("2400", "mm"), read_dimension("2.4", "m"), read_dimension("3 m", "mm")) if d] == pytest.approx(
        [2.4, 2.4, 3]
    )


def test_a_unit_that_only_a_recognizer_read_gives_no_unit() -> None:
    source = Source("a", "d" * 64, "png", 0, "plan", "p")
    note = Observation("n", "text", "All dimensions in mm", ((0, 0),), 0.5, source, (0, 0, 0, 0), "page")
    assert page_unit([note]) == "mm"
    assert page_unit([replace(note, label_from="model", read_by="7" * 64)]) is None
