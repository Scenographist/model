"""Emit the portfolio report from a current observation and synthetic cases."""

import argparse
import sys
from pathlib import Path
from typing import Any

from ...canonical import MAX_JSON_BYTES, canonical, parse_json
from ...errors import Refusal
from .report import build_report


def _read(path: Path) -> Any:
    with path.open("rb") as stream:
        return parse_json(stream.read(MAX_JSON_BYTES + 1))


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--observation", required=True, type=Path)
    parser.add_argument("--cases", required=True, type=Path)
    args = parser.parse_args()
    try:
        report = build_report(_read(args.observation), _read(args.cases))
    except Refusal as error:
        print(error.code, file=sys.stderr)
        return 2
    except OSError:
        print("PORTFOLIO_INPUT_UNAVAILABLE", file=sys.stderr)
        return 2
    print(canonical(report))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
