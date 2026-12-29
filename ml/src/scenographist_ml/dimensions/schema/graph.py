"""Reads places out of an Experience Graph, version 1, without changing or copying it. One entity's property at a time."""

from collections.abc import Mapping
from fractions import Fraction
from typing import Any

from ...canonical import Json, js_number
from ...errors import need
from .model import GRAPH_CONTRACT
from .number import convert, written

#: The graph's two metric frames, as this contract writes them. The floor lies in the world at height nothing.
FRAMES: list[Json] = [
    {"id": "scene-world", "kind": "world", "axes": ["x", "y", "z"], "parent": None, "toParent": None, "status": "known", "sources": []},
    {
        "id": "scene-floor", "kind": "plan", "axes": ["x", "z"], "parent": "scene-world", "status": "known", "sources": [],
        "toParent": {"scale": "1", "axes": {"x": "+x", "z": "+z"}, "origin": {"x": "0", "y": "0", "z": "0"}},
    },
]  # fmt: skip


def _amount(v: object) -> Fraction:
    need(isinstance(v, int | float) and not isinstance(v, bool), "GRAPH_REFUSED", "not a number")
    assert isinstance(v, int | float)  # noqa: S101
    # The decimal that the graph writes, not the binary number next to it.
    return Fraction(js_number(v))


def position(graph: Mapping[str, Any], ref: str, policy: str) -> list[dict[str, Json]]:
    """The claims for where one entity is. A withheld entity gives withheld claims, and an unresolved one gives unknown ones."""
    need(graph.get("contract") == GRAPH_CONTRACT, "SCHEMA_UNKNOWN", f"only {GRAPH_CONTRACT} is read here")
    found = [e for e in graph["entities"] if e["ref"] == ref]
    need(len(found) == 1, "GRAPH_REFUSED", "not one entity with this reference")
    e = found[0]
    need(e["frame"] in ("scene-world", "scene-floor"), "FRAME_UNKNOWN", "this entity is not in metres of the scene")
    axes = ("x", "y", "z") if e["frame"] == "scene-world" else ("x", "z")
    hidden = e["status"] == "withheld" or e["grant"]["status"] != "granted"
    at = None if hidden else e["properties"].get("position")
    need(hidden or e["units"].get("position") == "m", "UNIT_MISMATCH", "the graph gives no position in metres")
    known = at is not None and e["status"] == "valid"
    source: Json = {k: e["source"][k] for k in ("record", "id", "digest", "pointer")}
    out: list[dict[str, Json]] = []
    for a in axes:
        out.append({
            "id": f"{ref}/{a}", "graphRef": ref, "revision": graph["revision"], "takeId": graph["takeId"], "frameId": e["frame"],
            "axis": {"namespace": "space", "name": a}, "status": "withheld" if hidden else "known" if known else "unknown",
            "value": written(convert(_amount(at[a]), "m", "m")) if known and at else None, "unit": "m", "authored": None,
            "readings": [], "valid": None,
            # The graph doesn't say how well a stored number is known.
            "uncertainty": {"kind": "unknown", "value": None}, "basis": "stated" if known else None, "evidence": e["evidence"] if known else None,
            "method": e["derivation"]["method"] if known and e["evidence"] == "derived" else None, "sources": [] if hidden else [source],
            "rights": {"status": "unknown" if hidden else "granted", "policy": policy},
        })  # fmt: skip
    return out
