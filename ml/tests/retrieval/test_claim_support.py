import json
from collections import Counter
from dataclasses import replace
from pathlib import Path
from statistics import median
from time import perf_counter_ns
from tracemalloc import get_traced_memory, start, stop
from typing import Any

import numpy as np
import pytest

from scenographist_ml.canonical import sha256_hex
from scenographist_ml.retrieval.claim_support import Claim, Fact, Scope, Source, Witness, verify
from scenographist_ml.retrieval.embed import HashEncoder

FIXTURE = Path(__file__).parents[3] / "contracts/evaluation/claim-support/development.v1.json"
DATA = json.loads(FIXTURE.read_bytes())
SCOPE = Scope("development", "answer", "r4", 7)
FAMILIES = [(domain, entity) for domain, entities in DATA["families"].items() for entity in entities]


def family(domain: str, entity: str) -> tuple[Claim, dict[str, Witness]]:
    left, right, confirmed = {
        "repository": (("symbol", "returns reference"), ("caller", "consumes reference"), ("trace", "shared call confirmed")),
        "scene": (("measure", "clear width 900 mm"), ("rule", "requires 850 mm"), ("witness", "measured passage 900 mm")),
        "rights": (("asset", "export requested"), ("grant", "recipient approved"), ("receipt", "export rights verified")),
        "knowledge": (("product", "statement current"), ("research", "value corroborated"), ("decision", "dispute resolved")),
    }[domain]
    a, b, alternate = (Fact(entity, k, v) for k, v in (left, right, confirmed))

    def file(label: str, fact: Fact, scope: Scope = SCOPE) -> Witness:
        name = f"{domain}:{entity}:{label}"
        return Witness(Source(name, sha256_hex(name), scope), (fact,))

    return Claim(entity, ((a, b), (alternate,))), {
        "primary": file("primary", a),
        "constraint": file("constraint", b),
        "alternate": file("alternate", alternate),
        "distractor": file("distractor", Fact(entity, "description", f"{left[1]} {right[1]} example only")),
        "stale": file("stale", b, replace(SCOPE, revision="r3")),
        "conflict": file("conflict", replace(b, value="another incompatible value")),
    }


@pytest.mark.parametrize(("domain", "entity"), FAMILIES, ids=[name for _, name in FAMILIES])
@pytest.mark.parametrize("variant", DATA["variants"])
def test_independently_specified_paths(domain: str, entity: str, variant: str) -> None:
    claim, rows = family(domain, entity)
    spec = DATA["variants"][variant]
    available = [rows[name] for name in spec["available"]]
    deny = rows["constraint"].source if variant == "withheld" else None
    result = verify([claim], available, SCOPE, lambda s: s != deny)
    assert bool(result) is spec["expected"]
    if result:
        assert result[0].citations == tuple(rows[name].source for name in spec["available"])
    if deny is not None:
        assert result == verify([claim], [row for row in available if row.source != deny], SCOPE, lambda _: True)


def test_a_warm_shortlist_cannot_release_a_newly_withdrawn_or_foreign_witness() -> None:
    claim, rows = family("scene", "gallery entrance")
    primary, constraint = (rows[k] for k in ("primary", "constraint"))
    calls: Counter[Source] = Counter()

    def changing(source: Source) -> bool:
        calls[source] += 1
        return source != constraint.source or calls[source] == 1

    assert verify([claim], [primary, constraint], SCOPE, changing) == ()
    assert calls[constraint.source] == 2
    foreign = replace(constraint, source=replace(constraint.source, scope=replace(SCOPE, project="another")))
    assert verify([claim], [primary, foreign], SCOPE, lambda _: True) == ()
    assert verify([claim], [primary, primary, constraint], SCOPE, lambda _: True) == ()
    assert verify([claim], [primary, constraint], SCOPE, lambda _: True)


def replay() -> dict[str, Any]:
    encoder = HashEncoder(64)
    metrics: dict[str, Any] = {}
    start()
    try:
        for domain in DATA["families"]:
            entries = [entity for d, entity in FAMILIES if d == domain]
            stats = {arm: Counter[str]() for arm in ("lexical", "computed-hybrid", "typed-support")}
            elapsed: dict[str, list[float]] = {arm: [] for arm in stats}
            ranks: dict[str, list[tuple[int, bool]]] = {arm: [] for arm in stats}
            for entity in entries:
                claim, rows = family(domain, entity)
                facts = claim.alternatives[0]
                query = f"{entity} {facts[0].value} {facts[1].value}"
                for name, spec in DATA["variants"].items():
                    visible = [rows[k] for k in spec["available"] if name != "withheld" or k != "constraint"]
                    texts = [f"{entity} {w.facts[0].value}" for w in visible]
                    complete = [rows[k].source for k in spec["available"]] if spec["expected"] else []
                    for arm, counters in stats.items():
                        begin = perf_counter_ns()
                        matching = set(query.casefold().split())
                        word_rank = sorted(range(len(texts)), key=lambda i: (-len(matching & set(texts[i].casefold().split())), i))
                        order = word_rank
                        if arm != "lexical":
                            encoded = encoder.encode([encoder.tokenize(t) for t in [query, *texts]])
                            scores = encoded[1:] @ encoded[0] / np.maximum(1, np.linalg.norm(encoded[1:], axis=1))
                            vector_rank = sorted(range(len(texts)), key=lambda i: (-float(scores[i]), i))
                            order = sorted(range(len(texts)), key=lambda i: (-1 / (61 + word_rank.index(i)) - 1 / (61 + vector_rank.index(i)), i))
                        top = [visible[i] for i in order[:5]]
                        if arm == "typed-support":
                            supported = verify([claim], top, SCOPE, lambda _: True)
                            admitted = bool(supported)
                            cited = [s for hit in supported for s in hit.citations]
                        else:
                            admitted = bool(top and matching & set(texts[order[0]].casefold().split()))
                            cited = [w.source for w in top] if admitted else []
                        right = set(complete) <= set(cited) and bool(complete)
                        rank = next((i for i in range(1, len(cited) + 1) if complete and set(complete) <= set(cited[:i])), 0)
                        elapsed[arm].append((perf_counter_ns() - begin) / 1e6)
                        ranks[arm].append((rank, bool(complete)))
                        counters["queries"] += 1
                        counters["positive"] += bool(complete)
                        counters["declined"] += not admitted
                        counters["falseRefusals"] += bool(complete) and not admitted
                        counters["completeClaims"] += right
                        counters["unsupportedAccepts"] += admitted and not right
                        counters["unauthorizedCitations"] += sum(s.scope != SCOPE for s in cited)
                        counters["alternatePathsRecovered"] += name == "alternate" and right
            result = {}
            for arm, counters in stats.items():
                positives = [rank for rank, yes in ranks[arm] if yes]
                ordered = sorted(elapsed[arm])
                result[arm] = dict(counters) | {
                    "proofRecallAt5": sum(0 < rank <= 5 for rank in positives) / len(positives),
                    "proofMrrAt10": sum(1 / rank if 0 < rank <= 10 else 0 for rank in positives) / len(positives),
                    "p50Ms": median(ordered),
                    "p95Ms": ordered[(95 * len(ordered) + 99) // 100 - 1],
                }
            metrics[domain] = result
        peak = get_traced_memory()[1]
    finally:
        stop()
    return {
        "fixtureSha256": sha256_hex(FIXTURE.read_bytes()),
        "computedEncoderSha256": encoder.identity.digest,
        "families": len(FAMILIES),
        "variants": len(DATA["variants"]),
        "evidence": "synthetic-development",
        "armsByDomain": metrics,
        "peakTracedBytes": peak,
        "learnedQualification": "blocked",
    }


if __name__ == "__main__":
    print(json.dumps(replay(), indent=2))
