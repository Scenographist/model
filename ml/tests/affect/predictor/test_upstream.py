"""Interoperability with the exact parallel upstream provider drafts."""

import importlib
import os
import runpy
from pathlib import Path
from typing import Any

import pytest

from scenographist_ml.affect.predictor.adapters import measurements, ordinal_counts
from scenographist_ml.affect.schema import read_exposure
from scenographist_ml.canonical import canonical
from scenographist_ml.errors import Refusal
from tests.affect.study import helpers


@pytest.fixture
def upstream(monkeypatch: pytest.MonkeyPatch) -> Path:
    if not (prefix := os.environ.get("SCENO_AFFECT_PREDICTOR_UPSTREAM")):
        pytest.skip("exact source drafts for sensory features and ratings are optional")
    result = Path(prefix).resolve(strict=True)
    package = importlib.import_module("scenographist_ml.affect")
    monkeypatch.setattr(package, "__path__", [*package.__path__, str(result / "ml/src/scenographist_ml/affect")])
    return result


def test_consumes_actual_aff05_measurement_report(upstream: Path) -> None:
    features = importlib.import_module("scenographist_ml.affect.features")
    fixture = runpy.run_path(str(upstream / "ml/tests/affect/features/test_features.py"))
    binding, dimensions = fixture["scenario"]()
    fragments = {"lighting": fixture["pack"](binding, "lighting", {"kind": "target", "input": {"dimmerFraction": 0.25}}, basis="authored")}
    report = features.extract_features(binding, dimensions, fragments, authorize=fixture["allow_fixture"])
    projected = measurements(report, binding.context, verified=lambda e, sha: e == binding.context and sha == report.digest(), synthetic=True)
    # An authored setting has a different quantity and cannot substitute for measured or simulated illuminance.
    assert projected == ({"enclosureVolume": None, "illuminance": None, "soundLevel": None, "cueDensity": None}, report.digest())


def test_consumes_actual_aff07_private_custody_output(upstream: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    ratings = importlib.import_module("scenographist_ml.affect.ratings")
    with monkeypatch.context() as patch:
        patch.setattr(helpers, "ROOT", upstream / "contracts/experience/affect")
        paths = runpy.run_path(str(upstream / "ml/tests/affect/ratings/test_ratings.py"))
    ledger, clock = paths["populated"].__wrapped__()
    clock.now = ledger.study.protocol.collect_until_ms
    report = ratings.summarize(ledger)
    body = report.json()
    cell = next(
        c for c in body["cells"] if c["construct"] == "valence" and c["occasion"] == "end" and c["exposure"]["scenario"]["id"] == "desktop-reference"
    )
    e = read_exposure(canonical(cell["exposure"]))
    args: dict[str, Any] = {
        "exposure": e,
        "construct": "valence",
        "occasion": "end",
        "locale": cell["locale"],
        "levels": ("1", "2", "3", "4", "5"),
        "minimum": 10,
        "synthetic": True,
        "verified": lambda scope, sha: scope == e and sha == body["sha256"],
    }
    projected = ordinal_counts(report, **args)
    assert projected is not None and projected[0] == (10, 0, 12, 0, 10)
    clock.authorized = False
    with pytest.raises(Refusal):
        ordinal_counts(report, **args)
