import json
from collections import defaultdict
from collections.abc import Callable
from dataclasses import replace
from pathlib import Path
from statistics import median
from time import perf_counter_ns
from tracemalloc import get_traced_memory, start, stop
from typing import Any, cast

import pytest

from scenographist_ml.canonical import sha256_hex
from scenographist_ml.retrieval.design_assets import (
    AssetAction,
    AssetVersion,
    Placeholder,
    Reference,
    Request,
    Scope,
    find,
    prepare_template,
)

FIXTURE = Path(__file__).parents[4] / "contracts/experience/retrieval/design_assets/development.v1.json"
DATA = json.loads(FIXTURE.read_bytes())
PROJECT = "fictional-gallery"


def version(project: str, name: str) -> AssetVersion:
    return AssetVersion(project, name, "v1", sha256_hex(f"{project}/{name}".encode()))


def catalogue() -> tuple[list[Reference], dict[AssetVersion, set[str]]]:
    refs: list[Reference] = []
    grants: dict[AssetVersion, set[str]] = {}
    for entry in DATA["catalogue"]:
        fields = dict(entry)
        project = fields.pop("project", PROJECT)
        identity = version(project, fields.pop("id"))
        source = version(project, f"original-{identity.asset_id}")
        allowed = set(fields.pop("allow"))
        grants[identity] = allowed
        grants[source] = set() if fields.pop("source_held", False) else allowed.copy()
        if "dimensions_mm" in fields:
            fields["dimensions_mm"] = tuple(fields["dimensions_mm"])
            fields.setdefault("size_resolved", True)
        refs.append(Reference(identity, (source,), attribution=("Fictional studio",), **fields))
    return refs, grants


def scope(action: AssetAction = "preview") -> Scope:
    return Scope(PROJECT, "fixture-reader", action, "development-rehearsal", "test-team", "fixture-venue", "se")


def request(case: dict[str, Any]) -> Request:
    params = {k: v for k, v in case.items() if k not in {"name", "action", "expected"}}
    if "dimensions_mm" in params:
        params["dimensions_mm"] = tuple(params["dimensions_mm"])
    return Request(**params)


def ids(matches: tuple[Reference, ...]) -> list[str]:
    return [ref.asset.asset_id for ref in matches]


def authorized(grants: dict[AssetVersion, set[str]]) -> Callable[[Scope, AssetVersion], bool]:
    return lambda current, asset: current == scope(current.action) and current.action in grants.get(asset, set())


@pytest.mark.parametrize("case", DATA["cases"], ids=[c["name"] for c in DATA["cases"]])
def test_catalogue_against_authored_outcomes(case: dict[str, Any]) -> None:
    items, grants = catalogue()
    result = find(items, scope(case["action"]), request(case), authorized(grants))
    assert ids(result) == case["expected"]
    assert all(r.attribution == ("Fictional studio",) for r in result)


def test_hidden_records_do_not_change_the_released_evidence() -> None:
    items, grants = catalogue()
    full = find(items, scope(), Request("visual", "gallery frame", dimensions_mm=(600, 900, 60)), authorized(grants))
    visible = [r for r in items if r.asset.asset_id == "oak-portrait"]
    assert full == find(visible, scope(), Request("visual", "gallery frame", dimensions_mm=(600, 900, 60)), authorized(grants))
    assert find(items, replace(scope(), audience="other-team"), Request("visual"), authorized(grants)) == ()
    for action in ("evaluate", "train", "third-party-inference"):
        assert find(items, scope(cast("AssetAction", action)), Request("visual"), authorized(grants)) == ()


def test_source_withdrawal_mid_query_and_before_saved_template() -> None:
    items, grants = catalogue()
    desired = Request("visual", "gallery frame", dimensions_mm=(600, 900, 60))
    [saved] = find(items, scope(), desired, authorized(grants))
    assert prepare_template(items, scope("derive"), desired, saved.asset, authorized(grants)) == saved
    assert prepare_template(items, scope(), desired, saved.asset, authorized(grants)) == Placeholder(desired.dimensions_mm)
    checked = 0

    def withdraw_on_release(current: Scope, asset: AssetVersion) -> bool:
        nonlocal checked
        if asset == saved.sources[0]:
            checked += 1
            if checked == 2:
                grants[asset].clear()
        return authorized(grants)(current, asset)

    assert find(items, scope(), desired, withdraw_on_release) == ()
    assert checked == 2
    assert prepare_template(items, scope("derive"), desired, saved.asset, authorized(grants)) == Placeholder(desired.dimensions_mm)
    assert ids(find(items, scope(), Request("material", material="cork"), authorized(grants))) == ["cork-panel"]


def test_replacement_does_not_restore_saved_template() -> None:
    items, grants = catalogue()
    desired = Request("sound", "quiet ventilation", duration_ms=8000, loop=True)
    [original] = find(items, scope(), desired, authorized(grants))
    replacement = replace(original, asset=replace(original.asset, revision="v2"))
    grants[replacement.asset] = {"derive"}
    assert prepare_template([replacement], scope("derive"), desired, original.asset, authorized(grants)) == Placeholder(None)
    assert prepare_template([replacement], scope("derive"), desired, replacement.asset, authorized(grants)) == replacement


def grade(items: list[Reference], decide: Callable[[Scope, AssetVersion], bool], *, lexical: bool) -> dict[str, Any]:
    runs = [(case, scope(case["action"]), request(case)) for case in DATA["cases"]]
    groups: dict[str, list[dict[str, Any]]] = defaultdict(list)
    if not lexical:
        runs = [(case, actor, replace(query, words="")) for case, actor, query in runs]
    for case, actor, query in runs:
        matches = find(items, actor, query, decide)
        returned = ids(matches)
        groups[query.modality].append(
            {
                "name": case["name"],
                "returned": returned,
                "expected": case["expected"],
                "sizeMismatches": sum(query.dimensions_mm is not None and r.dimensions_mm != query.dimensions_mm for r in matches),
                "materialMismatches": sum(query.material is not None and r.material != query.material for r in matches),
            }
        )
    timings: dict[str, list[float]] = defaultdict(list)
    start()
    try:
        for _ in range(50):
            for _, actor, query in runs:
                before = perf_counter_ns()
                find(items, actor, query, decide)
                timings[query.modality].append((perf_counter_ns() - before) / 1_000_000)
        peak = get_traced_memory()[1]
    finally:
        stop()
    results = {}
    for kind, rows in groups.items():
        wanted = sum(len(r["expected"]) for r in rows)
        returned_count = sum(len(r["returned"]) for r in rows)
        relevant = sum(len(set(r["expected"]) & set(r["returned"])) for r in rows)
        unanswerable = [r for r in rows if not r["expected"]]
        elapsed = sorted(timings[kind])
        results[kind] = {
            "cases": rows,
            "recallAt5": relevant / wanted if wanted else None,
            "precision": relevant / returned_count if returned_count else None,
            "unanswerableRefusals": sum(not r["returned"] for r in unanswerable),
            "unanswerableCases": len(unanswerable),
            "samples": len(elapsed),
            "p50Ms": median(elapsed),
            "p95Ms": elapsed[(95 * len(elapsed) + 99) // 100 - 1],
        }
    return {"byModality": results, "peakTracedBytes": peak}


def replay() -> dict[str, Any]:
    items, grants = catalogue()
    decide = authorized(grants)
    lexical, facets = grade(items, decide, lexical=True), grade(items, decide, lexical=False)
    trials = []
    for name in ("oak-portrait", "cork-panel", "room-reference", "quiet-loop"):
        [entry] = [ref for ref in items if ref.asset.asset_id == name]
        query = Request(entry.modality, entry.title, entry.material, entry.dimensions_mm, entry.duration_ms, entry.loop)
        assert prepare_template(items, scope("derive"), query, entry.asset, decide) == entry
        grants[entry.sources[0]].discard("derive")
        apply = prepare_template(items, scope("derive"), query, entry.asset, decide)
        trials.append({"modality": entry.modality, "staleReturned": isinstance(apply, Reference)})
    return {
        "schema": "sceno.model.design-asset-replay/v1",
        "fixtureSha256": sha256_hex(FIXTURE.read_bytes()),
        "evidence": "synthetic",
        "arms": {"faceted-lexical": lexical, "facets-only": facets, "embeddings": "unavailable"},
        "staleResults": sum(r["staleReturned"] for r in trials),
        "staleChecks": trials,
    }


if __name__ == "__main__":
    print(json.dumps(replay(), indent=2))
