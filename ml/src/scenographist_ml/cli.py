"""`sceno-ml`: offline commands. None of them downloads, trains or opens a model."""

import argparse
import json
import sys
from pathlib import Path

from . import __version__
from .errors import Refusal


def _doctor() -> dict[str, object]:
    from .runtime.tensors import devices, environment  # noqa: PLC0415 - torch loads only when it is used

    return {"package": __version__, "environment": environment(), "devices": devices(), "trainedModel": None}


def _smoke() -> dict[str, object]:
    from .runtime.smoke import smoke  # noqa: PLC0415

    return smoke()


def _dataset(root: Path, check: bool, out: Path | None) -> dict[str, object]:
    from .data.files import CONTRACTS, committed, frozen, write_dataset  # noqa: PLC0415

    if out:
        samples, labels, manifest = frozen()
        write_dataset(out, samples, labels, manifest)
        return {"written": str(out), "manifestSha256": manifest["sha256"], "counts": manifest["counts"]}

    where = root / CONTRACTS
    files = committed()
    stale = [n for n, b in files.items() if not (where / n).is_file() or (where / n).read_bytes() != b]
    if check and stale:
        raise Refusal("FIXTURE_STALE", f"{', '.join(stale)}: run `sceno-ml dataset` and review the difference")
    if not check:
        where.mkdir(parents=True, exist_ok=True)
        for n, b in files.items():
            (where / n).write_bytes(b)
    return {"files": {n: len(b) for n, b in files.items()}, "changed": [] if check else stale}


def _times() -> dict[str, object]:
    from .evaluation.compare import times  # noqa: PLC0415
    from .ranker.model import build  # noqa: PLC0415
    from .ranker.scorer import LearnedScorer  # noqa: PLC0415

    # The time does not depend on what the numbers are, so random ones will do.
    rankers = {f"{a}:random-weights": LearnedScorer(build(a, 1), "random") for a in ("pairwise-linear/1", "compact-set/1")}
    return dict(times(rankers))


def _evaluate(root: Path, check: bool) -> dict[str, object]:
    from .evaluation.compare import baselines  # noqa: PLC0415
    from .runtime.artifacts import pretty  # noqa: PLC0415

    out, where = baselines(), root / "contracts/ml/scene-cue/baseline-results.v1.json"
    if not check:
        where.write_bytes(pretty(out))
    elif not where.is_file() or where.read_bytes() != pretty(out):
        raise Refusal("RESULTS_STALE", "run `sceno-ml evaluate` and review the difference")
    return dict(out)


def _rehearse(recipe: Path) -> dict[str, object]:
    import tempfile  # noqa: PLC0415

    from .canonical import parse_json  # noqa: PLC0415
    from .data.files import frozen, write_dataset  # noqa: PLC0415
    from .ranker.config import read_recipe  # noqa: PLC0415
    from .ranker.train import rehearse  # noqa: PLC0415

    with tempfile.TemporaryDirectory() as where:
        write_dataset(Path(where), *frozen())
        return dict(rehearse(Path(where), read_recipe(parse_json(recipe.read_bytes()))))


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(prog="sceno-ml", description=__doc__)
    sub = parser.add_subparsers(dest="command", required=True)
    sub.add_parser("doctor", help="what this machine can run")
    sub.add_parser("smoke", help="run real tensors on the CPU and compare with NumPy")
    data = sub.add_parser("dataset", help="write the committed synthetic fixture, or check it")
    data.add_argument("--root", type=Path, default=Path(), help="the repository")
    data.add_argument("--check", action="store_true")
    data.add_argument("--out", type=Path, help="write all samples and labels into this empty folder instead")
    sub.add_parser("times", help="measure how long each scorer takes here")
    scores = sub.add_parser("evaluate", help="run the baselines on the frozen data set")
    scores.add_argument("--root", type=Path, default=Path(), help="the repository")
    scores.add_argument("--check", action="store_true")
    practice = sub.add_parser("rehearse", help="one epoch of forward and backward passes on random weights, without a step")
    practice.add_argument("recipe", type=Path)
    args = parser.parse_args(argv)
    try:
        match args.command:
            case "doctor":
                out = _doctor()
            case "smoke":
                out = _smoke()
            case "times":
                out = _times()
            case "evaluate":
                out = _evaluate(args.root, args.check)
            case "rehearse":
                out = _rehearse(args.recipe)
            case _:
                out = _dataset(args.root, args.check, args.out)
    except Refusal as refusal:
        print(json.dumps({"refused": refusal.code, "message": refusal.message}), file=sys.stderr)
        return 1
    except ModuleNotFoundError as missing:
        # A smaller installation leaves whole libraries out. Another error in an import is a fault and stays one.
        if missing.name not in ("scipy", "torch", "pypdf"):
            raise
        print(json.dumps({"refused": "LIBRARY_MISSING", "message": f"{missing.name} is in another dependency group"}), file=sys.stderr)
        return 1
    print(json.dumps(out, indent=1))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
