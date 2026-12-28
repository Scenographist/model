"""Runs the whole pipeline on synthetic tasks with the real solver, and judges what comes out once more."""

import json
import time
from collections import Counter
from collections.abc import Mapping
from dataclasses import replace
from typing import Any

from ..canonical import Json, canonical
from ..data.challenge import challenges
from ..data.challenge import manifest as challenge_manifest
from ..data.files import frozen
from ..data.schema import Sample, judge, open_questions, read_candidate
from ..errors import need
from .baseline import revision_of
from .layout import MAX_FREEDOMS, Slide
from .pipeline import CUE_HANDOFF, Live, Outside, Request, run
from .solver import Solver

DOCUMENT = "0" * 64
#: How far an object may slide, in metres. The tasks don't say.
REACH = 3.0


def request_of(sample: Sample) -> Request | None:
    """What the written candidates of a task move becomes what the solver may move. Their places are not passed on."""
    task, by = sample.task, sample.task.scene.by_id()
    targets = dict.fromkeys(o.target for c in task.candidates for o in c.ops if o.type == "move" and not by[o.target].locked)
    cues = dict.fromkeys(i for c in task.candidates for i in c.cues if i in task.timing.cues and i not in task.timing.muted)
    # Where a written edit raises something, that thing may be raised or lowered, anywhere between floor and ceiling.
    lifted = {o.target for c in task.candidates for o in c.ops if o.type == "move" and isinstance(o.value, tuple) and o.target in by
              and o.value[1] != by[o.target].position[1]}  # fmt: skip
    slides = {i: Slide(REACH, None, (0.0, task.scene.bounds[2]) if i in lifted else None) for i in list(targets)[: MAX_FREEDOMS - 1]}
    shifts = dict.fromkeys(list(cues)[: MAX_FREEDOMS - len(slides)], (0, task.timing.duration - 1))
    if not slides and not shifts:
        return None
    may = {i: frozenset({"position"}) for i in slides}
    return Request("synthetic", replace(task, candidates=()), DOCUMENT, 1, may, slides, shifts)


def tasks_of(name: str) -> tuple[list[tuple[Sample, str, bool]], str]:
    """Tasks with their kind and whether an answer is expected, and the digest of the set that they are from."""
    if name == "challenge":
        return [(c.sample, str(c.sample.task_family), c.answer == "choose") for c in challenges()], str(challenge_manifest()["sha256"])
    samples, labels, manifest = frozen()
    rows: Any = manifest["entries"]
    entry: dict[str, Any] = {e["id"]: e for e in rows}
    own = [s for s in samples if entry[s.id]["split"] == name]
    return [(s, entry[s.id]["taskFamily"], labels[s.id].expected == "rank") for s in own], str(manifest["sha256"])


def measure(solver: Solver, name: str = "validation") -> dict[str, Json]:
    need(name in ("validation", "test", "challenge"), "PURPOSE_REFUSED", "one of validation, test and challenge")
    tasks, digest = tasks_of(name)
    counts = {f"{a} {b}": 0 for a in ("answerable", "unanswerable") for b in ("proposed", "by hand", "abstained", "refused")}
    ends: dict[str, Counter[str]] = {}
    refused: Counter[str] = Counter()
    times: list[float] = []
    broken = wrongly = skipped = shown = 0
    for s, kind, answerable in tasks:
        q = request_of(s)
        if q is None:
            skipped += 1
            continue
        live = Live(revision_of(q.task), DOCUMENT, 1)
        start = time.perf_counter()
        made = run(q, Outside(lambda live=live: live, lambda *_: "synthetic", solver))  # type: ignore[misc]
        times.append((time.perf_counter() - start) * 1000)
        p: Any = json.loads(canonical(made.to_json()))
        # A plan with a cue goes to a person (#342). It is a plan all the same, and is judged as one.
        by_hand = p["reason"] == CUE_HANDOFF
        status, found = "by hand" if by_hand else p["status"], p["handoff"]["candidateId"] if by_hand else p["candidateId"]
        end = status if found else f"{status}: {p['reason']}"
        ends.setdefault(kind, Counter())[end] += 1
        counts[f"{'answerable' if answerable else 'unanswerable'} {status}"] += 1
        evidence = p["evidence"]
        shown += len(evidence["candidates"])
        if evidence["ranking"]:
            refused.update(w["code"] for r in evidence["ranking"]["response"]["refused"] for w in r["witnesses"])
        if found:
            wrongly += not answerable
            chosen = next(r for r in evidence["ranking"]["response"]["ranked"] if r["id"] == found)
            broken += not _holds(q, chosen)
    need(times, "NOTHING_MEASURED", "no task has anything that may move")
    times.sort()
    return {
        "manifestSha256": digest, "split": name, "solver": {"id": solver.name, "sha256": solver.sha256}, "reachMetres": REACH,
        "tasks": len(times), "skipped": skipped, "counts": dict(counts), "ends": {k: dict(sorted(v.items())) for k, v in sorted(ends.items())},
        "candidatesRanked": shown, "solverLayoutsRefusedByHardChecks": dict(sorted(refused.items())),
        "proposalsThatBreakARule": broken, "proposalsWhereAbstentionWasExpected": wrongly,
        "latency": {"p50Ms": times[len(times) // 2], "p95Ms": times[min(len(times) - 1, int(len(times) * 0.95))], "maxMs": times[-1]},
    }  # fmt: skip


def journeys(solver: Solver) -> list[dict[str, Json]]:
    """The first proposal for each kind of task, as somebody who has to carry it out and take it back needs it."""
    out: dict[str, dict[str, Json]] = {}
    for name in ("validation", "challenge"):
        for s, kind, _ in tasks_of(name)[0]:
            q = request_of(s)
            if q is None or kind in out:
                continue
            live = Live(revision_of(q.task), DOCUMENT, 1)
            made = run(q, Outside(lambda live=live: live, lambda *_: "synthetic", solver))  # type: ignore[misc]
            by_hand = made.reason == CUE_HANDOFF
            if made.status == "proposed" or by_hand:
                body: Any = made.body
                out[kind] = {
                    "kind": kind, "scene": q.task.scene.to_json(), "cueTicks": dict(q.task.timing.cues), "byHand": by_hand,
                    "candidateId": body["handoff"]["candidateId"] if by_hand else body["candidateId"],
                    "edit": body["edit"], "cues": body["cues"], "wishes": body["wishes"],
                }  # fmt: skip
    return [out[k] for k in sorted(out)]


def _holds(q: Request, chosen: Mapping[str, Any]) -> bool:
    c = read_candidate({k: v for k, v in chosen.items() if k in ("id", "ops", "cues")})
    return judge(q.task, c).feasible and not open_questions(q.task, c)
