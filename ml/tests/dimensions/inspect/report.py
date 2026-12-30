"""Reproduce the linked-view text and the synthetic Product replay input."""

import argparse
import json
import statistics
import time
import tracemalloc
from dataclasses import asdict, replace
from pathlib import Path

from scenographist_ml.dimensions.inspect import Edit, inspect, preview, summary
from scenographist_ml.errors import Refusal

from .test_inspect import DOOR, GATE, SCENE, WALL, ask, present


def report(*, html: bool = False) -> None:
    request = ask("plan", "wall")
    moved = preview(SCENE, request, Edit("translate-plan", (10.0, 0.0)), GATE, current=lambda: request)
    doorway = []
    for kind, key, occurrence in (
        ("route", "door", 1),
        ("route", "door", 2),
        ("plan", "door", None),
        ("world", "door", None),
        ("timeline", "arrival", None),
    ):
        selected = ask(kind, key, occurrence)
        info = inspect(SCENE, selected, GATE, current=present(selected))
        doorway.append({"view": kind, "detail": asdict(info), "text": summary(info)})
    payload = json.dumps(
        {
            "schema": "scenographist-model.dimension-inspector-replay/v1",
            "evidence": "original synthetic read-only fixture",
            "revision": request.revision,
            "take": request.take,
            "worldOrigin": "floor centre",
            "objects": [asdict(WALL), asdict(DOOR)],
            "selections": doorway,
            "beforeText": summary(moved.before),
            "afterText": summary(moved.after),
            "preview": asdict(moved),
        },
        indent=2,
    )
    if html:
        template = Path(__file__).with_name("preview.html").read_text()
        print(template.replace("__REPLAY_JSON__", payload.replace("<", "\\u003c")))
    else:
        print(payload)


def measure() -> None:
    request = ask("plan", "wall")
    for count in (2, 256):
        extra = tuple(replace(DOOR, id=f"background-{i}", cue_id=None, cue_tick=None) for i in range(count - 2))
        scene = replace(SCENE, elements=(*extra, *SCENE.elements))
        selection, complete = [], []
        for _ in range(80):
            now = time.perf_counter_ns()
            opened = inspect(scene, request, GATE, current=lambda: request)
            selection.append((time.perf_counter_ns() - now) / 1e6)
            now = time.perf_counter_ns()
            moved = preview(scene, request, Edit("translate-plan", (10.0, 0.0)), GATE, current=lambda: request)
            complete.append((time.perf_counter_ns() - now) / 1e6)
        tracemalloc.start()
        preview(scene, request, Edit("translate-plan", (10.0, 0.0)), GATE, current=lambda: request)
        _, peak = tracemalloc.get_traced_memory()
        tracemalloc.stop()
        completed = 0

        def stop() -> None:
            nonlocal completed
            if completed == 1:
                raise Refusal("CANCELLED", "a newer selection arrived")
            completed += 1

        start = time.perf_counter_ns()
        try:
            preview(scene, request, Edit("translate-plan", (10.0, 0.0)), GATE, current=lambda: request, stop=stop)
        except Refusal as refusal:
            if refusal.code != "CANCELLED":
                raise
        else:
            raise RuntimeError("the cancelled preview returned")
        cancelled_ms = (time.perf_counter_ns() - start) / 1e6
        spatial = moved.before.queries + moved.after.queries
        print(
            json.dumps(
                {
                    "objects": count,
                    "samples": 80,
                    "selectionMs": {"p50": statistics.median(selection), "p95": sorted(selection)[75]},
                    "completeMs": {"p50": statistics.median(complete), "p95": sorted(complete)[75]},
                    "selectionQueries": opened.queries,
                    "previewQueries": spatial,
                    "scenarioRules": moved.effects.computed if moved.effects else 0,
                    "peakTracedBytes": peak,
                    "cancelMs": cancelled_ms,
                    "spatialQueriesBeforeCancel": completed,
                    "spatialQueriesAvoided": spatial - completed,
                }
            )
        )


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--measure", action="store_true")
    parser.add_argument("--html", action="store_true")
    args = parser.parse_args()
    if args.measure:
        measure()
    else:
        report(html=args.html)
