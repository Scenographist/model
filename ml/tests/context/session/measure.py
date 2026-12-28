"""`PYTHONPATH=src python -m tests.context.session.measure 1000 1199 > result.json`, from `ml/`. Prints counts and no text."""

import json
import os
import platform
import resource
import statistics
import sys
import time
from concurrent.futures import ProcessPoolExecutor

from .sequences import Result, Talk, run


def one(job: tuple[int, int]) -> dict[str, Result]:
    return run(*job)[1]


def speed(turns: int) -> dict[str, float]:
    talk = Talk(7)
    for _ in range(turns):
        talk.step()
    ms = []
    for _ in range(20):
        at = time.perf_counter()
        talk.ask("Where does the lamp hang?")
        ms.append((time.perf_counter() - at) * 1000)
    ms.sort()
    return {"turns": turns, "middle_ms": round(statistics.median(ms), 1), "p95_ms": round(ms[18], 1)}


def main(first: int, last: int) -> None:
    out: dict[str, object] = {"schema": "sceno.model.session-context-measured/v1", "seeds": [first, last], "made_up": True, "tokens": "estimate"}
    out["speed"] = [speed(n) for n in (5, 20, 50)]
    with ProcessPoolExecutor(min(4, os.cpu_count() or 1)) as pool:
        for turns in (5, 20, 50):
            results = list(pool.map(one, [(s, turns) for s in range(first, last + 1)], chunksize=5))
            full = sum(r["full-replay"].tokens for r in results)
            out[f"turns_{turns}"] = {
                kind: {
                    "conversations": len(results),
                    "mean_tokens": round(sum(r[kind].tokens for r in results) / len(results)),
                    "less_than_full_replay": round(1 - sum(r[kind].tokens for r in results) / full, 3),
                    "forbidden_facts_shown": sum(r[kind].forbidden for r in results),
                    "constraints_lost": sum(r[kind].lost for r in results),
                    "open_questions_lost": sum(r[kind].question_lost for r in results),
                    "disputes_one_sided": sum(r[kind].one_sided for r in results),
                }
                for kind in ("full-replay", "structured", "no-history")
            }
    out["peak_mb_with_the_test_program"] = resource.getrusage(resource.RUSAGE_SELF).ru_maxrss // 1024
    out["machine"] = f"{platform.machine()}, {os.cpu_count()} cores, Python {platform.python_version()}, shared"
    print(json.dumps(out, indent=2))


if __name__ == "__main__":
    main(int(sys.argv[1]), int(sys.argv[2]))
