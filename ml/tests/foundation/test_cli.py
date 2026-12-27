import json

import pytest

from scenographist_ml.cli import main


def test_doctor_and_smoke(capsys: pytest.CaptureFixture[str]) -> None:
    assert main(["doctor"]) == 0
    doctor = json.loads(capsys.readouterr().out)
    assert doctor["trainedModel"] is None and doctor["devices"]["cpu"] == "available"
    assert main(["smoke"]) == 0
    receipt = json.loads(capsys.readouterr().out)
    assert receipt["evidence"] == "synthetic" and receipt["gradientError"] < receipt["limit"]


def test_a_refusal_is_an_exit_code(monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str]) -> None:
    monkeypatch.setattr("scenographist_ml.runtime.smoke.LIMIT", 0.0)
    assert main(["smoke"]) == 1
    assert json.loads(capsys.readouterr().err)["refused"] == "NOT_IN_AGREEMENT"
