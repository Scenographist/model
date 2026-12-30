"""Judges the runs of several arms and compares the pairs that somebody names (#344). It never starts a planner.

python -m scenographist_ml.evaluation.outcome_report <folder of the cases>      with the runs on standard input
"""

import json
import sys
from pathlib import Path

from ..canonical import parse_json
from .scene_outcomes import compare, load, report


def main() -> None:
    cases = load(Path(sys.argv[1]))
    asked = parse_json(sys.stdin.buffer.read())
    reports = [report(cases, run) for run in asked["runs"]]
    print(json.dumps({"reports": reports, "pairs": [compare(reports[a], reports[b]) for a, b in asked["pairs"]]}))


if __name__ == "__main__":
    main()
