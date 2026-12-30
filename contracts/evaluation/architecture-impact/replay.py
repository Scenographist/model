"""Render the impact packet for a curated fixture prepared by the Git reader."""

import json
import sys
from dataclasses import asdict
from pathlib import Path
from typing import Any

from scenographist_ml.engineering.impact import PACKET_SCHEMA, Analyzer, Change, Edge, Index, Locator, Node, Revisions, Scope, Source

_SCOPE = Scope("fixture-reader", "architecture-example")


class FixtureAccess:
    def generation(self, scope: Scope) -> str | None:
        return "fixture-1" if scope == _SCOPE else None

    def allows(self, scope: Scope, locator: Locator) -> bool:
        return self.generation(scope) is not None


def source(value: dict[str, Any]) -> Source:
    return Source(Locator(**value["locator"]), value["quote"])


def main() -> None:
    fixture = json.loads(Path(sys.argv[1]).read_text())
    if fixture["schema"] != "sceno.model.architecture-impact-source-fixture/v1":
        raise ValueError("use the curated Git fixture")
    revisions = Revisions(**fixture["revisions"])
    packets = {}
    for family, suite in fixture["suites"].items():
        nodes = [Node(row["id"], source(row["source"])) for row in suite["nodes"]]
        edges = [Edge(**{**row, "witness": source(row["witness"])}) for row in suite["edges"]]
        spans = {node.source.locator: node.source.quote for node in nodes}
        impact = Analyzer(FixtureAccess(), spans.get)
        packet = impact.analyze(Index(revisions, nodes, edges), _SCOPE, Change(("requirement",), tuple(suite["expected"]), 64))
        packets[family] = {"requirement": suite["requirement"], **asdict(packet)}
    receipt = {
        "schema": PACKET_SCHEMA,
        "productEvidence": fixture["productEvidence"],
        "contractMirror": fixture["contractMirror"],
        "packets": packets,
    }
    print(json.dumps(receipt, indent=2))


if __name__ == "__main__":
    main()
