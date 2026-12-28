"""Judges edits against one file of cases, one process for all of them (#345). It is told operations, and never where they came from.

python -m scenographist_ml.evaluation.judge_edits <cases.json>      with [[operation, ...], ...] on standard input
"""

import json
import sys
from pathlib import Path

from .scene_outcomes import check_cases, judge, snapshot


def main(path: str) -> None:
    cases = check_cases(json.loads(Path(path).read_text()))
    (case,) = cases["cases"]
    about = {"kind": "edit", "revision": case["scene"]["revision"], "sceneSha256": snapshot(case)}
    verdicts = [judge(cases, case["id"], {**about, "ops": ops}) for ops in json.load(sys.stdin)]
    json.dump([{"verdict": v["verdict"], "layer": v["layer"], "code": v["code"], "conditions": v["conditions"]} for v in verdicts], sys.stdout)


if __name__ == "__main__":
    main(sys.argv[1])
