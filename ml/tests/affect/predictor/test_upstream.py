"""Interoperability with the sensory and ratings providers from this checkout."""

from typing import Any

import pytest

from scenographist_ml.affect import features, ratings
from scenographist_ml.affect.predictor.adapters import measurements, ordinal_counts
from scenographist_ml.affect.schema import read_exposure
from scenographist_ml.canonical import canonical
from scenographist_ml.errors import Refusal

from ..features import test_features as feature_fixture
from ..ratings.test_ratings import populate


def test_consumes_actual_aff05_measurement_report() -> None:
    binding, dimensions = feature_fixture.scenario()
    fragments = {"lighting": feature_fixture.pack(binding, "lighting", {"kind": "target", "input": {"dimmerFraction": 0.25}}, basis="authored")}
    report = features.extract_features(binding, dimensions, fragments, authorize=feature_fixture.allow_fixture)
    projected = measurements(report, binding.context, verified=lambda e, sha: e == binding.context and sha == report.digest(), synthetic=True)
    # An authored setting has a different quantity and cannot substitute for measured or simulated illuminance.
    assert projected == ({"enclosureVolume": None, "illuminance": None, "soundLevel": None, "cueDensity": None}, report.digest())


def test_consumes_actual_aff07_private_custody_output() -> None:
    ledger, clock = populate()
    clock.now = ledger.study.protocol.collect_until_ms
    report = ratings.summarize(ledger)
    body: dict[str, Any] = report.json()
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
