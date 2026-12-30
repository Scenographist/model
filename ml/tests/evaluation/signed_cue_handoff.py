"""Feed a locally verified #350 answer into the separate model evaluator."""

import argparse
import json
from pathlib import Path
from typing import Any

from scenographist_ml.canonical import digest_of
from scenographist_ml.evaluation.cue_incremental import Incremental
from scenographist_ml.evaluation.cue_proposals import SCENE, check
from scenographist_ml.evaluation.cue_time import CLOCKS

from .test_cue_incremental import request, scope

SIGNED_SOURCES = ("109eb48cdc715f3afd4b18a6bd74eb01312d10c0", "94e4b8bc963f2a704b01c45fa2704c75504472fb")


def replay(captured: dict[str, Any], expected_verdict: str = "refused") -> dict[str, Any]:
    """The input is a sanitized capture from the already-verifying historical Desk fixture."""
    assert captured["model"] in SIGNED_SOURCES
    assert captured["verdict"] == "CUE_NEEDS_A_PERSON" and captured["previews"] == 0
    product, handoff = captured["fixture"], captured["cues"]
    score = product["score"]
    source_clock = CLOCKS[score["version"]]
    scene = {
        "schema": SCENE, "project": product["project"], "scene": product["id"], "revision": product["revision"],
        "clock": {"ticksPerSecond": source_clock, "origin": "show-start"}, "score": score,
        "objects": product["objects"], "points": {}, "anchors": [], "rules": [],
    }  # fmt: skip
    base = scope(scene)
    # Document identity here refers to the model's normalized replay input. The original signed body digest
    # stays separate. A verified transport envelope does not make the cue or its timebase representable.
    wants = [{"cue": c["cueId"], "at": {"unit": "tick", "value": c["wishedTicks"][0], "ticksPerSecond": CLOCKS[1]}} for c in handoff]
    q = request(scene, *wants)
    proposal = {
        "schema": "sceno.model.layout-proposal/v2", "status": "abstained", "reason": "cue-needs-a-person",
        "scene": {"projectId": base.project, "sceneId": base.scene, "revision": base.revision, "documentSha256": base.scene_sha256},
        "edit": None, "handoff": {"cues": handoff, "heldEdit": captured["heldEdit"]},
        "cues": [{"cueId": c["cueId"], "fromTick": c["fromTick"], "toTick": c["plannedTick"]} for c in handoff],
    }  # fmt: skip
    engine = Incremental()
    engine.evaluate(scene, request(scene), None, None, scope=base, current=lambda: base)
    local = engine.evaluate(scene, q, proposal, None, scope=base, current=lambda: base).report
    independent = check(scene, q, proposal)
    assert local == independent
    expected = [entry["op"] for entry in captured["heldEdit"]["body"]["actions"]]
    assert local["verdict"] == expected_verdict and local["automaticEditMayContinue"] is False
    assert local["withheld"] == expected
    if expected_verdict == "manual":
        manual: Any = local["handoff"]
        assert manual["withheldOperations"] == expected
        assert [(cue["cue"], cue["to"]["tick"]) for cue in manual["cues"]] == [(cue["cueId"], cue["plannedTick"]) for cue in handoff]
    return {
        "evidence": "synthetic signature verified by the #350 desk; offline model report after normalization",
        "source": captured["model"], "product": captured["product"], "signedBodySha256": captured["bodySha256"],
        "inputSha256": digest_of(scene), "report": local,
    }  # fmt: skip


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("fixture", type=Path)
    parser.add_argument("--expect", choices=("refused", "manual"), default="refused")
    args = parser.parse_args()
    print(json.dumps(replay(json.loads(args.fixture.read_bytes()), args.expect), indent=2))
