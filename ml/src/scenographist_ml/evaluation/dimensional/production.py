"""Replay frozen, public challenges through the dimensional runtime."""

import argparse
import json
import sys
from copy import deepcopy
from fractions import Fraction
from math import dist, isfinite
from pathlib import Path
from typing import Any

from ...canonical import MAX_SAFE_INTEGER, Json, canonical, digest_of, parse_json
from ...dimensions.projection.chain import Chain, Point, Rigid
from ...dimensions.projection.route import Branch
from ...dimensions.projection.view import View, at_depth, on_plane
from ...dimensions.schema.frames import between_clocks, carry, distance, place
from ...dimensions.schema.model import read as dimensions
from ...dimensions.timeline.recording import recording
from ...dimensions.timeline.score import read as timeline
from ...errors import Refusal
from ...vision.camera import Camera
from ...vision.frame import Frame

SOURCE = "d" * 64
UNKNOWN = {"SCALE_UNKNOWN", "DEPTH_NEEDED"}


def _known(value: Json) -> dict[str, Json]:
    return {"state": "known", "value": value}


def _number(value: Fraction | str | None) -> str | None:
    return str(value) if value is not None else None


def _place(base: Any, arguments: dict[str, Any]) -> dict[str, Json]:
    document = deepcopy(base)
    mode = next(claim for claim in document["claims"] if claim["id"] == "visit-held")
    visitors = next(claim for claim in document["claims"] if claim["id"] == "visit-people")
    if "mode" in arguments:
        mode["value"] = arguments["mode"]
    if "visitors" in arguments:
        visitors["value"] = arguments["visitors"]
    if arguments.get("duplicateMode"):
        document["claims"].append({**mode, "id": "other-mode", "value": "standard"})
    result = place(dimensions(document), arguments["claims"])
    state = next((state for state in ("disputed", "withheld", "unknown") if state in result.open.values()), "known")
    return {
        "state": state,
        "value": {"layers": result.layers, "scenario": {axis: _number(value) for axis, value in result.scenario.items()}, "open": dict(result.open)},
    }


def _pixel(arguments: dict[str, Any]) -> dict[str, Json]:
    camera = Camera("lens", 200, 250, 400, 300, (0.0, 0.0, 0.0), 0.0, 0.0)
    frame = Frame(800, 600, orientation=arguments.get("orientation", 1))
    crops = tuple(tuple(box) for box in arguments.get("crops", ()))
    view = View("photo", "world", "pixels", camera, frame, crops, 1.0, SOURCE, purposes=tuple(arguments.get("purposes", ())))
    if "world" in arguments:
        return _known(list(Chain([view]).carry(Point("world", tuple(arguments["world"])), "pixels", purpose=arguments["purpose"]).at))
    pixel = Point("pixels", tuple(arguments["pixel"]))
    if "depth" in arguments:
        hit = at_depth(view, pixel, arguments["depth"], 0)
    elif "planeZ" in arguments:
        plane = Rigid("plane", "plan", "world", ((1, 0, 0), (0, 1, 0)), 1, (0, 0, arguments["planeZ"]), SOURCE)
        hit = on_plane(view, pixel, plane)
    else:
        hit = view.back(pixel)
    return _known(list(hit.at))


def observe(operation: str, arguments: dict[str, Any], gallery: Any, score: Any) -> dict[str, Json]:
    """Only receives operation inputs. Reference values are used by the scorer."""
    try:
        match operation:
            case "carry":
                coordinates = {axis: Fraction(value) for axis, value in arguments["coordinates"].items()}
                point = carry(dimensions(gallery), coordinates, arguments["source"], arguments["target"])
                return _known({axis: str(value) for axis, value in point.items()})
            case "place":
                return _place(gallery, arguments)
            case "distance":
                return _known(str(distance(dimensions(gallery), arguments["first"], arguments["second"])))
            case "rigid":
                axes = tuple(tuple(a) for a in arguments["axes"])
                step = Rigid("transform", "drawing", "world", axes, arguments["scale"], tuple(arguments["origin"]), SOURCE)
                return _known(list(step.forward(Point("drawing", tuple(arguments["point"]))).at))
            case "section":
                axes = tuple(tuple(a) for a in arguments["axes"])
                reach = tuple(arguments["reach"])
                plane = Rigid("sheet", "drawing", "world", axes, arguments["scale"], tuple(arguments["origin"]), SOURCE, reach=reach)
                projected = plane.back(Point("world", tuple(arguments["point"])))
                return _known({"sheet": projected.at, "normalOffset": projected.lost.get("drawing"), "restored": plane.forward(projected).at})
            case "station" | "station-inverse":
                route = Branch("route", "station", "world", tuple(tuple(p) for p in arguments["corners"]), SOURCE)
                if operation == "station":
                    return _known(list(route.forward(Point("station", (arguments["station"],))).at))
                query = Point("world", tuple(arguments["point"]), arguments.get("radius", 0.0))
                try:
                    return _known(list(route.back(query).at))
                except Refusal as fault:
                    if fault.code != "SEVERAL_STATIONS":
                        raise
                    return {
                        "state": "unknown", "code": fault.code,
                        "candidates": [s.s for s in route.stations(query.at, query.error + route.error)],
                    }  # fmt: skip
            case "pixel":
                return _pixel(arguments)
            case "clock":
                result = between_clocks(dimensions(gallery), Fraction(arguments["at"]), arguments["source"], arguments["target"])
                return _known(str(result))
            case "replay":
                show = recording(timeline(score), arguments["events"]).at(arguments["wall"])
                return _known({"tick": show.tick, "tracks": {track: str(value) for track, value in show.values().items()}})
            case _:
                raise ValueError(f"Unknown challenge operation {operation!r}")
    except Refusal as fault:
        return {"state": "unknown" if fault.code in UNKNOWN else "refused", "code": fault.code}


def evaluate(actual: dict[str, Json], expected: dict[str, Json], absolute_tolerance: float | None = None) -> tuple[bool, float | None]:
    if absolute_tolerance is None:
        # Compare JSON types. Python equality otherwise accepts False as 0.
        return canonical(actual) == canonical(expected), None
    if not isfinite(absolute_tolerance) or absolute_tolerance <= 0:
        raise ValueError("Coordinate tolerance must be positive and finite")
    if set(expected) != {"state", "value"} or expected["state"] != "known":
        raise ValueError("Tolerance applies only to known numeric coordinates")
    a, e = actual.get("value"), expected["value"]
    if not isinstance(e, list) or not e or not all(_coordinate(v) for v in e):
        raise ValueError("Tolerance requires finite reference coordinate vectors")
    if set(actual) != set(expected) or actual.get("state") != "known" or not isinstance(a, list) or len(a) != len(e):
        return False, None
    if not all(_coordinate(v) for v in a):
        return False, None
    residual = dist(a, e)
    return (residual <= absolute_tolerance, residual) if isfinite(residual) else (False, None)


def _coordinate(value: Json) -> bool:
    if isinstance(value, bool):
        return False
    if isinstance(value, int):
        return abs(value) <= MAX_SAFE_INTEGER
    return isinstance(value, float) and isfinite(value)


def replay(path: Path, *, gallery_path: Path | None = None) -> dict[str, Json]:
    fixture = parse_json(path.read_bytes())
    if not isinstance(fixture, dict) or fixture.get("schema") != "scenographist-model.dimensional-production-challenges/v1":
        raise ValueError("Unknown production challenge schema")
    if gallery_path is None:
        gallery_path = path.resolve().parent.parent.parent / "dimensions/schema/gallery.v1.json"
    return _replay(fixture, parse_json(gallery_path.read_bytes()))


def _replay(fixture: dict[str, Any], gallery: Any) -> dict[str, Json]:
    results: list[dict[str, Json]] = []
    ids = set()
    for case in fixture["cases"]:
        key = case["id"]
        if key in ids or not case["basis"]:
            raise ValueError(f"Duplicate challenge or missing reference calculation for {key}")
        ids.add(key)
        actual = observe(case["operation"], case["input"], gallery, fixture["score"])
        passed, residual = evaluate(actual, case["expected"], case.get("absoluteTolerance"))
        results.append({"id": key, "family": case["family"], "passed": passed, "actual": actual, "residual": residual})
    if not results:
        raise ValueError("No production challenges to replay")
    return {
        "schema": "scenographist-model.dimensional-production-results/v1",
        "fixture": digest_of(fixture),
        "dimensions": digest_of(gallery),
        "passed": all(result["passed"] for result in results),
        "results": list(results),
        "independentReview": "pending",
    }


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("fixture", type=Path)
    parser.add_argument("--dimensions", type=Path, help="Override the neighbouring gallery dimension contract.")
    arguments = parser.parse_args()
    report = replay(arguments.fixture, gallery_path=arguments.dimensions)
    print(json.dumps(report, indent=2))
    sys.exit(0 if report["passed"] else 1)
