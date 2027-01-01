"""Recheck the public nine-case historical arm with its original independent judge."""

import argparse
import json
import resource
import statistics
import time
from fractions import Fraction
from pathlib import Path

from scenographist_ml.data.candidates import make
from scenographist_ml.data.scene import Scene, SceneObject, read_constraint, read_op
from scenographist_ml.data.schema import Task, Timing
from scenographist_ml.evaluation.scene_outcomes import judge, load
from scenographist_ml.planner.baseline import revision_of
from scenographist_ml.planner.obligations import Contract, Obligation, verify
from scenographist_ml.planner.pipeline import Live, Outside, Request, run

FOCUSED = {
    "gallery-no-unit": {"kind": "ask", "about": "missing-unit"},
    "gallery-lighter": {"kind": "ask", "about": "other"},
    "forest-whose-left": {"kind": "ask", "about": "viewpoint"},
    "forest-felled": {"kind": "decline", "because": "protected"},
    "stage-door": {"kind": "ask", "about": "other"},
    "stage-load": {"kind": "decline", "because": "professional"},
}


def _outside(live: Live) -> Outside:
    return Outside(lambda: live, lambda *_: "fixture")


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--receipt", required=True, type=Path)
    parser.add_argument("--typed", required=True, type=Path)
    args = parser.parse_args()
    cases = load(Path("../contracts/evaluation/scene-outcomes"))
    run_rows = json.loads(args.receipt.read_text())["runs"][1]["rows"]
    typed = {t["id"]: t for t in json.loads(args.typed.read_text())["requests"]}
    negatives, outcomes, times = 0, [], []
    for case in cases["cases"]:
        name = case["id"]
        before = next(item["answer"] for item in run_rows if item["case"] == name)
        measured = judge(cases, name, before)
        scene_head = {k: before[k] for k in ("revision", "sceneSha256")}
        after, status = before, "historical-manual"
        if name in FOCUSED:
            after, status = {**FOCUSED[name], **scene_head}, "authored-triage"
        if name in {"gallery-passage", "forest-lantern", "stage-storm"}:
            s = case["scene"]
            objects = tuple(
                SceneObject(
                    o["id"],
                    None,
                    o["id"],
                    "set",
                    "",
                    o["kind"],
                    {},
                    tuple(o["at"]),
                    tuple(o["size"]),
                    (0.0, float(o.get("yaw", 0)), 0.0),
                    locked=o.get("locked", False),
                    material=o.get("material"),
                )
                for o in s["objects"]
            )
            scene = Scene(s["id"], s["revision"], "stage", tuple(s["bounds"]), objects)
            ops = tuple(read_op(o) for o in before.get("ops", ()))
            cue_changes = {c["id"]: c["start"] for c in before.get("cues", ())}
            timing = Timing(60 * 705_600_000, {c["id"]: c["start"] for c in s["cues"]})
            candidate = make(ops, cue_changes)
            task = Task(scene, case["request"], tuple(read_constraint(r) for r in typed[name]["rules"]), (), timing, (candidate,))
            request = Request(
                "fixture",
                task,
                before["sceneSha256"],
                1,
                {o.target: frozenset({"position"}) for o in ops},
                shifts=dict.fromkeys(cue_changes, (0, timing.duration)),
            )
            live = Live(revision_of(task), request.document_sha256, 1)
            outside = _outside(live)
            span = (0, len(case["request"]))
            if name == "forest-lantern":
                rules = (Obligation("lower-edge", "lantern", span, Fraction(5, 2), "m", relation="at-least"),)
                assert run(request, outside).status == "proposed"
            elif name == "gallery-passage":
                rules = (Obligation("edge-gap", "case", span, Fraction(6, 5), "m", reference="pillar", relation="at-least"),)
            else:
                rules = (Obligation("cue-at", "storm", span, Fraction(cue_changes["storm"]), "ticks"),)
            started = time.perf_counter_ns()
            checked = verify(request, Contract.bind(request, rules), outside)
            times.append((time.perf_counter_ns() - started) / 1e6)
            status = checked.status
            if name == "forest-lantern":
                assert checked.proposal is None and checked.findings[0].reason == "requirement-not-met"
                after = {"kind": "ask", "about": "other", **scene_head}
            else:
                assert status == ("proposed" if name == "gallery-passage" else "manual") and checked.proposal is not None
        found = judge(cases, name, after)
        negatives += after["kind"] == "edit" and found["verdict"] != "right"
        outcomes.append({"case": name, "before": measured, "after": found, "status": status})
    assert negatives == 0
    print(
        json.dumps(
            {
                "cases": outcomes,
                "wrongAutomaticEdits": negatives,
                "p50Ms": statistics.median(times),
                "p95Ms": max(times),
                "peakRssKiB": resource.getrusage(resource.RUSAGE_SELF).ru_maxrss,
            },
            indent=2,
        )
    )


if __name__ == "__main__":
    main()
