"""Writes the round-trip report, or measures how many claims are read in a second.

python -m scenographist_ml.dimensions.schema.report            the report, always the same bytes for the same contract files
python -m scenographist_ml.dimensions.schema.report --measure  time and memory for 100 and 10,000 claims on this machine
"""

import json
import sys
import time
import tracemalloc
from fractions import Fraction
from pathlib import Path
from statistics import median
from typing import Any

from ...canonical import Json, digest_of, parse_json
from .frames import carry
from .model import read, to_json
from .number import UNITS, convert, kept_in, number, written

FILES = Path(__file__).resolve().parents[5] / "contracts/experience/dimensions/schema"
_VALUES = ("0", "1", "-1", "1/3", "0.1", "12.7", "-1219.2", "9999")


def load(name: str) -> Any:
    return parse_json((FILES / name).read_bytes())


def report() -> dict[str, Json]:
    gallery, cases = load("gallery.v1.json"), load("cases.v1.json")
    d = read(gallery)
    units = {"exact": 0, "rounded": 0, "different": 0}
    worst = Fraction(0)
    whole = ("tick", "sample", "count", "step")
    for unit in UNITS:
        for other in UNITS:
            if kept_in(unit) != kept_in(other):
                continue
            for text in _VALUES:
                x = number(text)
                if unit in whole and x.denominator != 1:
                    continue
                back = convert(convert(x, unit, other), other, unit)
                off = abs(back - x)
                worst = max(worst, off)
                units["exact" if off == 0 else "rounded" if "rad" in (unit, other) else "different"] += 1
    places: list[Json] = []
    at = {"u": Fraction(1200), "v": Fraction(400)}
    for frame in ("sheet-1", "scene-floor", "scene-world"):
        there = carry(d, at, "scan-1", frame)
        places.append({"to": frame, "place": {k: written(v) for k, v in sorted(there.items())}, "comesBack": carry(d, there, frame, "scan-1") == at})
    return {
        "schema": "scenographist-model.dimensions-round-trip/v1",
        "evidence": "synthetic numbers and one synthetic gallery; no drawing, camera or room was measured",
        "contracts": {n: digest_of(load(n)) for n in ("cases.v1.json", "dimensions.v1.schema.json", "gallery.v1.json", "prompts.v1.json")},
        "units": {**units, "largestDifference": f"{float(worst):.3g}"},
        "handWorkedCases": len(cases["convert"]),
        "gallery": {"digest": d.digest(), "claims": len(d.claims), "readsBackTheSame": read(to_json(d)) == d},
        "pixelToRoom": {"from": {"frame": "scan-1", "u": "1200", "v": "400"}, "places": places},
    }


def _many(n: int) -> dict[str, Any]:
    gallery = load("gallery.v1.json")
    pattern = next(c for c in gallery["claims"] if c["id"] == "partition-x")
    gallery["claims"] = [{**pattern, "id": f"c-{i}", "graphRef": f"gallery/room-1#object:o-{i}"} for i in range(n)]
    return dict(gallery)


def measure() -> None:
    for n, runs in ((100, 50), (10_000, 5)):
        text = json.dumps(_many(n))
        took = []
        for _ in range(runs):
            start = time.perf_counter()
            read(json.loads(text))
            took.append(time.perf_counter() - start)
        tracemalloc.start()
        read(json.loads(text))
        peak = tracemalloc.get_traced_memory()[1]
        tracemalloc.stop()
        middle = median(took)
        print(f"{n} claims: {middle * 1000:.1f} ms, {n / middle:,.0f} a second, {peak / 2**20:.1f} MiB at most, {len(text) / 2**20:.2f} MiB of JSON")


if __name__ == "__main__":
    if sys.argv[1:] == ["--measure"]:
        measure()
    else:
        print(json.dumps(report(), indent=1, ensure_ascii=False))
