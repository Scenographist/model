"""Writes random shows of the product's own kind, and what the replay says about them, for the product's engine to check."""

import json
import random
from pathlib import Path
from typing import Any

from scenographist_ml.dimensions.timeline.recording import recording
from scenographist_ml.dimensions.timeline.score import read

from .made import events, show

FILE = Path(__file__).parents[4] / "contracts/experience/dimensions/timeline/product-trace.v1.json"
UNTIL = 80


def rows(count: int = 60) -> list[dict[str, Any]]:
    out = []
    for seed in range(count):
        r = random.Random(7000 + seed)  # noqa: S311
        doc = show(r, product=True)
        raw = [e for e in events(r, doc, product=True) if e["kind"] != "pause" or r.random() < 0.5]
        told = recording(read(doc), raw).at(UNTIL)
        out.append(
            {
                "score": doc["score"],
                "events": sorted(raw, key=lambda e: (e["at"], e.get("seq", 0), e["id"])),
                "until": UNTIL,
                "sent": [[f.cue, f.tick, f.passed] for f in told.sent],
                "end": {"tick": told.tick, "pass": told.passed, "playing": bool(told.direction), "held": told.held or None},
                "values": {k: float(v) for k, v in told.values().items()},
            }
        )
    return out


def text() -> str:
    return "[\n" + ",\n".join(json.dumps(r, separators=(",", ":")) for r in rows()) + "\n]\n"


if __name__ == "__main__":
    FILE.write_text(text())
