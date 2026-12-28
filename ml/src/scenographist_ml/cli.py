"""`sceno-ml`: offline commands. None of them downloads, trains or opens a model."""

import argparse
import json
import sys

from . import __version__
from .errors import Refusal


def _doctor() -> dict[str, object]:
    from .runtime.tensors import devices, environment  # noqa: PLC0415 - torch loads only when it is used

    return {"package": __version__, "environment": environment(), "devices": devices(), "trainedModel": None}


def _smoke() -> dict[str, object]:
    from .runtime.smoke import smoke  # noqa: PLC0415

    return smoke()


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(prog="sceno-ml", description=__doc__)
    sub = parser.add_subparsers(dest="command", required=True)
    sub.add_parser("doctor", help="what this machine can run")
    sub.add_parser("smoke", help="run real tensors on the CPU and compare with NumPy")
    args = parser.parse_args(argv)
    try:
        out = _doctor() if args.command == "doctor" else _smoke()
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
