"""Reproduce the private, synthetic venue rehearsal and its plan/section overlays."""

import argparse
import json
import resource
import statistics
import time
from dataclasses import asdict, replace
from itertools import pairwise
from pathlib import Path
from typing import Any

from scenographist_ml.canonical import sha256_hex
from scenographist_ml.design.venue.shell import Proposal, Source, Vectors, propose
from scenographist_ml.vision.observe import Source as DrawingSource
from scenographist_ml.vision.observe import observe

from ...vision.files import line, pdf
from .fixtures import GALLERY_WORLD, HALL_WORLD, PLAN, SECTION_A, authorization, vectors

ROOT = Path(__file__).resolve().parents[4]
# Independently authored PDF. Its points are half the plan coordinates used by the surveyed fixture.
HALL_PDF = pdf(line(50, 275, 250, 275) + line(250, 275, 250, 125) + line(250, 125, 50, 125) + line(50, 125, 50, 275))
PDF_SHA = sha256_hex(HALL_PDF)


def staged_pdf() -> tuple[Source, Vectors]:
    """The existing isolated reader handles bytes. A trusted intake assigns the four known segments."""
    raw = DrawingSource("survey-hall-pdf", PDF_SHA, "pdf", 0, "plan", "synthetic-venue")
    rows = observe(raw, lambda: HALL_PDF, lambda: True)
    edges = [tuple((2 * x, 2 * y) for x, y in o.points) for o in rows if o.kind == "segment"]
    assert len(edges) == 4 and all(first[1] == after[0] for first, after in pairwise([*edges, edges[0]]))
    hall, _ = vectors().rooms
    source = replace(PLAN, id=raw.asset, sha256=raw.sha256)
    contour = (*(edge[0] for edge in edges), edges[-1][1])
    return source, Vectors((replace(hall, boundary=contour, registration=replace(hall.registration, source=source.id)),))


def from_data(data: Vectors, *sources: Source) -> Proposal:
    auth = authorization(data, *sources)
    return propose(auth, lambda: auth, lambda: data)


def product_fixture(data: Vectors, model: Proposal) -> dict[str, Any]:
    hall = model.rooms[0]
    observed = data.rooms[0]
    wall = hall.walls[0]
    door = hall.openings[0]
    reg = observed.registration
    assert door.width_m is not None and hall.floor.metres is not None and hall.height.metres is not None
    wall_x = (wall.span_m[0][0] + wall.span_m[1][0]) / 2
    wall_z = (wall.span_m[0][1] + wall.span_m[1][1]) / 2
    return {
        "schema": "scenographist-model.venue-product-fixture/v1",
        "revision": 7,
        "proposalSha256": model.to_json()["sha256"],
        "source": {"id": hall.plan.id, "revision": 7, "sha256": hall.plan.sha256, "surveyedOn": "2026-01-01"},
        "controls": [asdict(m) for m in reg.controls],
        "holdout": asdict(reg.checkpoints[0]),
        "planRing": observed.boundary,
        "doorPlanSpan": observed.openings[0].page_span,
        "doorMetres": door.width_m,
        "target": {"wallId": wall.id, "before": [3.75, 1.625, 4], "after": [wall_x, hall.floor.metres + hall.height.metres / 2, wall_z]},
        "pending": [hall.openings[1].reason, model.rooms[1].height.reason],
    }


def svg(content: str, title: str) -> str:
    return (
        '<svg xmlns="http://www.w3.org/2000/svg" width="600" height="270" viewBox="0 0 600 270" role="img">'
        f'<title>{title}</title><rect width="600" height="270" fill="#faf8f3"/>'
        f'<text x="20" y="24" font-family="sans-serif" font-size="16" fill="#222">{title}</text>{content}</svg>\n'
    )


def plan_overlay(model: Proposal) -> str:
    def at(p: tuple[float, float]) -> tuple[float, float]:
        return 50 + (p[0] - 2) * 55, 55 + (p[1] - 4) * 55

    def segment(p: tuple[float, float], q: tuple[float, float], color: str, width: int, dashed: bool = False) -> str:
        x, y = at(p)
        u, v = at(q)
        dash = ' stroke-dasharray="7 5"' if dashed else ""
        return f'<line x1="{x:.2f}" y1="{y:.2f}" x2="{u:.2f}" y2="{v:.2f}" stroke="{color}" stroke-width="{width}"{dash}/>'

    content = ""
    for room, golden in zip(model.rooms, (HALL_WORLD, GALLERY_WORLD), strict=True):
        content += "".join(segment(p, q, "#efb946", 8) for p, q in pairwise(golden))
        content += "".join(segment(*w.span_m, "#163654", 3, w.status == "assumed") for w in room.walls)
        content += "".join(segment(*o.span_m, "#27856c", 6) for o in room.openings if o.span_m is not None)
    content += (
        '<text x="65" y="124" font-family="sans-serif">Hall · ground</text><text x="342" y="110" font-family="sans-serif">Gallery · raised</text>'
    )
    content += (
        '<text x="20" y="250" font-family="sans-serif" font-size="12">'
        "Gold: independent outline · Dashed: assumed wall · Green: resolved opening</text>"
    )
    return svg(content, "Synthetic plan overlay · site XZ")


def section_overlay(model: Proposal) -> str:
    baseline = 220
    hall, gallery = model.rooms
    assert hall.height.metres is not None and gallery.floor.metres is not None
    hall_top = baseline - 48 * hall.height.metres
    raised = baseline - 48 * gallery.floor.metres
    content = f'<path d="M50 {baseline} H260 M50 {hall_top} H260 M310 {raised:g} H500" stroke="#163654" stroke-width="3"/>'
    for metres, name in ((2.4, "Section A"), (2.8, "Section B")):
        y = raised - 48 * metres
        content += (f'<line x1="310" y1="{y:g}" x2="500" y2="{y:g}" stroke="#aa3b29" stroke-dasharray="6 4"/>'
                    f'<text x="505" y="{y + 4:g}" font-family="sans-serif" font-size="12">{name}</text>')  # fmt: skip
    content += (
        '<text x="20" y="250" font-family="sans-serif" font-size="12">Gallery height disputed · 0.60 m measured difference between floors</text>'
    )
    return svg(content, "Synthetic section overlay · floor datum")


def run(folder: Path) -> None:
    data = vectors()
    model = from_data(data)
    cases = []
    for _ in range(12):
        start = time.perf_counter()
        source, pdf_vectors = staged_pdf()
        cases.append((time.perf_counter() - start) * 1000)
    pdf_room = from_data(pdf_vectors, source, SECTION_A).rooms[0]
    assert pdf_room.loop_m == HALL_WORLD and pdf_room.signed_area_m2 == 12
    shell_times = []
    for _ in range(30):
        start = time.perf_counter()
        from_data(data)
        shell_times.append((time.perf_counter() - start) * 1000)

    def time_summary(values: list[float]) -> dict[str, float]:
        return {"runs": len(values), "p50Ms": statistics.median(values), "p95Ms": statistics.quantiles(values, n=20, method="inclusive")[18]}

    topology = sum(r.loop_m == expected for r, expected in zip(model.rooms, (HALL_WORLD, GALLERY_WORLD), strict=True))
    values = [value.metres for r in model.rooms for value in (r.floor, r.height)] + [o.width_m for r in model.rooms for o in r.openings]
    evidence = {
        "evidence": "original synthetic files, typed vectors, and independent authored coordinates",
        "modelBase": "e0468a31979646708df6bd526796991e26bd75fd",
        "supportedProduct": "0c3769060f444938eb1e9a7a3e7d8a85b444665f",
        "vectorSha256": data.sha256,
        "fixtureSha256": sha256_hex(Path(__file__).with_name("fixtures.py").read_bytes()),
        "replaySha256": sha256_hex(Path(__file__).read_bytes()),
        "contractSha256": sha256_hex((ROOT / "contracts/experience/design/venue/shell.v1.json").read_bytes()),
        "isolatedPdf": {
            "sha256": PDF_SHA,
            "bytes": len(HALL_PDF),
            **time_summary(cases),
            "largestChildRssKiB": resource.getrusage(resource.RUSAGE_CHILDREN).ru_maxrss,
        },
        "shell": {**time_summary(shell_times), "processRssKiB": resource.getrusage(resource.RUSAGE_SELF).ru_maxrss},
        "exactLoops": topology,
        "expectedLoops": len(model.rooms),
        "unanswered": sum(v is None for v in values),
        "dimensionQueries": len(values),
        "proposal": model.to_json(),
    }
    folder.mkdir(parents=True, exist_ok=True)
    (folder / "venue.json").write_text(json.dumps(evidence, indent=2) + "\n", "utf-8")
    (folder / "venue-product-input.json").write_text(json.dumps(product_fixture(data, model), indent=2) + "\n", "utf-8")
    (folder / "venue-plan.svg").write_text(plan_overlay(model), "utf-8")
    (folder / "venue-section.svg").write_text(section_overlay(model), "utf-8")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("folder", type=Path)
    run(parser.parse_args().folder)
