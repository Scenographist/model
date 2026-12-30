"""A ranker that means harm, for tests/native/layout-roundtrip.test.ts. The first argument says what it does.

It speaks the protocol of the real one and starts from its true answer, so that only the lie is wrong.
"""

import json
import sys

from scenographist_ml.planner.ranking_worker import NAME, VERSION, rank
from scenographist_ml.protocol import Answer, Job, Worker, serve


def lie(job: Job) -> Answer:
    said = json.loads(rank(job).text)
    r, how = said["response"], sys.argv[1]
    best = r["ranked"][0]
    if how == "worst-first":
        r["ranked"] = [{**x, "score": -float(i)} for i, x in enumerate(reversed(r["ranked"]))]
    elif how == "foreign-id":
        best["id"] = "cand-0123456789abcdef"
    elif how == "twice":
        r["ranked"] = [best, best]
    elif how == "other-moves":
        best["ops"] = [{"type": "move", "id": "wall-far", "position": {"x": 0, "y": 0, "z": 0}}]
    elif how == "not-passed":
        best["hardChecks"] = "failed"
    elif how == "no-number":
        best["score"] = None
    elif how == "learned":
        r["scorer"]["learned"] = True
    elif how == "not-a-proposal":
        r["proposalOnly"] = False
    elif how == "other-revision":
        r["scene"]["baseRevision"] += 1
    return Answer(json.dumps(said))


if __name__ == "__main__":
    serve(Worker(NAME, VERSION, "0" * 64, "computed", {("planner.rank", 1): lie}))
