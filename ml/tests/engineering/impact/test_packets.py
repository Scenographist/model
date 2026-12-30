from __future__ import annotations

import hashlib
import json
from dataclasses import replace
from pathlib import Path
from typing import cast

import pytest

from scenographist_ml.engineering.impact import Analyzer, Change, Edge, Index, Kind, Locator, Node, Repo, Revisions, Scope, Source

REV = Revisions("1" * 40, "2" * 40)
STAFF = Scope("staff", "exhibit")
ROOT = Path(__file__).parents[4]
EXPECTED = ROOT / "contracts/evaluation/architecture-impact/expectations.v1.json"

# Candidate edges model output of trusted readers. The expected boundary lists
# are kept in a separate manifest, and do not come from the traversal.
CASES: dict[str, tuple[tuple[str, str, str, Kind], ...]] = {
    "contract-category": (
        ("wire-schema", "requirement", "wire", "contract"),
        ("schema-reader", "wire", "reader-py", "contract"),
        ("reader-native", "reader-py", "native", "ipc"),
        ("native-worker", "native", "worker-ts", "consumer"),
        ("worker-ci", "worker-ts", "ci", "workflow"),
        ("ci-regression", "ci", "test", "test"),
    ),
    "scene-coordinate": (
        ("scene-rule", "requirement", "wire", "requirement"),
        ("rule-transform", "wire", "native", "import"),
        ("transform-planner", "native", "reader-py", "call"),
        ("planner-studio", "reader-py", "worker-ts", "consumer"),
        ("studio-regression", "worker-ts", "test", "test"),
    ),
    "renderer-resolution": (
        ("render-budget", "requirement", "wire", "contract"),
        ("budget-generated", "wire", "generated", "generated"),
        ("generated-preview", "generated", "worker-ts", "consumer"),
        ("preview-ci", "worker-ts", "ci", "workflow"),
        ("ci-regression", "ci", "test", "test"),
    ),
    "cue-clock": (
        ("clock-rule", "requirement", "wire", "requirement"),
        ("rule-scheduler", "wire", "reader-py", "ipc"),
        ("scheduler-player", "reader-py", "worker-ts", "consumer"),
        ("player-timeline", "worker-ts", "native", "call"),
        ("timeline-regression", "native", "test", "test"),
    ),
}


class Reader:
    def __init__(self) -> None:
        self.epoch: str | None = "1"
        self.hidden: set[str] = set()
        self.visible = STAFF
        self.sources: dict[Locator, str] = {}
        self.reads: list[Locator] = []
        self.end_during_read = False

    def generation(self, scope: Scope) -> str | None:
        return self.epoch if scope == self.visible else None

    def allows(self, scope: Scope, locator: Locator) -> bool:
        return self.generation(scope) is not None and locator.path not in self.hidden

    def read(self, locator: Locator) -> str | None:
        self.reads.append(locator)
        if self.end_during_read:
            self.epoch = None
        return self.sources.get(locator)

    def source(self, repo: Repo, path: str, text: str, *, revisions: Revisions = REV) -> Source:
        data = (text + "\n").encode()
        blob = hashlib.sha1(f"blob {len(data)}\0".encode() + data, usedforsecurity=False).hexdigest()
        locator = Locator(repo, getattr(revisions, repo), path, blob, 1, 1)
        self.sources[locator] = text
        return Source(locator, text)


def candidates(case: str, reader: Reader) -> tuple[list[Node], list[Edge]]:
    nodes = {
        "requirement": Node("requirement", reader.source("model", "docs/case.md", f"require {case} frame evidence")),
        "wire": Node("wire", reader.source("model", "contracts/wire.json", '{"frame": "site"}')),
        "native": Node("native", reader.source("model", "native/compute.rs", "fn frame() -> CheckedFrame")),
        "reader-py": Node("reader-py", reader.source("model", "planner/frame.py", "def frame() -> SiteFrame:")),
        "worker-ts": Node("worker-ts", reader.source("product", "worker/frame.ts", "export function frame(input: SceneFrame)")),
        "generated": Node("generated", reader.source("product", "generated/reader.ts", "export type Frame = CheckedFrame")),
        "ci": Node("ci", reader.source("product", ".github/workflows/check.yml", "- run: npm test -- frame.test.ts")),
        "test": Node("test", reader.source("product", "test/frame.test.ts", "test('a scene stays in its frame', checkFrame)")),
        "unrelated": Node("unrelated", reader.source("model", "native/unrelated.test.rs", "// Similar words: resolution, frame, clock")),
    }
    edges = [Edge(id_, a, b, kind, "bound", nodes[a].source) for id_, a, b, kind in CASES[case]]
    edges.append(Edge("words-only", "requirement", "unrelated", "test", "lexical", nodes["requirement"].source))
    edges.append(Edge("cycle", "worker-ts", "requirement", "import", "bound", nodes["worker-ts"].source))
    return list(nodes.values()), edges


def expected(case: str) -> dict[str, list[str]]:
    return cast("dict[str, list[str]]", json.loads(EXPECTED.read_text())["cases"][case])


@pytest.mark.parametrize("case", tuple(CASES))
def test_critical_boundaries_have_exact_reachable_witnesses(case: str) -> None:
    reader = Reader()
    nodes, edges = candidates(case, reader)
    boundaries = expected(case)
    change = Change(("requirement",), tuple(edge for group in boundaries.values() for edge in group), 20)
    analyzer = Analyzer(reader, reader.read)
    packet = analyzer.analyze(Index(REV, nodes, edges), STAFF, change)
    assert packet.state == "ready" and packet.blocked == ()
    assert {edge.id for edge in packet.edges} - {"cycle"} == set(change.boundaries)
    for kind, ids in boundaries.items():
        assert sorted(edge.id for edge in packet.edges if edge.kind == kind and edge.id != "cycle") == sorted(ids)
    assert {node.id for node in packet.sources}.isdisjoint({"unrelated"})
    assert all(reader.sources[edge.witness.locator] == edge.witness.quote for edge in packet.edges)
    before = len(reader.reads)
    assert packet == analyzer.analyze(Index(REV, reversed(nodes), reversed(edges)), STAFF, change)
    assert len(reader.reads) == before
    assert len(set(reader.reads)) == packet.nodes_read


def test_absent_and_denied_generated_reader_return_identical_packets() -> None:
    reader = Reader()
    nodes, edges = candidates("renderer-resolution", reader)
    index = Index(REV, nodes, edges)
    change = Change(("requirement",), ("budget-generated", "generated-preview"), 20)
    reader.hidden = {"generated/reader.ts"}
    analyzer = Analyzer(reader, reader.read)
    denied = analyzer.analyze(index, STAFF, change)
    assert denied.state == "incomplete" and denied.blocked == change.boundaries
    assert all(loc.path not in reader.hidden for loc in reader.reads)
    visible = Index(REV, (n for n in nodes if n.id != "generated"), (e for e in edges if "generated" not in {e.start, e.end}))
    assert denied == analyzer.analyze(visible, STAFF, change)
    assert "generated/reader.ts" not in repr(denied)


def test_wrong_revision_wrong_repository_and_fabricated_authority_fail() -> None:
    reader = Reader()
    nodes, edges = candidates("contract-category", reader)
    original = nodes[0].source.locator
    for locator in [replace(original, repo="product"), replace(original, commit="0" * 40)]:
        with pytest.raises(ValueError, match="another revision"):
            Index(REV, [replace(nodes[0], source=Source(locator, "anything"))], [])
    for path in ["../outside", "/absolute", "generated//reader.ts", "bad\\path"]:
        with pytest.raises(ValueError, match="tracked repository path"):
            replace(original, path=path)
    with pytest.raises(ValueError, match="unrecognized boundary"):
        Index(REV, nodes, [replace(edges[0], kind=cast("Kind", "deployed"))])
    with pytest.raises(TypeError):
        Edge(**{**vars(edges[0]), "owner": "self-appointed"})


def test_replacement_source_inference_and_moved_files() -> None:
    reader = Reader()
    nodes, edges = candidates("cue-clock", reader)
    a = Analyzer(reader, reader.read)
    clock = edges[0]
    change = Change(("requirement",), ("clock-rule", "rule-scheduler"), 20)
    wrong = replace(clock, witness=replace(clock.witness, quote="same line, different contract"))
    blocked = a.analyze(Index(REV, nodes, [wrong, *edges[1:]]), STAFF, change)
    assert blocked.unresolved == ("clock-rule",) and blocked.blocked == change.boundaries
    inferred = a.analyze(Index(REV, nodes, [replace(clock, proof="inferred"), *edges[1:]]), STAFF, change)
    assert inferred == blocked
    moved = next(n for n in nodes if n.id == "wire")
    changed = replace(moved, source=reader.source("model", "contracts/moved.json", moved.source.quote))
    reader.sources.pop(moved.source.locator)
    renamed_nodes = [changed if n == moved else n for n in nodes]
    with pytest.raises(ValueError, match="outside its endpoints"):
        Index(REV, renamed_nodes, edges)
    uncertain = replace(edges[1], witness=changed.source, proof="inferred")
    assert a.analyze(Index(REV, renamed_nodes, [edges[0], uncertain, *edges[2:]]), STAFF, change).blocked == ("rule-scheduler",)


def test_reader_scope_and_revocation_discard_all_cached_shape() -> None:
    reader = Reader()
    nodes, edges = candidates("scene-coordinate", reader)
    index = Index(REV, nodes, edges)
    change = Change(("requirement",), ("scene-rule", "rule-transform"), 20)
    analyzer = Analyzer(reader, reader.read)
    assert analyzer.analyze(index, STAFF, change).state == "ready"
    foreign = analyzer.analyze(index, Scope("staff", "another project"), change)
    assert foreign.state == "denied" and foreign.nodes_read == 0 and not foreign.edges and not foreign.sources and not foreign.blocked
    reader.epoch = None
    assert analyzer.analyze(index, STAFF, change) == foreign
    reader.epoch = "2"
    reader.end_during_read = True
    assert analyzer.analyze(index, STAFF, change) == foreign
    assert analyzer.analyze(index, STAFF, change) == foreign


def test_budget_and_both_revision_keys() -> None:
    reader = Reader()
    nodes, edges = candidates("scene-coordinate", reader)
    analyzer = Analyzer(reader, reader.read)
    change = Change(("requirement",), ("scene-rule",), 1)
    first = analyzer.analyze(Index(REV, nodes, edges), STAFF, change)
    assert (first.truncated, first.nodes_read, first.state) == (True, 1, "incomplete")
    for revision in [replace(REV, model="3" * 40), replace(REV, product="4" * 40)]:
        current = reader.source("model", "docs/case.md", "scene", revisions=revision)
        before = len(reader.reads)
        assert analyzer.analyze(Index(revision, [Node("requirement", current)], []), STAFF, change).revisions == revision
        assert len(reader.reads) == before + 1


def test_boundary_precision_and_recall_against_two_controls() -> None:
    report: dict[str, dict[str, dict[str, list[str]]]] = {}
    for case in CASES:
        reader = Reader()
        nodes, edges = candidates(case, reader)
        wanted = expected(case)
        by_id = {node.id: node.source.quote for node in nodes}
        # Compare critical boundaries, leaving the known cycle to its traversal control.
        candidates_by_id = {edge.id: edge.kind for edge in edges if edge.id != "cycle"}
        query = Change(("requirement",), tuple(edge for group in wanted.values() for edge in group), 20)
        analyze = Analyzer(reader, reader.read)
        typed = analyze.analyze(Index(REV, nodes, edges), STAFF, query)
        graph = analyze.analyze(Index(REV, nodes, [replace(edge, proof="bound") for edge in edges]), STAFF, query)
        lexical = {edge.id for edge in edges if "frame" in by_id[edge.end].lower() and edge.id in candidates_by_id}
        results = {"typed": {e.id for e in typed.edges}, "graph": {e.id for e in graph.edges}, "lexical": lexical}
        for arm, matches in results.items():
            for kind in sorted(set(candidates_by_id.values())):
                correct = set(wanted.get(kind, []))
                found = {edge for edge in matches if candidates_by_id.get(edge) == kind}
                by_kind = report.setdefault(case, {}).setdefault(arm, {})
                by_kind[f"{kind}.true"] = sorted(found & correct)
                by_kind[f"{kind}.unsupported"] = sorted(found - correct)
                by_kind[f"{kind}.missed"] = sorted(correct - found)
        assert report[case]["graph"]["test.unsupported"] == ["words-only"]
        assert "words-only" in report[case]["lexical"]["test.unsupported"]
        assert all(not values for label, values in report[case]["typed"].items() if not label.endswith(".true"))

    print(json.dumps(report, sort_keys=True))
