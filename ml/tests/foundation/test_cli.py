import json
<<<<<<< HEAD
from pathlib import Path
=======
import sys
>>>>>>> origin/claude/215-ml-foundation

import pytest

from scenographist_ml.cli import main


def test_doctor_and_smoke(capsys: pytest.CaptureFixture[str]) -> None:
    assert main(["doctor"]) == 0
    doctor = json.loads(capsys.readouterr().out)
    assert doctor["trainedModel"] is None and doctor["devices"]["cpu"] == "available"
    assert main(["smoke"]) == 0
    receipt = json.loads(capsys.readouterr().out)
    assert receipt["evidence"] == "synthetic" and receipt["gradientError"] < receipt["limit"]


<<<<<<< HEAD
def test_a_refusal_is_an_exit_code(tmp_path: Path, capsys: pytest.CaptureFixture[str]) -> None:
    assert main(["dataset", "--check", "--root", str(tmp_path)]) == 1
    assert json.loads(capsys.readouterr().err)["refused"] == "FIXTURE_STALE"
=======
def test_a_refusal_is_an_exit_code(monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str]) -> None:
    monkeypatch.setattr("scenographist_ml.runtime.smoke.LIMIT", 0.0)
    assert main(["smoke"]) == 1
    assert json.loads(capsys.readouterr().err)["refused"] == "NOT_IN_AGREEMENT"


def test_a_smaller_installation_says_what_is_missing(monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str]) -> None:
    for name in [n for n in sys.modules if n.startswith("scenographist_ml.runtime")]:
        monkeypatch.delitem(sys.modules, name)
    monkeypatch.setitem(sys.modules, "torch", None)
    assert main(["doctor"]) == 1
    assert json.loads(capsys.readouterr().err)["refused"] == "LIBRARY_MISSING"
>>>>>>> origin/claude/215-ml-foundation
