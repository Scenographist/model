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

    return dict(times())


def _review(root: Path, product: Path | None, check: bool, measure: bool) -> dict[str, object]:
    from .evaluation.review import WHERE, samples, times  # noqa: PLC0415
    from .runtime.artifacts import pretty  # noqa: PLC0415

    if measure:
        return dict(times())
    if product is None:
        raise Refusal("PRODUCT_MISSING", "name a checkout of the product with --product. Its thresholds are read from there")
    if not (root / WHERE / "plan.v1.json").is_file():
        raise Refusal("NOT_IN_REPOSITORY", "run it in the repository, or name it with --root")
    out, where = samples(root, product), root / WHERE / "sample-reports.v1.json"
    if not check:
        where.write_bytes(pretty(out))
    elif not where.is_file() or where.read_bytes() != pretty(out):
        raise Refusal("RESULTS_STALE", "run `sceno-ml review` and review the difference")
    return dict(out)


def _evaluate(root: Path, check: bool) -> dict[str, object]:
    from .evaluation.challenge import report  # noqa: PLC0415
    from .evaluation.compare import baselines  # noqa: PLC0415
    from .runtime.artifacts import pretty  # noqa: PLC0415

    where = root / "contracts/ml/scene-cue"
    if not where.is_dir():
        raise Refusal("NOT_IN_REPOSITORY", "run it in the repository, or name it with --root")
    results = {"baseline-results.v1.json": baselines(), "challenge-results.v1.json": report()}
    for name, out in results.items():
        if not check:
            (where / name).write_bytes(pretty(out))
        elif not (where / name).is_file() or (where / name).read_bytes() != pretty(out):
            raise Refusal("RESULTS_STALE", "run `sceno-ml evaluate` and review the difference")
    return {**results["baseline-results.v1.json"], "challenge": results["challenge-results.v1.json"]}


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(prog="sceno-ml", description=__doc__)
    sub = parser.add_subparsers(dest="command", required=True)
    sub.add_parser("doctor", help="what this machine can run")
    sub.add_parser("smoke", help="run real tensors on the CPU and compare with NumPy")
    review = sub.add_parser("review", help="run a blind review with invented people, and the product's release rule on it")
    review.add_argument("--root", type=Path, default=Path(), help="the repository")
    review.add_argument("--product", type=Path, help="a checkout of the product, for its thresholds")
    review.add_argument("--check", action="store_true")
    review.add_argument("--times", action="store_true", help="measure packets of three sizes instead")
    data = sub.add_parser("dataset", help="write the committed synthetic fixture, or check it")
    data.add_argument("--root", type=Path, default=Path(), help="the repository")
    data.add_argument("--check", action="store_true")
    data.add_argument("--out", type=Path, help="write all samples and labels into this empty folder instead")
    sub.add_parser("times", help="measure how long each scorer takes here")
    scores = sub.add_parser("evaluate", help="run the baselines on the frozen data set")
    scores.add_argument("--root", type=Path, default=Path(), help="the repository")
    scores.add_argument("--check", action="store_true")
    args = parser.parse_args(argv)
    try:
        match args.command:
            case "doctor":
                out = _doctor()
            case "smoke":
                out = _smoke()
            case "review":
                out = _review(args.root, args.product, args.check, args.times)
            case "times":
                out = _times()
            case "evaluate":
                out = _evaluate(args.root, args.check)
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
