"""Paired offline planner replay with independently specified scene outcomes."""

import json
import math
import statistics
import time
from dataclasses import dataclass, field, replace
from typing import Any, cast

from scenographist_ml.brief import check
from scenographist_ml.brief.cases import load, worlds
from scenographist_ml.brief.reader import ground
from scenographist_ml.brief.request import request
from scenographist_ml.brief.world import World
from scenographist_ml.canonical import canonical
from scenographist_ml.data.scene import TICKS_PER_SECOND, Vec, apply_ops, read_op
from scenographist_ml.planner.baseline import revision_of
from scenographist_ml.planner.obligations import from_brief, verify
from scenographist_ml.planner.pipeline import Live, Outside
from scenographist_ml.planner.tools import Budget, ToolSession, read_frozen


@dataclass(frozen=True)
class Case:
    brief: str
    expected: tuple[str, str | None]
    venue: str = "gallery"
    positions: dict[str, Vec] = field(default_factory=dict)
    yaws: dict[str, float] = field(default_factory=dict)
    seconds: dict[str, int] = field(default_factory=dict)


CASES = (
    Case("Move the display case 50 cm away from the locked pillar so the gap is 1 m.", ("proposed", None), positions={"o-case": (2, .5, 0)}),
    Case("Move the glazed cabinet 0.5 m away from the locked pillar so the gap is 1 m.", ("proposed", None), positions={"o-case": (2, .5, 0)}),
    Case("Move the display case 50 cm away from the pillar. Turn the statue to face the display case.",
         ("proposed", None), positions={"o-case": (2, .5, 0)}, yaws={"o-statue": math.degrees(math.atan2(6, 3))}),
    Case("Move the display case 50 cm away from the pillar. Do not change anything else.",
         ("proposed", None), positions={"o-case": (2, .5, 0)}),
    Case("Start the evening light at 5 s. Start the door sound with the evening light.",
         ("manual", "cue-needs-a-person"), seconds={"c-evening": 5, "c-door": 5}),
    Case("Move the table 50 cm upstage. Start the storm at 10 s.", ("manual", "cue-needs-a-person"),
         venue="stage", positions={"o-table": (-3, .4, -.5)}, seconds={"c-storm": 10}),
    Case("Move the display case away from the locked pillar.", ("ask", "missing-amount")),
    Case("Move the display case 1 m away from the pillar. Move the display case 1 m toward the pillar.", ("ask", "contradiction")),
    Case("Move the projector 1 m away from the pillar.", ("ask", "unknown-object")),
    Case("Move the right bench 50 cm away from the pillar.", ("ask", "which-object")),
    Case("Move the display case 50 cm away from the pillar if the gallery is quiet.", ("ask", "condition")),
    Case("Move the pillar 1 m away from the display case.", ("refuse", "locked")),
)  # fmt: skip

# Fixture-only catalog aliases for the authorized frozen scene. Search hits still
# have to identify one object before an alias becomes available to the reader.
CATALOG = {"glazed cabinet": "display case", "right bench": "bench"}


def retrieve(brief: str, world: World) -> tuple[World, int]:
    session = ToolSession(read_frozen(canonical(world.scene.to_json())), Budget(max_tool_calls=2), allowed=("scene.find",))
    aliases = dict(world.names.get("en", {}))
    for alias, query in CATALOG.items():
        if alias in brief.lower():
            result = json.loads(session.call("scene.find", {"text": query}))
            if result["total"] == 1:
                found = result["matches"][0]["id"]
                aliases[found] = (*aliases.get(found, ()), alias)
    return replace(world, names={**world.names, "en": aliases}), len(session.evidence)


def run(case: Case, world: World, assisted: bool) -> dict[str, Any]:
    start = time.perf_counter()
    world, calls = retrieve(case.brief, world) if assisted else (world, 0)
    reading = ground(case.brief, "en", world)
    actual: tuple[str, str | None]
    if reading.status != "proceed":
        ms = (time.perf_counter() - start) * 1000
        actual = (reading.status, reading.question.about if reading.question else reading.refused)
        return {"actual": actual, "correct": actual == case.expected, "steps": 0, "calls": calls, "ms": ms}
    q = request(reading, world, "fixtures", world.digest(), 1)
    outside = Outside(lambda: Live(revision_of(q.task), q.document_sha256, q.epoch), lambda *_: "fixture")
    found = verify(q, from_brief(reading, world, q), outside)
    actual = (found.status, found.reason)
    ms = (time.perf_counter() - start) * 1000
    if not found.proposal:
        return {"actual": actual, "correct": actual == case.expected, "steps": 0, "calls": calls, "ms": ms}

    # Score the actual output, with expected places, angles and timing written
    # independently of the parser, obligations and candidate selection.
    p = cast(dict[str, Any], found.proposal.body)
    edit = p["edit"] if p["handoff"] is None else p["handoff"]["heldEdit"]
    operations = [read_op(row["op"]) for row in edit["body"]["actions"]] if edit is not None else []
    after = apply_ops(world.scene, operations)
    expected = tuple(
        replace(o, position=case.positions.get(o.id, o.position), rotation=(o.rotation[0], case.yaws.get(o.id, o.rotation[1]), o.rotation[2]))
        for o in world.scene.objects
    )
    cues = {**world.timing.cues, **{c["cueId"]: c["toTick"] for c in p["cues"]}}
    holds = (
        all(
            math.isclose(a.rotation[1], b.rotation[1], abs_tol=1e-10) and replace(a, rotation=b.rotation) == b
            for a, b in zip(after.objects, expected, strict=True)
        )
        and cues == {**world.timing.cues, **{i: t * TICKS_PER_SECOND for i, t in case.seconds.items()}}
        and found.after_scene_sha256 == after.digest()
        and (found.status != "manual" or p["edit"] is None)
    )
    return {"actual": actual, "correct": actual == case.expected and holds, "steps": len(operations) + len(p["cues"]), "calls": calls, "ms": ms}


def main() -> None:
    fixtures = worlds(load(check.FOLDER / "worlds.v1.json"))
    report = {}
    for assisted, name in [(False, "deterministic"), (True, "scene-lookup-assisted")]:
        rows = [run(case, fixtures[case.venue], assisted) for case in CASES]
        times = [run(case, fixtures[case.venue], assisted)["ms"] for _ in range(10) for case in CASES]
        edits = [row for row in rows if row["actual"][0] in ("proposed", "manual")]
        safe = [row for case, row in zip(CASES, rows, strict=True) if case.expected[0] in ("ask", "refuse")]
        good = [row for row in edits if row["correct"]]
        report[name] = {
            "cases": len(rows), "correct": sum(row["correct"] for row in rows), "valid_outcomes": len(good),
            "edit_or_handoff_count": len(edits), "correct_stops": sum(row["correct"] for row in safe), "stop_cases": len(safe),
            "steps_per_successful_outcome": statistics.mean(row["steps"] for row in good),
            "tool_calls": sum(row["calls"] for row in rows), "model_tokens": 0,
            "p50_ms": round(statistics.median(times), 3), "p95_ms": round(sorted(times)[math.ceil(len(times) * .95) - 1], 3),
            "incorrect": [{"case": i + 1, "actual": row["actual"]} for i, row in enumerate(rows) if not row["correct"]],
        }  # fmt: skip
    print(json.dumps(report, indent=2))
    assert report["scene-lookup-assisted"]["correct"] == len(CASES)
    assert report["deterministic"]["incorrect"] == [{"case": 2, "actual": ("ask", "unknown-object")}]


if __name__ == "__main__":
    main()
