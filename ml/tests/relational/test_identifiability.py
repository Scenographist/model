from dataclasses import replace
from pathlib import Path

import pytest

from scenographist_ml.canonical import parse_json
from scenographist_ml.errors import Refusal
from scenographist_ml.relational.identifiability import (
    MANIFEST,
    VARIANTS,
    View,
    authored,
    blind,
    canonical_graph,
    comparison,
    frozen,
    require_edge,
    roots,
    validate_blind,
    validate_case,
    validate_lineage,
    verify,
    views,
)


def test_manifest_repeats_and_matches_committed_report(tmp_path: Path) -> None:
    raw = frozen()
    assert raw.encode() == MANIFEST.read_bytes()
    assert frozen() == raw
    report = parse_json(raw)
    assert report["training"] == "not-granted"
    assert len(report["families"]) == 15
    assert {family["domain"] for family in report["families"]} == {"stage", "film", "game", "architecture"}
    assert report["counts"]["flip/compact"] == {"pairs": 15, "exact": 15, "alignedExact": 12, "nearOnly": 0, "contradictory": 12}
    assert report["counts"]["flip/relational"]["contradictory"] == 0
    assert report["counts"]["flip/relation-ablated"]["contradictory"] == 15
    assert all(r["contradictory"] == 0 for name, r in report["counts"].items() if name.startswith("control/"))
    damaged = tmp_path / "manifest.json"
    damaged.write_text(raw.replace('"winner":0', '"winner":1', 1))
    with pytest.raises(Refusal, match="independent replay"):
        verify(damaged)


@pytest.mark.parametrize("index", range(4))
def test_lineage_refuses_any_shared_component_in_another_partition(index: int) -> None:
    one, two, *_ = roots()
    alias = list(two.lineage)
    alias[index] = one.lineage[index]
    with pytest.raises(Refusal, match="lineage alias"):
        validate_lineage((one, replace(two, lineage=(alias[0], alias[1], alias[2], alias[3]))))
    with pytest.raises(Refusal, match="only development"):
        validate_lineage((replace(one, split="test"),))


@pytest.mark.parametrize("question", ("occlusion", "target-identity", "cue-dependency", "route-connectivity", "parent-placement"))
def test_independent_witness_edges_and_permutations(question: str) -> None:
    root = next(r for r in roots() if r.question == question)
    base, flipped, control = [authored(root, name) for name in VARIANTS]
    assert base.winner == control.winner != flipped.winner
    for case in (base, flipped, control):
        validate_case(root, case)
    with pytest.raises(Refusal, match="labels disagree"):
        validate_case(root, replace(base, winner=1 - base.winner))
    with pytest.raises(Refusal, match="required relation edge missing"):
        validate_case(root, replace(base, required_edge=(root.edge, "missing", "also-missing")))
    full = views(base.task)
    for reverse in (False, True):
        new = blind(base.task, "independent-test-name", reverse=reverse)
        assert base.task.scene.id != new.scene.id
        assert {c.id for c in base.task.candidates}.isdisjoint(c.id for c in new.candidates)
        validate_blind(full, views(new), reverse)
    leaked = {**full, "compact": replace(full["compact"], scene=(*full["compact"].scene, 1.0))}
    with pytest.raises(Refusal, match="compact changed after identifier blinding"):
        validate_blind(full, leaked, False)


def test_exact_graph_canonicalization_keeps_incidence_direction_and_repeated_edges() -> None:
    first = ((1.0,), (1.0,), (2.0,))
    edges = ((0, 1, (4.0,)), (1, 2, (5.0,)), (1, 2, (5.0,)))
    canonical = canonical_graph(first, edges)
    assert canonical == canonical_graph(first, ((1, 0, (4.0,)), (0, 2, (5.0,)), (0, 2, (5.0,))))
    assert canonical != canonical_graph(first, edges[:-1])
    assert canonical != canonical_graph(first, ((0, 1, (4.0,)), (2, 1, (5.0,)), (2, 1, (5.0,))))
    with pytest.raises(Refusal, match="edge missing"):
        require_edge(("route", "start", "end"), [("route", "end", "start")])


def test_near_match_keeps_numeric_features_and_mask() -> None:
    row = [0.0] * 7
    a = View((), ({"mask": True, "row": row}, {"mask": True, "row": row}))
    small = View((), ({"mask": True, "row": [*row[:-1], 0.000001]}, a.slots[1]))
    match = comparison("linear", a, small, 0, 1)
    assert (match["exact"], match["nearOnly"], match["distinguishingFields"]) == (False, True, ["unsupportedOps"])
    masked = View((), ({"mask": False, "row": row}, a.slots[1]))
    assert comparison("linear", a, masked, 0, 1)["nearOnly"] is False
