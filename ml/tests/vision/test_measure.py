import json
from pathlib import Path
from typing import Any

import pytest

from scenographist_ml.vision.measure import Measured, measure, read_dimension
from scenographist_ml.vision.observe import Observation, Source

FILE = json.loads((Path(__file__).resolve().parents[3] / "contracts/ml/vision/measure-cases.v1.json").read_text())


@pytest.mark.parametrize("case", FILE["cases"], ids=lambda c: c["name"])
def test_shared_cases(case: dict[str, Any]) -> None:
    source = Source("a", "d" * 64, "png", 0, case["view"], "p")
    found = [Observation(i, "segment", label, ((a, b), (c, d)), FILE["sigma"], source, (0, 0, 0, 0)) for i, label, a, b, c, d in case["lines"]]
    m = measure(case["target"], case["axis"], found)
    if isinstance(m, Measured):
        assert m.metres == pytest.approx(case["metres"], abs=1e-9)
        assert m.witnesses and m.anchor not in m.witnesses and m.sigma > 0
    else:
        assert m.reason == case["reason"]


def test_dimensions() -> None:
    found = read_dimension("width 420 cm")
    assert found is not None and found[0] == "width" and found[1] == pytest.approx(4.2)
    for text in ("4", "4 ft", "about 4 m", "4 m wide", "٤ m", "-4 m", "0 m", "4 m\n", "2000 m"):
        assert read_dimension(text) is None, text
