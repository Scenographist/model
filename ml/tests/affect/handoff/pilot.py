"""Reproduce the original offline Rain Cabinet design, review and undo receipt."""

from dataclasses import replace
from math import hypot
from typing import Any

from scenographist_ml.affect.handoff import Authority, Scene, Sources, assemble, compare, inspect
from scenographist_ml.affect.handoff.providers import FEATURES, HYPOTHESIS, RATINGS_SCHEMA
from scenographist_ml.affect.hypotheses import Evidence, generate
from scenographist_ml.affect.schema import ExposureContext
from scenographist_ml.canonical import Json, canonical, digest_of
from scenographist_ml.data.scene import apply_ops, read_op, read_scene

from .fixture import BRIEF, SCALE, STUDIO, build, concept_context, item_at, live, request


class GeometryFeatures:
    def __init__(self, contact: ExposureContext, depth: float) -> None:
        self.contact = contact
        self.depth = depth

    def to_json(self) -> dict[str, Json]:
        source: dict[str, Json] = {
            "artifactSha256": self.contact.graph_sha256,
            "fragmentSha256": digest_of([self.contact.digest(), "fixture-analytic-line"]),
            "dependencies": [],
            "basis": "simulated",
            "fidelity": "analytic",
            "frame": "scene-floor",
            "calibrationSha256": digest_of("fixture scale specified in metres"),
            "synthetic": True,
            "occupancy": "unspecified",
        }
        return {"schema": FEATURES, "exposure": self.contact.to_json(), "features": [
            {"name": "clearSightlineDepth", "unit": "m", "status": "known", "value": self.depth, "method": "original-empty-view-reference",
             "interval": [self.depth, self.depth], "reason": None, "source": source},
            {"name": "illuminance", "unit": "lx", "status": "unknown", "value": None, "method": None,
             "interval": None, "reason": "unmeasured", "source": None},
        ]}  # fmt: skip

    def digest(self) -> str:
        return digest_of(self.to_json())


class FixtureRatings:
    def __init__(self, exposure: ExposureContext, *, suppressed: bool = False) -> None:
        self.exposure = exposure
        self.suppressed = suppressed

    def json(self) -> dict[str, Json]:
        x = self.exposure
        values = [0, 0, 12, 0, 0] if x.revision == 3 else [0, 0, 0, 12, 0]
        signal = str(values.index(12) + 1)
        released = not self.suppressed
        body: dict[str, Json] = {
            "schema": RATINGS_SCHEMA, "protocolSha256": digest_of("math fixture protocol"), "instrument": x.instrument.to_json(),
            "synthetic": True, "humanCount": 0, "primaryConstruct": "valence", "minCohort": 10, "withdrawn": 0, "paired": [],
            "cells": [{"exposure": x.to_json(), "occasion": "end", "locale": "en-GB", "construct": "valence", "scale": SCALE,
                       "status": "available" if released else "privacy-suppressed",
                       "independentParticipants": 12 if released else None, "missingness": None,
                       "distribution": [{"value": str(i+1), "participants": n} for i,n in enumerate(values)] if released else None,
                       "median": signal if released else None, "iqr": [signal, signal] if released else None,
                       "uncertainty": {"low": signal, "high": signal, "coverage": "19/20", "method": "participant-percentile", "rounds": 200}
                       if released else None, "uncertaintyStatus": "estimated" if released else "unavailable"}],
        }  # fmt: skip
        return {**body, "sha256": digest_of(body)}


def concepts(scene: Scene) -> dict[str, Json]:
    brief: dict[str, Any] = {
        "schema": "scenographist-model.affect-concept-brief/v1",
        "purpose": "concept-design",
        "intentions": [{"id": "awe", "priority": 5}],
        "locale": "en-GB",
        "scale": "journey",
        "context": "rain-cabinet",
        "channels": [],
        "preferences": [],
        "fixture": True,
    }
    return generate(canonical(brief), concept_context(scene), Evidence("rain-cabinet", "synthetic-cohort"))


def hypothesis_fixture(contact: ExposureContext) -> dict[str, Json]:
    body: dict[str, Json] = {
        "schema": HYPOTHESIS, "exposureSha256": contact.digest(), "synthetic": True, "id": "prism-discovery",
        "intention": "wonder", "channel": "architecture", "applicability": "limited-transfer", "status": "qualified-reference",
        "citations": [{"item": "rain-fixture-citation", "reference": "fixture:rain-cabinet-design", "revision": "fixture-1",
                       "location": "synthetic section 1", "evidenceClass": "expert-opinion", "reportedDirection": None}],
    }  # fmt: skip
    return {**body, "sha256": digest_of(body)}


def rich(revision: int) -> Scene:
    scene = build(revision)
    packet = concepts(scene)

    def geometry(exposure: ExposureContext) -> GeometryFeatures:
        prism_x = item_at(exposure.revision)["scene"]["objects"][3]["position"]["x"]
        z = -1 if exposure.modality == "VR" else 3
        return GeometryFeatures(exposure, hypot(prism_x - 2, z))

    return replace(
        scene, sources=Sources(geometry, lambda e: packet if e.modality == "VR" else None, FixtureRatings, lambda e: (hypothesis_fixture(e),))
    )


def replay() -> dict[str, Json]:
    before, after = rich(3), rich(4)
    draft: dict[str, Any] = concepts(before)
    assert draft["status"] == "preview"
    proposal = next(r["preview"] for r in draft["alternatives"] if r["id"] == "move-prism")
    original, revised = concept_context(before).planner.task.scene, read_scene(item_at(4)["scene"])
    forward = tuple(read_op(item["op"]) for item in proposal["forward"]["body"]["actions"])
    inverse = tuple(read_op(op) for op in proposal["inverse"]["operations"])
    previewed = apply_ops(original, forward)
    assert previewed.digest() == proposal["afterSha256"]
    assert replace(previewed, revision=4) == revised
    assert apply_ops(previewed, inverse) == original
    states = {s.journey.journey.revision: live(s) for s in (before, after)}
    authority = Authority(lambda _, revision, __: states.get(revision), lambda *_: True)
    a = assemble(request(before), viewer=STUDIO, scene=before, authority=authority)
    b = assemble(request(after), viewer=STUDIO, scene=after, authority=authority)
    states[after.journey.journey.revision] = live(after, immersive=False)
    fallback = assemble(request(after, access=["quiet", "captions", "step-free"]), viewer=STUDIO, scene=after, authority=authority)
    panels = inspect(fallback)
    states[after.journey.journey.revision] = live(after)
    body: dict[str, Json] = {
        "schema": "scenographist-model.affect-pilot-receipt/v1", "synthetic": True, "briefSha256": digest_of(BRIEF),
        "originalReviewSha256": a.sha256, "revisedReviewSha256": b.sha256,
        "edit": {"previewSha256": digest_of(proposal), "beforePlannerSha256": original.digest(), "afterPlannerSha256": previewed.digest(),
                 "undoPlannerSha256": apply_ops(previewed, inverse).digest(), "reopenedTakeSha256": after.journey.journey.revision.take_digest},
        "comparison": compare(a, b), "accessibleInspector": panels,
        "softwareStudy": "tabulated synthetic regression cohorts",
    }  # fmt: skip
    return {**body, "sha256": digest_of(body)}


if __name__ == "__main__":
    print(canonical(replay()))
