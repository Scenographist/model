"""The planner that exists, as an arm of `scene_outcomes` (#344). One task in, one answer out, in a process of its own.

It reads a task, the same request in the planner's own words, and nothing else. It never imports the judge or the cases.
The words of the request stay unread: nothing here reads free text yet (#340), so somebody typed it first.

  careful   answers only when the typed form holds the whole request. Otherwise it asks.
  willing   plans whatever may move, and says nothing about the parts that it could not take in.

    python -m scenographist_ml.evaluation.outcome_arms <solver> <sha256 of it>      with one question on standard input
"""

import json
import subprocess
import sys
import time
from collections.abc import Mapping
from pathlib import Path
from typing import Any, cast

from ..canonical import digest_of, parse_json
from ..context import read_context
from ..data.scene import TICKS_PER_SECOND, Scene, SceneObject, read_constraint
from ..data.schema import Objective, Task, Timing
from ..errors import Refusal, need
from ..planner import solver as native
from ..planner.baseline import revision_of
from ..planner.layout import Search, Slide
from ..planner.pipeline import Live, Outside, Request, run

PROJECT, EPOCH, NOW_MS = "outcomes", 1, 1_766_750_400_000
#: Why there is no edit, in the words of an answer. Whatever is not here is a question.
DECLINED = {"proved-infeasible": "impossible", "OBJECT_LOCKED": "protected", "NOT_PERMITTED": "protected"}


def scene_of(task: Mapping[str, Any]) -> Scene:
    s = task["scene"]
    # Everything is one group without parents, so that the hard checks look at every pair of bodies.
    return Scene(s["id"], s["revision"], "stage", tuple(s["bounds"]), tuple(
        SceneObject(o["id"], None, o["id"], "set", "", o["kind"], {}, tuple(o["at"]), tuple(o["size"]), (0.0, float(o.get("yaw", 0)), 0.0),
                    material=o.get("material"), locked=o.get("locked", False)) for o in s["objects"]))  # fmt: skip


def request_of(task: Mapping[str, Any], typed: Mapping[str, Any], document_sha256: str) -> Request:
    need(task["id"] == typed["id"], "ARM_INPUT", "two different requests")
    cues = task["scene"]["cues"]
    timing = Timing(max((c["end"] for c in cues), default=TICKS_PER_SECOND), {c["id"]: c["start"] for c in cues})
    slides = {i: Slide(s["metres"], lift=None if s["lift"] is None else (s["lift"][0], s["lift"][1])) for i, s in typed["slides"].items()}
    wishes = tuple(Objective(w["kind"], tuple(w["refs"]), w["value"]) for w in typed["wishes"])
    asked = Task(scene_of(task), task["request"], tuple(read_constraint(r) for r in typed["rules"]), wishes, timing, ())
    may = {i: frozenset({"position"}) for i in slides}
    # The typed form says by how much a cue may shift. The planner wants the first and the last time at which it may start.
    windows = {i: (timing.cues[i] + s[0], timing.cues[i] + s[1]) for i, s in typed["shifts"].items()}
    return Request(PROJECT, asked, document_sha256, EPOCH, may, slides, windows, Search())


class _Measured(subprocess.Popen[bytes]):
    """Reads how much memory the solver has held before the planner ends it."""

    most: int | None = None
    asked = 0

    def kill(self) -> None:
        peak = _peak(self.pid)
        if peak is not None:
            _Measured.most = max(_Measured.most or 0, peak)
        _Measured.asked += 1
        super().kill()


def _peak(pid: int | str) -> int | None:
    try:
        lines = Path(f"/proc/{pid}/status").read_text().splitlines()
    except OSError:
        return None
    return next((int(row.split()[1]) * 1024 for row in lines if row.startswith("VmHWM:")), None)


def answer(question: Mapping[str, Any], solver: native.Solver) -> dict[str, Any]:
    """The answer in the form of the judge, and why. `policy` is `careful` or `willing`."""
    task, typed, policy, bundle = question["task"], question["typed"], question["policy"], question["context"]
    head: dict[str, Any] = {"revision": task["scene"]["revision"], "sceneSha256": task["sceneSha256"]}
    need(policy in ("careful", "willing"), "ARM_INPUT", "an unknown policy")
    need(digest_of(task["scene"]) == task["sceneSha256"], "ARM_INPUT", "not the scene that the task names")
    if policy == "careful" and typed["cannotSay"]:
        return {"answer": {"kind": "ask", "about": "other", **head}, "because": "not all of the request could be typed"}
    if not typed["slides"] and not typed["shifts"]:
        return {"answer": {"kind": "ask", "about": "other", **head}, "because": "nothing may move"}
    document = digest_of(task["scene"]) if bundle is None else parse_json(bundle)["scene"]["sha256"]
    try:
        context = None if bundle is None else read_context(
            bundle.encode(), project=PROJECT, scene=task["scene"]["id"], revision=task["scene"]["revision"], scene_sha256=document,
            purpose="plan", epoch=EPOCH, now_ms=NOW_MS,
        )  # fmt: skip
        q = request_of(task, typed, document)
        live = Live(revision_of(q.task), document, EPOCH)
        p = run(q, Outside(lambda: live, lambda *_: "a test", solver, now_ms=lambda: NOW_MS), context=context).to_json()
    except Refusal as refusal:
        p = {"status": "refused", "reason": refusal.code}
    because, handed = str(p["reason"]), cast(Any, p.get("handoff"))
    if because == "cue-needs-a-person":
        # Since #342 a plan with a cue is no proposal. It goes to a person as a whole, and stands under another name.
        p = {**p, "status": "proposed", "edit": handed["heldEdit"], "candidateId": handed["candidateId"]}
    if p["status"] != "proposed":
        if because in DECLINED:
            return {"answer": {"kind": "decline", "because": DECLINED[because], **head}, "because": because}
        return {"answer": {"kind": "ask", "about": "other", **head}, "because": because}
    chosen: Any = p
    if chosen["cues"] and not chosen["edit"]:
        # The planner moves the start of a cue. That it keeps its length is a reading of this adapter, not of the planner.
        length = {c["id"]: c["end"] - c["start"] for c in task["scene"]["cues"]}
        rows = [{"id": c["cueId"], "start": c["toTick"], "end": c["toTick"] + length[c["cueId"]]} for c in chosen["cues"]]
        return {"answer": {"kind": "handoff", "cues": rows, **head}, "because": chosen["candidateId"]}
    need(not chosen["cues"], "ARM_INPUT", "an edit and a cue at once have no form here")
    return {"answer": {"kind": "edit", "ops": [a["op"] for a in chosen["edit"]["body"]["actions"]], **head}, "because": chosen["candidateId"]}


def main() -> None:
    question = parse_json(sys.stdin.buffer.read())
    # The name inside of the solver's module, so that nothing else in this process is touched.
    native.subprocess.Popen = _Measured  # type: ignore[attr-defined]
    solver = native.NativeSolver(Path(sys.argv[1]), sys.argv[2], seconds=question["wallMs"] / 1000)
    began = time.perf_counter()
    said = answer(question, solver)
    said["wallMs"] = (time.perf_counter() - began) * 1000
    said["solverCalls"], said["peakBytes"] = _Measured.asked, {"planner": _peak("self"), "solver": _Measured.most}
    print(json.dumps(said))


if __name__ == "__main__":
    main()
