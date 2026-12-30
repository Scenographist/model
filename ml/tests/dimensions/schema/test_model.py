import copy
import re
from collections.abc import Callable
from typing import Any

import pytest

from scenographist_ml.dimensions.schema.model import Dimensions, read, to_json, view
from scenographist_ml.dimensions.schema.number import number
from scenographist_ml.dimensions.schema.report import load
from scenographist_ml.errors import Refusal

type Doc = dict[str, Any]
POLICY = "d" * 64
SCENE, SHEET, PLAN = ("take", "take-3"), ("reference-assertion", "sheet-1"), ("take-row", "plan-1")


def gallery() -> Doc:
    return copy.deepcopy(load("gallery.v1.json"))  # type: ignore[no-any-return]


def item(doc: Doc, part: str, key: str) -> Doc:
    return next(x for x in doc[part] if x["id"] == key)  # type: ignore[no-any-return]


def code(what: Callable[[], object]) -> str:
    with pytest.raises(Refusal) as e:
        what()
    return e.value.code


def test_the_example_reads_and_is_written_the_same_way() -> None:
    d = read(gallery())
    again = to_json(d)
    assert read(again) == d
    assert to_json(read(again)) == again
    ordered = {k: sorted(v, key=lambda x: x["id"]) if isinstance(v, list) else v for k, v in gallery().items()}
    # What went in comes out, apart from the reason for a withheld fact, which is itself not for everyone.
    item(ordered, "claims", "loan-x")["rights"]["status"] = "unknown"
    assert again == ordered


#: Part, id, the change, and the code it is refused with.
WRONG: list[tuple[str, str, Doc, str]] = [
    ("claims", "partition-x", {"unit": "ft"}, "UNIT_MISMATCH"),
    ("claims", "partition-width", {"unit": "m2"}, "UNIT_MISMATCH"),
    ("claims", "light-at", {"unit": "s"}, "UNIT_MISMATCH"),
    ("claims", "light-at", {"frameId": "sound"}, "UNIT_MISMATCH"),
    ("claims", "light-at", {"value": "1/2"}, "NOT_WHOLE"),
    ("claims", "light-at", {"value": "-1"}, "TIME_REFUSED"),
    ("claims", "light-at", {"axis": {"namespace": "time", "name": "event"}}, "AXIS_UNKNOWN"),
    ("claims", "stop-order", {"value": "3/2"}, "NOT_WHOLE"),
    ("claims", "partition-x", {"value": 1.2192}, "NUMBER_NOT_TEXT"),
    ("claims", "partition-x", {"value": "NaN"}, "NUMBER_REFUSED"),
    ("claims", "partition-x", {"value": "1.2"}, "AUTHORED_DIFFERS"),
    ("claims", "partition-x", {"authored": {"value": "4", "unit": "m2"}}, "UNIT_MISMATCH"),
    ("claims", "partition-x", {"authored": {"value": "4", "unit": "px"}}, "SCALE_NEEDED"),
    ("claims", "partition-x", {"axis": {"namespace": "space", "name": "t"}}, "AXIS_UNKNOWN"),
    ("claims", "partition-x", {"axis": {"namespace": "bim.cost", "name": "total"}}, "NOT_A_COORDINATE"),
    ("claims", "partition-x", {"axis": {"namespace": "bim.schedule", "name": "start"}}, "NOT_A_COORDINATE"),
    ("claims", "partition-x", {"axis": {"namespace": "asset.quality", "name": "level"}}, "NOT_A_COORDINATE"),
    ("claims", "partition-x", {"axis": {"namespace": "5d", "name": "x"}}, "NAMESPACE_UNKNOWN"),
    ("claims", "partition-x", {"frameId": "elsewhere"}, "FRAME_UNKNOWN"),
    ("claims", "partition-x", {"revision": 8}, "WRONG_REVISION"),
    ("claims", "partition-x", {"takeId": None}, "WRONG_REVISION"),
    ("claims", "partition-x", {"graphRef": "gallery/room-2#object:partition"}, "WRONG_SCENE"),
    ("claims", "partition-x", {"sources": []}, "SOURCE_MISSING"),
    ("claims", "partition-x", {"status": "unknown"}, "STATUS_REFUSED"),
    ("claims", "partition-x", {"basis": "assumed"}, "STATUS_REFUSED"),
    ("claims", "partition-x", {"basis": "measured"}, "SPREAD_REFUSED"),
    ("claims", "partition-z", {"uncertainty": {"kind": "within", "value": "0"}}, "SPREAD_REFUSED"),
    ("claims", "partition-area", {"method": None}, "METHOD_MISSING"),
    ("claims", "partition-width", {"value": "-3"}, "MEASURE_REFUSED"),
    ("claims", "partition-width", {"frameId": "scene-world"}, "FRAME_REFUSED"),
    ("claims", "partition-x", {"rights": {"status": "revoked", "policy": POLICY}}, "RIGHTS_REFUSED"),
    ("claims", "partition-x", {"rights": {"status": "granted", "policy": "c" * 64}}, "RIGHTS_STALE"),
    ("claims", "lamp-z", {"readings": []}, "STATUS_REFUSED"),
    ("claims", "lamp-z", {"readings": [{"value": "-1", "source": 0}, {"value": "-1", "source": 1}]}, "STATUS_REFUSED"),
    ("claims", "lamp-z", {"readings": [{"value": "-1", "source": 0}, {"value": "-2", "source": 2}]}, "STATUS_REFUSED"),
    ("claims", "lamp-x-early", {"valid": {"clockId": "score", "from": "0", "to": "576001"}}, "CLAIMED_TWICE"),
    ("claims", "lamp-x-early", {"valid": None}, "CLAIMED_TWICE"),
    ("claims", "lamp-x-early", {"valid": {"clockId": "score", "from": "5", "to": "5"}}, "TIME_REFUSED"),
    ("claims", "lamp-x-early", {"valid": {"clockId": "none", "from": "0", "to": "5"}}, "CLOCK_UNKNOWN"),
    ("claims", "loan-x", {"sources": [{"record": "take", "id": "take-3", "digest": "a" * 64, "pointer": ""}]}, "WITHHELD_LEAKS"),
    ("claims", "loan-x", {"valid": {"clockId": "score", "from": "0", "to": None}}, "WITHHELD_LEAKS"),
    ("claims", "loan-x", {"value": "1"}, "STATUS_REFUSED"),
    ("claims", "visit-held", {"value": "loud"}, "VARIANT_UNKNOWN"),
    ("claims", "visit-people", {"value": "41"}, "VARIANT_UNKNOWN"),
    ("claims", "visit-people", {"frameId": "nobody"}, "VARIANT_UNKNOWN"),
    ("claims", "partition-y", {"id": "partition-x"}, "ID_TWICE"),
    ("claims", "partition-x", {"extra": 1}, "SHAPE_REFUSED"),
    ("frames", "sheet-1", {"parent": "scan-1"}, "FRAME_REFUSED"),
    ("frames", "sheet-1", {"parent": "nowhere"}, "FRAME_UNKNOWN"),
    ("frames", "sheet-1", {"toParent": {"scale": "0", "axes": {"right": "+x", "down": "+z"}, "origin": {"x": "0", "z": "0"}}}, "SCALE_REFUSED"),
    ("frames", "sheet-1", {"toParent": {"scale": "1", "axes": {"right": "+x", "down": "+x"}, "origin": {"x": "0", "z": "0"}}}, "FRAME_REFUSED"),
    ("frames", "sheet-1", {"toParent": {"scale": "1", "axes": {"right": "+x", "down": "+z"}, "origin": {"x": "0"}}}, "FRAME_REFUSED"),
    ("frames", "sheet-1", {"toParent": None}, "FRAME_REFUSED"),
    ("frames", "photo-1", {"status": "known"}, "FRAME_REFUSED"),
    ("frames", "scene-world", {"axes": ["x", "y"]}, "FRAME_REFUSED"),
    ("frames", "stops-main", {"id": "score"}, "ID_TWICE"),
    ("clocks", "score", {"perSecond": None}, "RATE_REFUSED"),
    ("clocks", "score", {"perSecond": "-1"}, "RATE_REFUSED"),
    ("clocks", "score-seconds", {"perSecond": "1"}, "RATE_REFUSED"),
    ("variants", "visit", {"choices": ["standard"]}, "VARIANT_REFUSED"),
    ("variants", "visit", {"bounds": {"unit": "m", "least": "0", "most": "1"}}, "VARIANT_REFUSED"),
    ("variants", "visitors", {"bounds": {"unit": "min", "least": "1", "most": "40"}}, "UNIT_MISMATCH"),
    ("variants", "visitors", {"bounds": {"unit": "count", "least": "40", "most": "1"}}, "VARIANT_REFUSED"),
]


@pytest.mark.parametrize(("part", "key", "change", "expected"), WRONG)
def test_a_wrong_set_is_refused_as_a_whole(part: str, key: str, change: Doc, expected: str) -> None:
    doc = gallery()
    item(doc, part, key).update(change)
    assert code(lambda: read(doc)) == expected


def test_other_versions_and_frames_without_end_are_refused() -> None:
    assert code(lambda: read({**gallery(), "schema": "scenographist-model.dimensions/v2"})) == "SCHEMA_UNKNOWN"
    assert code(lambda: read({**gallery(), "graph": {"contract": "scenographist-model.experience-graph/v2", "digest": "e" * 64}})) == "SCHEMA_UNKNOWN"
    assert code(lambda: read([])) == "SCHEMA_UNKNOWN"
    doc = gallery()
    step = {"scale": "1", "axes": {"x": "+x", "y": "+y", "z": "+z"}, "origin": {"x": "0", "y": "0", "z": "0"}}
    blank = {"kind": "object", "axes": ["x", "y", "z"], "toParent": step, "status": "known", "sources": []}
    doc["frames"] += [{**blank, "id": "a", "parent": "b"}, {**blank, "id": "b", "parent": "a"}]
    assert code(lambda: read(doc)) == "FRAME_CYCLE"


def test_a_reader_sees_nothing_of_a_record_that_is_not_theirs() -> None:
    d = read(gallery())
    everything = view(d, POLICY, [SCENE, SHEET, PLAN])
    assert everything == d
    seen = view(d, POLICY, [SCENE])
    text = repr(to_json(seen))
    # Neither the values, nor the names of the choices, nor the record, nor how the sheet lies in the room.
    for secret in ("sheet-1'", "3/50", "'60'", "quiet", "standard", "plan-1", "'50'", "-11/10", "'40'"):
        assert secret not in text.replace("'id': 'sheet-1'", "").replace("'frameId': 'sheet-1'", "").replace("'parent': 'sheet-1'", ""), secret
    assert {k for k, c in seen.claims.items() if c.status == "withheld"} == {
        "sheet-right", "sheet-down", "visit-held", "visit-people", "lamp-z", "loan-x",
    }  # fmt: skip
    assert seen.claims["partition-x"] == d.claims["partition-x"]
    # The reduced set is a set like any other, and hiding twice changes nothing.
    assert read(to_json(seen)) == seen == view(seen, POLICY, [SCENE])


def test_a_dispute_never_becomes_one_of_its_values() -> None:
    d = read(gallery())
    c = d.claims["lamp-z"]
    assert (c.status, c.value, [str(x) for x, _ in c.readings]) == ("disputed", None, ["-1", "-11/10"])
    # Hiding one of the two sources may not leave the other looking like the answer.
    assert view(d, POLICY, [SCENE, PLAN]).claims["lamp-z"].readings == ()


def test_a_set_from_before_a_change_of_rights_is_refused() -> None:
    assert code(lambda: view(read(gallery()), "f" * 64, [SCENE, SHEET, PLAN])) == "RIGHTS_STALE"


def shape_accepts(doc: object, node: Doc, root: Doc) -> bool:
    """Only the words that the published schema uses. A word it does not know fails the test."""
    known = {"$ref", "$schema", "$id", "$defs", "title", "description", "type", "const", "enum", "oneOf", "required", "properties",
             "additionalProperties", "items", "minItems", "maxItems", "uniqueItems", "minLength", "maxLength", "minimum", "pattern"}  # fmt: skip
    assert set(node) <= known, set(node) - known
    if "$ref" in node:
        return shape_accepts(doc, root["$defs"][node["$ref"].rsplit("/", 1)[1]], root)
    if "oneOf" in node and sum(shape_accepts(doc, n, root) for n in node["oneOf"]) != 1:
        return False
    if ("const" in node and doc != node["const"]) or ("enum" in node and doc not in node["enum"]):
        return False
    kinds: dict[str, Callable[[object], bool]] = {
        "object": lambda v: isinstance(v, dict), "array": lambda v: isinstance(v, list), "string": lambda v: isinstance(v, str),
        "integer": lambda v: type(v) is int, "null": lambda v: v is None,
    }  # fmt: skip
    if "type" in node and not kinds[node["type"]](doc):
        return False
    if isinstance(doc, dict):
        props, rest = node.get("properties", {}), node.get("additionalProperties", True)
        return set(node.get("required", [])) <= set(doc) and all(
            shape_accepts(v, props[k], root) if k in props else rest is True or (rest is not False and shape_accepts(v, rest, root))
            for k, v in doc.items()
        )
    if isinstance(doc, list):
        unique = not node.get("uniqueItems") or all(x not in doc[:i] for i, x in enumerate(doc))
        return (
            unique
            and node.get("minItems", 0) <= len(doc) <= node.get("maxItems", len(doc))
            and all(shape_accepts(x, node["items"], root) for x in doc)
        )
    if isinstance(doc, str):
        return node.get("minLength", 0) <= len(doc) <= node.get("maxLength", len(doc)) and re.search(node.get("pattern", ""), doc) is not None
    return not isinstance(doc, int) or doc >= node.get("minimum", doc)


def test_the_published_schema_takes_what_the_reader_takes() -> None:
    schema = load("dimensions.v1.schema.json")
    for doc in (gallery(), to_json(read(gallery())), to_json(view(read(gallery()), POLICY, [SCENE]))):
        assert shape_accepts(doc, schema, schema)
    for part, key, change, expected in WRONG:
        doc = gallery()
        item(doc, part, key).update(change)
        # The rest needs the reader: a schema can't know which unit belongs to which axis.
        if expected in ("SHAPE_REFUSED", "NUMBER_NOT_TEXT", "NOT_A_COORDINATE", "NAMESPACE_UNKNOWN"):
            assert not shape_accepts(doc, schema, schema), (key, change)
    for text in ("NaN", "1e3", "+1", "01", "1.", "", "1/0"):
        broken = gallery()
        broken["clocks"][0]["perSecond"] = text
        assert not shape_accepts(broken, schema, schema), text
        assert code(lambda t=text: number(t)) == "NUMBER_REFUSED"  # type: ignore[misc]


def test_a_set_has_an_end() -> None:
    doc = gallery()
    doc["claims"] = [None] * 100_001
    assert code(lambda: read(doc)) == "SHAPE_REFUSED"
    assert isinstance(read(gallery()), Dimensions)
