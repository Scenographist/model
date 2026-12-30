"""How exactly points come back, how fast, and one route over its plan and section.

python -m scenographist_ml.dimensions.projection.report            residuals; the same bytes on every machine with IEEE numbers
python -m scenographist_ml.dimensions.projection.report --overlay  the plan and the section as an SVG
python -m scenographist_ml.dimensions.projection.report --measure  p50 and p95 for 1, 100 and 10,000 queries on this machine
"""

import json
import math
import random
import sys
import time
from pathlib import Path
from typing import Any

from ...canonical import Json, digest_of, parse_json
from ...vision.camera import Camera
from ...vision.frame import Frame
from .chain import Chain, Point, Rigid
from .frames import node
from .route import Branch, draw
from .view import View, at_depth, on_plane

FILES = Path(__file__).resolve().parents[5] / "contracts/experience/dimensions/projection"
INPUT = "0" * 64


def load(name: str) -> Any:
    return parse_json((FILES / name).read_bytes())


def example() -> tuple[Chain, Branch, Rigid, View]:
    """One room: a route, a plan at 1:50 and its scan, a section, a glTF node and a camera whose picture is stored turned."""
    route = Branch("main", "main:station", "scene-world", ((0.0, 0.0, 0.0), (3.0, 0.0, 0.0), (3.0, 0.0, 4.0)), INPUT)
    floor = Rigid("floor", "scene-floor", "scene-world", ((1.0, 0.0, 0.0), (0.0, 0.0, 1.0)), 1.0, (0.0, 0.0, 0.0), INPUT, reach=(3.0, 0.0))
    sheet = Rigid("sheet", "page", "scene-floor", ((1.0, 0.0), (0.0, 1.0)), 50.0, (-1.0, -1.0), INPUT)
    turn = math.radians(1.5)
    scan = Rigid(
        "scan", "scan-pixels", "page", ((math.cos(turn), math.sin(turn)), (-math.sin(turn), math.cos(turn))), 0.0254 / 300, (0.002, -0.001), INPUT
    )
    section = Rigid("section", "section-page", "scene-world", ((0.0, 0.0, 1.0), (0.0, -1.0, 0.0)), 50.0, (3.0, 3.0, -1.0), INPUT, reach=(3.0, -3.0))
    view = View(
        "photo", "scene-world", "photo-pixels", Camera("lens", 1400.0, 1400.0, 960.0, 540.0, (1.5, 1.7, 9.0), 0.0, 10.0),
        Frame(1080, 1920, orientation=6),
        ((40.0, 60.0, 1000.0, 1800.0),), 0.05, INPUT,
    )  # fmt: skip
    leaf = node("leaf", "scene-world", (1.0, 0.0, 2.0), (0.0, math.sin(0.3), 0.0, math.cos(0.3)), (2.0, 2.0, 2.0), input=INPUT)
    return Chain([route, floor, sheet, scan, section, view, leaf]), route, floor, view


def report(count: int = 10_000) -> dict[str, Json]:
    chain, route, floor, view = example()
    r = random.Random(444)  # noqa: S311  not a secret
    metres = dict.fromkeys(("station", "scan", "section", "node", "pixelToFloor", "pixelToDepth"), 0.0)
    pixels = {"scan": 0.0, "photo": 0.0}
    outside = 0
    for _ in range(count):
        s = r.uniform(0, route.length)
        room = chain.carry(Point("main:station", (s,)), "scene-world")
        metres["station"] = max(metres["station"], abs(chain.carry(room, "main:station").at[0] - s))
        for name, frame in (("scan", "scan-pixels"), ("section", "section-page"), ("node", "gltf:leaf")):
            metres[name] = max(metres[name], math.dist(chain.carry(chain.carry(room, frame), "scene-world").at, room.at))
        dot = (r.uniform(0, 1500), r.uniform(0, 1500))
        pixels["scan"] = max(pixels["scan"], math.dist(chain.carry(chain.carry(Point("scan-pixels", dot), "scene-world"), "scan-pixels").at, dot))
        seen, refused = chain.trace(room, "photo-pixels")
        if refused:
            outside += 1
            continue
        floored = on_plane(view, seen, floor)
        metres["pixelToFloor"] = max(metres["pixelToFloor"], math.dist(floored.at, room.at))
        metres["pixelToDepth"] = max(metres["pixelToDepth"], math.dist(at_depth(view, seen, view.ahead(room.at), 0.0).at, room.at))
        pixels["photo"] = max(pixels["photo"], math.dist(chain.carry(floored, "photo-pixels").at, seen.at))
    page = draw(route, chain, "page", 50.0)
    # Stated as powers of ten: the last digits of a rounding error say nothing and may differ between machines.
    limit = {k: _below(v) for k, v in metres.items()}
    return {
        "schema": "scenographist-model.projection-report/v1",
        "evidence": "one synthetic room; no survey, drawing or photo was measured",
        "cases": digest_of(load("cases.v1.json")), "points": count, "notInThePicture": outside,
        "largestResidualMetresBelow": limit, "largestResidualPixelsBelow": {k: _below(v) for k, v in pixels.items()},
        "route": {
            "metres": round(route.length, 9), "printedMillimetresAt1To50": round(page.printed * 1000, 9), "notShownMetres": round(page.shorter, 9)},
    }  # fmt: skip


def _below(v: float) -> str:
    return "0" if v == 0 else f"1e{math.floor(math.log10(v)) + 1}"


def overlay() -> str:
    """The route on the plan and in the section, both 1:50, in millimetres of paper. Station 5 m is marked in both."""
    chain, route, _, _ = example()
    mark = chain.carry(Point("main:station", (5.0,)), "scene-world")
    parts = []
    for title, frame, x0 in (("Plan 1:50", "page", 0.0), ("Section at x = 3 m, 1:50", "section-page", 130.0)):
        at = [[v * 1000 for v in p.at] for p in draw(route, chain, frame, 50.0).corners]
        dot = [v * 1000 for v in chain.carry(mark, frame).at]
        line = " ".join(f"{x + x0:.3f},{y + 12:.3f}" for x, y in at)
        parts.append(
            f'<text x="{x0 + 4:g}" y="8" font-size="4">{title}</text>'
            f'<polyline points="{line}" fill="none" stroke="#1a5fb4" stroke-width="0.8"/>'
            f'<circle cx="{dot[0] + x0:.3f}" cy="{dot[1] + 12:.3f}" r="1.6" fill="#c01c28"/>'
            f'<text x="{dot[0] + x0 + 3:.3f}" y="{dot[1] + 11:.3f}" font-size="3.5">5 m</text>'
        )
    head = '<svg xmlns="http://www.w3.org/2000/svg" width="260mm" height="125mm" viewBox="0 0 260 125" font-family="sans-serif">'
    return f'{head}<title>One route in a plan and a section</title><rect width="260" height="125" fill="#fff"/>{"".join(parts)}</svg>\n'


def measure() -> None:
    chain, route, floor, view = example()
    r = random.Random(1)  # noqa: S311
    for n, runs in ((1, 2000), (100, 200), (10_000, 20)):
        took = []
        for _ in range(runs):
            stations = [r.uniform(4, route.length) for _ in range(n)]
            start = time.perf_counter()
            for s in stations:
                room = chain.carry(Point("main:station", (s,)), "scene-world")
                chain.carry(room, "scan-pixels")
                on_plane(view, chain.carry(room, "photo-pixels"), floor)
            took.append((time.perf_counter() - start) * 1000)
        took.sort()
        print(f"{n} queries: p50 {took[len(took) // 2]:.3f} ms, p95 {took[int(len(took) * 0.95)]:.3f} ms, {runs} runs")


if __name__ == "__main__":
    match sys.argv[1:]:
        case ["--measure"]:
            measure()
        case ["--overlay"]:
            print(overlay(), end="")
        case _:
            print(json.dumps(report(), indent=1, ensure_ascii=False))
