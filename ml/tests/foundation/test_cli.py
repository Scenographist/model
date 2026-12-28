import json
import sys
from pathlib import Path

import pytest

from scenographist_ml.cli import main


def test_doctor_and_smoke(capsys: pytest.CaptureFixture[str]) -> None:
    assert main(["doctor"]) == 0
    doctor = json.loads(capsys.readouterr().out)
    assert doctor["trainedModel"] is None and doctor["devices"]["cpu"] == "available"
    assert main(["smoke"]) == 0
    receipt = json.loads(capsys.readouterr().out)
    assert receipt["evidence"] == "synthetic" and receipt["gradientError"] < receipt["limit"]


def test_the_whole_data_set_is_written_once(tmp_path: Path, capsys: pytest.CaptureFixture[str]) -> None:
    assert main(["dataset", "--out", str(tmp_path / "d")]) == 0
    written = json.loads(capsys.readouterr().out)
    assert len((tmp_path / "d/samples-test.jsonl").read_text().splitlines()) == written["counts"]["splits"]["test"]
    assert main(["dataset", "--out", str(tmp_path / "d")]) == 1
    assert json.loads(capsys.readouterr().err)["refused"] == "DATASET_EXISTS"


def test_a_refusal_is_an_exit_code(tmp_path: Path, capsys: pytest.CaptureFixture[str]) -> None:
    assert main(["dataset", "--check", "--root", str(tmp_path)]) == 1
    assert json.loads(capsys.readouterr().err)["refused"] == "FIXTURE_STALE"


def test_a_smaller_installation_says_what_is_missing(monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str]) -> None:
    for name in [n for n in sys.modules if n.startswith("scenographist_ml.runtime")]:
        monkeypatch.delitem(sys.modules, name)
    monkeypatch.setitem(sys.modules, "torch", None)
    assert main(["doctor"]) == 1
    assert json.loads(capsys.readouterr().err)["refused"] == "LIBRARY_MISSING"


@pytest.mark.parametrize("command", ["evaluate", "expert-pairs", "curriculum", "optimize", "relational"])
def test_outside_of_the_repository(command: str, tmp_path: Path, capsys: pytest.CaptureFixture[str]) -> None:
    assert main([command, "--root", str(tmp_path)]) == 1
    assert json.loads(capsys.readouterr().err)["refused"] == "NOT_IN_REPOSITORY"
    assert not list(tmp_path.iterdir())
