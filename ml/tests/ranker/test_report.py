"""Costs, calibration and the last comparison. The weights are random numbers, written as if they had been learned."""

import json
from pathlib import Path
from typing import Any

import pytest

from scenographist_ml.canonical import parse_json
from scenographist_ml.cli import main
from scenographist_ml.data.files import frozen, read_manifest, read_split, write_dataset
from scenographist_ml.data.generate import generate
from scenographist_ml.data.labels import label
from scenographist_ml.data.splits import apart, build_manifest
from scenographist_ml.errors import Refusal
from scenographist_ml.planner.score import wishes
from scenographist_ml.ranker.checkpoint import save
from scenographist_ml.ranker.config import read_recipe
from scenographist_ml.ranker.loop import Progress
from scenographist_ml.ranker.model import build, parameters
from scenographist_ml.ranker.report import calibrate, calibrate_checkpoint, measure_checkpoint, read_calibration, throughput

CONFIGS = Path(__file__).resolve().parents[2] / "configs"
CODE = "c" * 40


@pytest.fixture(scope="module")
def made(tmp_path_factory: pytest.TempPathFactory) -> tuple[Path, Path, str]:
    """A data set, and random weights that claim to be trained. Only this test can write that: `train` can't."""
    root = tmp_path_factory.mktemp("report")
    samples = apart(generate(8, 1, "report"), "report")
    labels = {s.id: label(s) for s in samples}
    write_dataset(root / "data", samples, labels, build_manifest(samples, labels, "report"))
    r = read_recipe(parse_json((CONFIGS / "compact-set.v1.json").read_bytes()))
    m = save(root / "made-up", "trained", build(r.architecture, 1).state_dict(), r, code_revision=CODE,
             manifest_sha256=read_manifest(root / "data")["sha256"], grant="made-up-for-a-test", progress=Progress(1, 1, 1.0, 0))  # fmt: skip
    return root / "data", root / "made-up", str(m["sha256"])


def test_a_ranker_is_measured_only_after_its_margin_was_chosen(made: tuple[Path, Path, str]) -> None:
    data, where, digest = made
    with pytest.raises(FileNotFoundError):
        measure_checkpoint(where, digest, data)
    chosen: Any = calibrate_checkpoint(where, digest, data)
    # Random weights are right too rarely to be given a margin.
    assert chosen["margin"] is None and chosen["split"] == "validation" and chosen["tasks"] > 0
    with pytest.raises(Refusal, match="ARTIFACT_EXISTS"):
        calibrate_checkpoint(where, digest, data)
    found: Any = measure_checkpoint(where, digest, data)
    assert found["diagnostics"]["state"] == "objections" and found["split"] == "test" and found["parameters"] == parameters(build("compact-set/1", 1))
    own = next(v for k, v in found["report"]["scorers"].items() if k.startswith("compact-set"))
    # Without a margin it never answers, and that costs it every task that has an answer.
    assert own["ndcg"] == 0 and own["answeredFamilies"] == 0 and own["acceptedHardViolations"] == 0


def test_a_calibration_belongs_to_one_checkpoint(made: tuple[Path, Path, str], tmp_path: Path) -> None:
    with pytest.raises(Refusal, match="made for another"):
        read_calibration(made[1] / "calibration.json", "0" * 64)
    c = json.loads((made[1] / "calibration.json").read_text())
    (tmp_path / "c.json").write_text(json.dumps({**c, "margin": 0.0}))
    with pytest.raises(Refusal, match="it was changed"):
        read_calibration(tmp_path / "c.json", made[2])


def test_a_good_order_gets_a_margin() -> None:
    samples, labels, manifest = frozen()
    pairs = [(s, labels[s.id]) for s in samples[:80]]
    found: Any = calibrate(wishes_as_a_ranker(), {"sha256": "0" * 64, "kind": "trained"}, pairs, str(manifest["sha256"]))
    assert found["margin"] is not None and found["lower95"] >= 0.8 and found["temperature"] > 0 and found["right"] <= found["answered"]


def wishes_as_a_ranker() -> Any:
    def scorer(task: Any, candidates: Any) -> Any:
        return wishes(task, candidates)

    scorer.name = "wishes"  # type: ignore[attr-defined]
    return scorer


def test_throughput_counts_every_task() -> None:
    ticks = iter(float(i) for i in range(100))
    tasks = [s.task for s in frozen()[0][:10]]
    found: Any = throughput(build("pairwise-linear/1", 1), tasks, (1, 4), lambda: next(ticks))
    assert found == {"1": {"whole": 5, "network": 10}, "4": {"whole": 5, "network": 10}}


def test_the_commands(made: tuple[Path, Path, str], tmp_path: Path, capsys: pytest.CaptureFixture[str]) -> None:
    recipe = str(CONFIGS / "pairwise-linear.v1.json")
    assert main(["request", recipe, "--data", str(made[0]), "--revision", CODE, "--run", "ranker-run-1"]) == 0
    draft = json.loads(capsys.readouterr().out)
    assert draft["approvedBy"] is None and draft["request"]["dataManifestSha256"] == read_manifest(made[0])["sha256"]
    (tmp_path / "grant.json").write_text(json.dumps(draft))
    run = ["train", recipe, "--data", str(made[0]), "--revision", CODE, "--grant", str(tmp_path / "grant.json"), "--out", str(tmp_path / "out")]
    assert main(run) == 1 and json.loads(capsys.readouterr().err)["refused"] == "TRAINING_NOT_AUTHORIZED"
    assert not (tmp_path / "out").exists()
    assert len(read_split(made[0], "selection")) > 0
