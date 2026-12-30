"""Measure impact traversal and a same-scope cache replay on a synthetic chain."""

import hashlib
import json
import resource
import statistics
import sys
import time

from scenographist_ml.engineering.impact import Analyzer, Change, Edge, Index, Locator, Node, Revisions, Scope, Source

REV = Revisions("1" * 40, "2" * 40)
STAFF = Scope("fixture-reader", "bench")


class Access:
    def generation(self, scope: Scope) -> str | None:
        return "fixture-1" if scope == STAFF else None

    def allows(self, scope: Scope, locator: Locator) -> bool:
        return self.generation(scope) is not None


def source(i: int) -> Source:
    quote = f"// evidence for edge {i}"
    data = (quote + "\n").encode()
    blob = hashlib.sha1(f"blob {len(data)}\0".encode() + data, usedforsecurity=False).hexdigest()
    return Source(Locator("model", REV.model, f"fixture/{i}.rs", blob, 1, 1), quote)


def spread(samples: list[float]) -> dict[str, float]:
    return {"p50": statistics.median(samples), "p95": statistics.quantiles(samples, n=20, method="inclusive")[18]}


def main() -> None:
    size = int(sys.argv[1])
    if not 2 <= size <= 4096:
        raise ValueError("use a chain of between 2 and 4096 nodes")
    nodes = [Node(str(i), source(i)) for i in range(size)]
    edges = [Edge(f"edge-{i}", str(i), str(i + 1), "import", "bound", nodes[i].source) for i in range(size - 1)]
    index = Index(REV, nodes, edges)
    values = {n.source.locator: n.source.quote for n in nodes}
    change = Change(("0",), (edges[-1].id,), size)
    timings: list[float] = []
    cached: list[float] = []
    for _ in range(50):
        engine = Analyzer(Access(), values.get)
        t = time.perf_counter_ns()
        packet = engine.analyze(index, STAFF, change)
        timings.append((time.perf_counter_ns() - t) / 1e6)
        t = time.perf_counter_ns()
        replay = engine.analyze(index, STAFF, change)
        cached.append((time.perf_counter_ns() - t) / 1e6)
        if replay != packet or packet.state != "ready" or packet.nodes_read != size:
            raise RuntimeError("the benchmark did not traverse the same complete graph")
    print(
        json.dumps(
            {
                "evidence": "synthetic",
                "nodes": size,
                "nodesRead": size,
                "samples": len(timings),
                "coldMs": spread(timings),
                "cachedMs": spread(cached),
                "processPeakRssKiB": resource.getrusage(resource.RUSAGE_SELF).ru_maxrss,
                "indexDigest": index.digest,
            }
        )
    )


if __name__ == "__main__":
    main()
