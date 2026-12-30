"""Reads the written requests of the routing check with the brief reader, for the comparison with the product's router (#399).

python -m scenographist_ml.evaluation.request_routing CASES WORLDS [WORLDS ...]

It prints one answer for each case: the reading, the edit that the planner would be given, and how long the reading took.
It doesn't look at what was expected.
"""

import json
import sys
from collections.abc import Mapping, Sequence
from pathlib import Path
from time import perf_counter_ns
from typing import Any

from ..brief.cases import load, worlds
from ..brief.reader import Reading, ground
from ..brief.request import request, unsaid
from ..brief.world import World
from ..canonical import Json
from ..errors import Refusal, need

#: How often each request is read for the time. Every reading has to be the same.
TIMES = 20


def _edit(reading: Reading, world: World) -> dict[str, Json]:
    """The operations that the planner is offered. None of it is sent anywhere."""
    try:
        r = request(reading, world, "routing-check", "0" * 64, 0)
    except Refusal as e:
        return {"refused": e.code}
    offered = r.task.candidates
    return {
        "ops": [op.to_json() for c in offered for op in c.ops],
        "cues": {i: t for c in offered for i, t in c.cues.items()},
        "rules": [f"{k.kind} {' '.join(k.objects)}" for k in r.task.constraints],
        "unsaid": list(unsaid(reading)),
    }


def answer(case: Mapping[str, Any], known: Mapping[str, World]) -> dict[str, Json]:
    if case["world"] is None:
        # The reader has no way to say that there is no scene. That is a finding, and no reading.
        return {"id": case["id"], "reading": None, "edit": None, "ms": []}
    world, ms = known[case["world"]], []
    seen = ground(case["text"], case["locale"], world)
    for _ in range(TIMES):
        before = perf_counter_ns()
        again = ground(case["text"], case["locale"], world)
        ms.append(round((perf_counter_ns() - before) / 1e6, 4))
        need(again == seen, "ROUTING_REFUSED", "one request was read in two ways")
    edit = _edit(seen, world) if seen.status == "proceed" else None
    return {"id": case["id"], "reading": seen.to_json(), "digest": seen.digest(), "meaning": seen.meaning(), "edit": edit, "ms": [*ms]}


def main(argv: Sequence[str]) -> int:
    known = {k: w for path in argv[1:] for k, w in worlds(load(Path(path))).items()}
    print(json.dumps([answer(c, known) for c in load(Path(argv[0]))["cases"]], ensure_ascii=False, allow_nan=False))
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
