"""The piece of a graph was written by the projector in `src/scene/graph`; `tests/scene/graph/dimensions.test.ts` keeps it true."""

import copy
from typing import Any

import pytest

from scenographist_ml.dimensions.schema.graph import FRAMES, position
from scenographist_ml.dimensions.schema.model import GRAPH_CONTRACT, SCHEMA, Dimensions, read
from scenographist_ml.dimensions.schema.report import load, report

from .test_model import POLICY, code

G = "project-1/scene-1#"


def piece() -> dict[str, Any]:
    return copy.deepcopy(load("graph-piece.v1.json"))  # type: ignore[no-any-return]


def of(graph: dict[str, Any], ref: str) -> Dimensions:
    return read({
        "schema": SCHEMA, "graph": {"contract": GRAPH_CONTRACT, "digest": graph["digest"]}, "projectId": graph["projectId"],
        "sceneId": graph["sceneId"], "revision": graph["revision"], "takeId": graph["takeId"], "policy": POLICY, "frames": FRAMES,
        "clocks": [], "variants": [], "claims": position(graph, ref, POLICY),
    })  # fmt: skip


def test_places_of_a_graph_are_read_as_the_graph_wrote_them() -> None:
    lamp = of(piece(), f"{G}geometry:lamp-1")
    # 4.6 is 23/5, and not the binary number next to it.
    assert {c.axis: str(c.value) for c in lamp.claims.values()} == {"x": "1", "y": "23/5", "z": "0"}
    c = lamp.claims[f"{G}geometry:lamp-1/y"]
    assert (c.basis, c.evidence, c.spread, c.sources[0].pointer[:9]) == ("stated", "stored", "unknown", "/objects/")
    stop = of(piece(), f"{G}point-of-interest:poi-1")
    assert {c.axis: (str(c.value), c.frame) for c in stop.claims.values()} == {"x": ("5", "scene-floor"), "z": ("0", "scene-floor")}


@pytest.mark.parametrize(
    "change", [{"status": "withheld"}, *({"grant": {"status": s, "reference": None}} for s in ("denied", "revoked", "expired", "unknown"))]
)
def test_without_a_permission_only_the_place_of_a_fact_is_left(change: dict[str, Any]) -> None:
    graph = piece()
    next(e for e in graph["entities"] if e["ref"].endswith("lamp-1")).update(change)
    d = of(graph, f"{G}geometry:lamp-1")
    assert {(c.status, c.value, c.sources) for c in d.claims.values()} == {("withheld", None, ())}


def test_what_the_graph_could_not_resolve_stays_unknown() -> None:
    graph = piece()
    next(e for e in graph["entities"] if e["ref"].endswith("lamp-1"))["status"] = "unresolved"
    assert {c.status for c in of(graph, f"{G}geometry:lamp-1").claims.values()} == {"unknown"}


def test_what_is_no_place_in_metres_is_refused() -> None:
    graph = piece()
    assert code(lambda: position(graph, f"{G}cue:cue-1", POLICY)) == "FRAME_UNKNOWN"
    assert code(lambda: position(graph, f"{G}geometry:none", POLICY)) == "GRAPH_REFUSED"
    assert code(lambda: position({**graph, "contract": "other/v1"}, f"{G}geometry:lamp-1", POLICY)) == "SCHEMA_UNKNOWN"
    next(e for e in graph["entities"] if e["ref"].endswith("lamp-1"))["units"]["position"] = "mm"
    assert code(lambda: position(graph, f"{G}geometry:lamp-1", POLICY)) == "UNIT_MISMATCH"


def test_reading_changes_nothing_in_the_graph() -> None:
    graph = piece()
    of(graph, f"{G}geometry:lamp-1")
    assert graph == piece()


def test_the_published_report_is_what_the_code_gives() -> None:
    assert load("round-trip.v1.json") == report()
