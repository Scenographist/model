"""`sceno-ml`: offline commands. None of them downloads anything. Only `train` can train, and only under a signed permission."""

import argparse
import json
import sys
from collections.abc import Mapping
from pathlib import Path
from typing import Any

from . import __version__
from .errors import Refusal, need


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


def _kept(where: Path, documents: Mapping[str, Mapping[str, Any]], check: bool) -> str:
    """Writes documents that the code makes, or refuses when one of the committed ones is another."""
    files = {}
    for name, v in documents.items():
        # Hundreds of entries take one line each.
        many = {**v, "entries": 0} if "entries" in v else v
        text = json.dumps(many, indent=1) + "\n"
        if many is not v:
            lines = ",\n  ".join(json.dumps(e, separators=(",", ":")) for e in v["entries"])
            text = text.replace('"entries": 0', f'"entries": [\n  {lines}\n ]')
        files[name] = text
    if check:
        changed = [n for n, text in files.items() if not (where / n).is_file() or (where / n).read_text() != text]
        need(not changed, "CONTRACT_CHANGED", f"{', '.join(changed)} is not what the code makes")
        return "checked"
    where.mkdir(parents=True, exist_ok=True)
    for n, text in files.items():
        (where / n).write_text(text)
    return "written"


def _in_repository(root: Path) -> Path:
    """Nothing is made or compared in a folder that has no contracts. Asked before any work."""
    if not (root / "contracts/ml/scene-cue").is_dir():
        raise Refusal("NOT_IN_REPOSITORY", "run it in the repository, or name it with --root")
    return root


def _expert(root: Path, check: bool) -> dict[str, object]:
    """Compiles the made-up expert edits and keeps what it gives, or compares."""
    import tempfile  # noqa: PLC0415

    from .canonical import parse_json  # noqa: PLC0415
    from .data.expert_fixture import write  # noqa: PLC0415
    from .data.expert_pairs import export  # noqa: PLC0415

    where = _in_repository(root) / "contracts/ml/expert-pairs"
    with tempfile.TemporaryDirectory() as scratch:
        intake, rights = write(Path(scratch) / "in")
        manifest, receipt = export(Path(scratch) / "in", Path(scratch) / "out", intake, rights)
        listed = parse_json((Path(scratch) / "in/intake.json").read_bytes())
    files = {"intake.v1.json": listed, "manifest.v1.json": manifest, "receipt.v1.json": receipt}
    done = _kept(where, files, check)
    return {done: sorted(files), "synthetic": True, "totals": receipt["totals"], "refused": receipt["refused"]}


def _curriculum(root: Path, check: bool) -> dict[str, object]:
    """Makes the rooms of all six fields and keeps the manifest and the report, or compares."""
    from .curriculum import build  # noqa: PLC0415

    where = _in_repository(root) / "contracts/evaluation/domain-curriculum"
    found = build.everything()
    manifest = build.manifest(found)
    files = {"manifest.v1.json": manifest, "report.v1.json": build.report(found, str(manifest["sha256"]))}
    done = _kept(where, files, check)
    return {done: sorted(files), "manifestSha256": manifest["sha256"], "counts": manifest["counts"]}


def _relational(root: Path) -> dict[str, object]:
    """Lists for learning of the curriculum, and for the cost the frozen validation split and rooms full of things."""
    from concurrent.futures import ProcessPoolExecutor  # noqa: PLC0415

    import torch  # noqa: PLC0415

    from .canonical import parse_json  # noqa: PLC0415
    from .curriculum import build, domains, twins  # noqa: PLC0415
    from .data.files import frozen  # noqa: PLC0415
    from .relational import study  # noqa: PLC0415

    _in_repository(root)
    torch.set_num_threads(1)
    rooms = [(d, w) for d in domains.DOMAINS for w in range(build.WORLDS) if build.split(d, w) == "train"]
    with ProcessPoolExecutor(4) as pool:
        found = [c for cs in pool.map(twins.cases, *zip(*rooms, strict=True)) for c in cs]
    lists = [
        (c.sample.task, {i: int(i in c.decision.best) for i in c.by_rules})
        for c in found if c.change not in build.NOT_IN_THE_RULES and c.decision.expected == "rank"
    ]  # fmt: skip
    samples, labels, manifest = frozen()
    entries: Any = manifest["entries"]
    chosen = {e["id"] for e in entries if e["split"] == "validation"}
    small = [s.task for s in samples if s.id in chosen and labels[s.id].expected == "rank"]
    large = [c.sample.task for c in found if c.scale == "large"]
    limits = parse_json((root / "contracts/ml/relational/gate.v1.json").read_bytes())
    return dict(study.study(lists, {"small": small, "large": large}, limits))


def _optimize(root: Path, against: Path | None, turns: int) -> dict[str, object]:
    """The network in other arithmetic, one gradient through another process, and with `against` old code and new."""
    import torch  # noqa: PLC0415

    from .canonical import parse_json  # noqa: PLC0415
    from .data.files import frozen  # noqa: PLC0415
    from .optimization import handover, measure, variants  # noqa: PLC0415

    _in_repository(root)
    out: dict[str, object] = {}
    if against:
        out["decisions"] = measure.compare(root, against.resolve(), Path(__file__).resolve().parents[1], turns)
    samples, labels, manifest = frozen()
    entries: Any = manifest["entries"]
    chosen = {e["id"] for e in entries if e["split"] == "validation"}
    pairs = [(s.task, labels[s.id]) for s in samples if s.id in chosen and labels[s.id].expected == "rank"]
    torch.set_num_threads(1)
    out["network"] = variants.study(pairs, parse_json((root / measure.GATE).read_bytes()))
    out["threads"] = variants.threads_and_sizes()
    out["oneGradient"] = [handover.handover(threads=n) for n in (1, 4)]
    return out


def _glass(root: Path, solver: Path, sha256: str, check: bool) -> dict[str, object]:
    """Asks the native program about every line of sight of the curriculum, and keeps the ledger or compares."""
    from concurrent.futures import ProcessPoolExecutor  # noqa: PLC0415

    from .curriculum import build, glass  # noqa: PLC0415

    home = _in_repository(root) / "contracts/evaluation"
    manifest = json.loads((home / "domain-curriculum/manifest.v1.json").read_text())
    split = {e["id"]: e["split"] for e in manifest["entries"]}
    rooms = build.everything()
    parts = [rooms[i::4] for i in range(4)]
    with ProcessPoolExecutor(4) as pool:
        found = [e for part in pool.map(glass.compare, [solver] * 4, [sha256] * 4, parts) for e in part]
    order = {c.sample.id: n for n, c in enumerate(rooms)}
    found.sort(key=lambda e: order[e.case.sample.id])
    ledger = glass.ledger(found, manifest["sha256"], split)
    done = _kept(home / "glass-visibility", {"ledger.v1.json": ledger}, check)
    return {done: ["ledger.v1.json"], "sha256": ledger["sha256"], "outcomes": ledger["outcomes"]}


def _times() -> dict[str, object]:
    from .evaluation.compare import times  # noqa: PLC0415
    from .ranker.model import build  # noqa: PLC0415
    from .ranker.scorer import LearnedScorer  # noqa: PLC0415

    # The time does not depend on what the numbers are, so random ones will do.
    rankers = {f"{a}:random-weights": LearnedScorer(build(a, 1), "random") for a in ("pairwise-linear/1", "compact-set/1")}
    return dict(times(rankers))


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

    where = _in_repository(root) / "contracts/ml/scene-cue"
    results = {"baseline-results.v1.json": baselines(), "challenge-results.v1.json": report()}
    for name, out in results.items():
        if not check:
            (where / name).write_bytes(pretty(out))
        elif not (where / name).is_file() or (where / name).read_bytes() != pretty(out):
            raise Refusal("RESULTS_STALE", "run `sceno-ml evaluate` and review the difference")
    return {**results["baseline-results.v1.json"], "challenge": results["challenge-results.v1.json"]}


def _rehearse(recipe: Path) -> dict[str, object]:
    import tempfile  # noqa: PLC0415

    from .canonical import parse_json  # noqa: PLC0415
    from .data.files import frozen, write_dataset  # noqa: PLC0415
    from .ranker.config import read_recipe  # noqa: PLC0415
    from .ranker.train import rehearse  # noqa: PLC0415

    with tempfile.TemporaryDirectory() as where:
        write_dataset(Path(where), *frozen())
        return dict(rehearse(Path(where), read_recipe(parse_json(recipe.read_bytes()))))


def _recipe(path: Path) -> Any:
    from .canonical import parse_json  # noqa: PLC0415
    from .ranker.config import read_recipe  # noqa: PLC0415

    return read_recipe(parse_json(path.read_bytes()))


def _request(args: argparse.Namespace) -> dict[str, object]:
    from .ranker.authority import draft  # noqa: PLC0415
    from .ranker.train import request_for  # noqa: PLC0415

    recipe = _recipe(args.recipe)
    return dict(draft(request_for(args.data, recipe, args.revision, args.resume_sha256, args.run), recipe))


def _train(args: argparse.Namespace) -> dict[str, object]:
    import signal  # noqa: PLC0415

    from .canonical import parse_json  # noqa: PLC0415
    from .ranker import (  # noqa: PLC0415
        authority,
        lifecycle,
        train,
    )
    from .ranker.checkpoint import read_manifest  # noqa: PLC0415
    from .ranker.model import build, parameters  # noqa: PLC0415

    recipe, asked = _recipe(args.recipe), set[int]()
    for number in (signal.SIGINT, signal.SIGTERM):
        signal.signal(number, lambda n, _: asked.add(n))
    # Ctrl+C cancels at the next step. A request to end, as from a scheduler, pauses after the epoch.
    signals = train.Signals(cancelled=lambda: signal.SIGINT in asked, paused=lambda: signal.SIGTERM in asked)
    size = parameters(build(recipe.architecture, recipe.seed))
    verifier = authority.signed(parse_json(args.grant.read_bytes()), recipe, authority.REVIEWED_AUTHORITY, parameters=size)
    out = train.train(args.data, args.out, recipe, args.revision, verifier=verifier, resume=args.resume, resume_sha256=args.resume_sha256,
                      signals=signals)  # fmt: skip
    p = out.progress
    state = lifecycle.history(args.out)[-1].state
    # Only a finished run has a result. The others have epochs to go on from, or nothing.
    where = args.out / "best" if state == "finished" else max(args.out.glob("epoch-*"), default=None)
    return {"stop": out.stop, "epochs": p.epoch, "steps": p.step, "bestValidationLoss": p.best, "bestEpoch": p.best_epoch, "seconds": p.seconds,
            "state": state,
            "checkpoint": str(where) if where else None, "checkpointSha256": read_manifest(where)["sha256"] if where else None}  # fmt: skip


def _after(args: argparse.Namespace) -> dict[str, object]:
    from .ranker import report  # noqa: PLC0415

    if args.command == "cost":
        return dict(report.measure_untrained(_recipe(args.recipe).architecture))
    use = report.calibrate_checkpoint if args.command == "calibrate" else report.measure_checkpoint
    return dict(use(args.checkpoint, args.sha256, args.data))


def _plan_check(args: argparse.Namespace) -> dict[str, object]:
    from .planner.check import measure  # noqa: PLC0415
    from .planner.solver import NativeSolver  # noqa: PLC0415

    return dict(measure(NativeSolver(args.solver, args.solver_sha256), args.tasks))


def _plan_serve(args: argparse.Namespace) -> dict[str, object]:
    from .planner.proposing import describe, serve  # noqa: PLC0415
    from .planner.solver import NativeSolver  # noqa: PLC0415

    solver = NativeSolver(args.solver, args.solver_sha256)
    if args.describe:
        return describe(solver)
    # Its output is the channel, so nothing else is printed.
    serve(solver, args.build)
    raise SystemExit(0)


def _ranker_commands(sub: Any) -> None:
    recipe, data, revision = ("recipe", {"type": Path}), ("--data", {"type": Path, "required": True}), ("--revision", {"required": True})
    resume = ("--resume-sha256", {"help": "digest of the paused run to go on from"})
    checkpoint = ("checkpoint", {"type": Path}), ("sha256", {"help": "digest of its manifest"}), data
    own: dict[str, tuple[str, tuple[Any, ...]]] = {
        "request": ("print what an owner has to sign before a run, without any signature", (
            recipe, data, revision, resume, ("--run", {"required": True, "help": "name of the folder that the run will write"}),
        )),
        "train": ("train under a signed permission; refused without one", (
            recipe, data, revision, resume, ("--grant", {"type": Path, "required": True}), ("--out", {"type": Path, "required": True}),
            ("--resume", {"type": Path}),
        )),
        "calibrate": ("choose on the validation split when a trained ranker may answer", checkpoint),
        "measure": ("compare a trained ranker with the baselines on the test split", checkpoint),
        "cost": ("size, memory, speed and order of a ranker with random weights", (recipe,)),
    }  # fmt: skip
    for name, (text, arguments) in own.items():
        parser = sub.add_parser(name, help=text)
        for flag, options in arguments:
            parser.add_argument(flag, **options)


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
    expert = sub.add_parser("expert-pairs", help="compile the made-up expert edits into the committed contract, or check it")
    expert.add_argument("--root", type=Path, default=Path(), help="the repository")
    expert.add_argument("--check", action="store_true")
    rooms = sub.add_parser("curriculum", help="make the rooms of six fields of work and their twins, or check the committed manifest")
    rooms.add_argument("--root", type=Path, default=Path(), help="the repository")
    rooms.add_argument("--check", action="store_true")
    related = sub.add_parser("relational", help="cost and limits of the relational prototype with random weights. Nothing is trained")
    related.add_argument("--root", type=Path, default=Path(), help="the repository")
    faster = sub.add_parser("optimize", help="measure faster ways against the fixed gate. Random weights: nothing is trained")
    faster.add_argument("--root", type=Path, default=Path(), help="the repository")
    faster.add_argument("--against", type=Path, help="the `ml/src` folder of an older checkout")
    faster.add_argument("--turns", type=int, default=2)
    glass = sub.add_parser("glass-ledger", help="ask the native program about every line of sight of those rooms, or check the committed ledger")
    glass.add_argument("--root", type=Path, default=Path(), help="the repository")
    glass.add_argument("--solver", type=Path, required=True, help="the program sceno-native")
    glass.add_argument("--solver-sha256", required=True)
    glass.add_argument("--check", action="store_true")
    sub.add_parser("times", help="measure how long each scorer takes here")
    scores = sub.add_parser("evaluate", help="run the baselines on the frozen data set")
    scores.add_argument("--root", type=Path, default=Path(), help="the repository")
    scores.add_argument("--check", action="store_true")
    practice = sub.add_parser("rehearse", help="one epoch of forward and backward passes on random weights, without a step")
    practice.add_argument("recipe", type=Path)
    whole = sub.add_parser("plan-check", help="run the whole planner on synthetic tasks with the native solver")
    whole.add_argument("--tasks", choices=("validation", "test", "challenge"), default="validation")
    whole.add_argument("--solver", type=Path, required=True, help="the program sceno-native")
    whole.add_argument("--solver-sha256", required=True)
    server = sub.add_parser("plan-serve", help="answer planner questions on the internal channel, or describe what they need")
    server.add_argument("--solver", type=Path, required=True, help="the program sceno-native")
    server.add_argument("--solver-sha256", required=True)
    server.add_argument("--build", default="local", help="name of this build in the evidence")
    server.add_argument("--describe", action="store_true", help="print the profile and end")
    load = sub.add_parser("bench-data", help="time and memory of reading row by row against reading all at once, on copies of synthetic rows")
    load.add_argument("recipe", type=Path)
    load.add_argument("--scales", type=int, nargs="+", default=[1, 10])
    load.add_argument("--modes", choices=("eager", "streamed"), nargs="+", default=["eager", "streamed"])
    _ranker_commands(sub)
    args = parser.parse_args(argv)
    try:
        match args.command:
            case "doctor":
                out = _doctor()
            case "smoke":
                out = _smoke()
            case "expert-pairs":
                out = _expert(args.root, args.check)
            case "curriculum":
                out = _curriculum(args.root, args.check)
            case "relational":
                out = _relational(args.root)
            case "optimize":
                out = _optimize(args.root, args.against, args.turns)
            case "review":
                out = _review(args.root, args.product, args.check, args.times)
            case "glass-ledger":
                out = _glass(args.root, args.solver, args.solver_sha256, args.check)
            case "times":
                out = _times()
            case "evaluate":
                out = _evaluate(args.root, args.check)
            case "plan-check":
                out = _plan_check(args)
            case "plan-serve":
                out = _plan_serve(args)
            case "rehearse":
                out = _rehearse(args.recipe)
            case "bench-data":
                from .ranker.bench import bench  # noqa: PLC0415

                out = dict(bench(_recipe(args.recipe), tuple(args.scales), tuple(args.modes)))
            case "request":
                out = _request(args)
            case "train":
                out = _train(args)
            case "calibrate" | "measure" | "cost":
                out = _after(args)
            case _:
                out = _dataset(args.root, args.check, args.out)
    except Refusal as refusal:
        print(json.dumps({"refused": refusal.code, "message": refusal.message}), file=sys.stderr)
        return 1
    except ModuleNotFoundError as missing:
        # A smaller installation leaves whole libraries out. Another error in an import is a fault and stays one.
        if missing.name not in ("scipy", "torch", "pypdf", "cryptography"):
            raise
        print(json.dumps({"refused": "LIBRARY_MISSING", "message": f"{missing.name} is in another dependency group"}), file=sys.stderr)
        return 1
    print(json.dumps(out, indent=1))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
