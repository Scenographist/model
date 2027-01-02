"""Original network counterfactuals and independently tabulated synthetic cohort labels."""

import json
from pathlib import Path
from typing import Any

import numpy as np

from scenographist_ml.affect.predictor.adapters import reachable_fraction
from scenographist_ml.affect.predictor.contract import FEATURES, PACKET, QUERY
from scenographist_ml.canonical import canonical, digest_of

ROOT = Path(__file__).resolve().parents[4] / "contracts/experience/affect"
CONFIG_PATH = ROOT / "predictor" / "synthetic.v1.json"
CONFIG: dict[str, Any] = json.loads(CONFIG_PATH.read_text())
EXPOSURE = json.loads((ROOT / "schema" / "cases.v1.json").read_text())[0]["record"]["exposure"]


def synthetic(kind: str = "signal") -> tuple[dict[str, Any], ...]:
    plan = dict(CONFIG["preregistration"])
    report: list[dict[str, Any]] = []
    for split, size in CONFIG["partitions"].items():
        cases = []
        for i in range(size):
            base = f"authored:{split}:{i}"
            reach = (i // 4) % 2
            # The compact attributes and edge count are identical in opposite configurations.
            edges = [("entry", "junction"), ("junction", "focus" if reach else "side")]
            network = reachable_fraction(("entry", "junction", "side", "focus"), edges, "entry", ("focus",))
            # The reference labels are fixed by the independent counterfactual schedule, not the traversal result.
            counts = list(CONFIG["outcomes"][2 if kind == "null" else reach])
            profile = (i % 4) / 3
            exposure = {
                **EXPOSURE,
                "sceneId": base,
                "takeId": base,
                "takeSha256": digest_of([base, "take"]),
                "graphSha256": digest_of([base, "graph"]),
                "projectId": plan["project"],
                "modality": "render",
                "profiles": {"render": digest_of("fixture-render"), "device": None, "audio": digest_of("fixture-audio")},
                "scenario": {"id": "standard", "variantId": "presentation", "value": "standard", "unit": None},
            }
            features = dict(zip(FEATURES, [100 + 5 * profile, 20 + 10 * profile, 35 + profile, 2.0, network, None], strict=True))
            condition = {
                "schema": QUERY,
                "exposure": exposure,
                "locale": "en",
                "population": "synthetic-cohort",
                "context": "authored-study",
                "features": features,
                "featureSha256": digest_of(features),
                "featureProtocolSha256": digest_of("fixture-physical-protocol"),
                "relationSha256": digest_of(edges),
            }
            row = {
                "condition": condition,
                "family": digest_of([base, "family"]),
                "component": digest_of([base, "connectivity"]),
                "lineage": [digest_of([base, "source"])],
                "participants": [digest_of([base, j]) for j in range(sum(counts))],
                "counts": counts,
                "ratingSha256": digest_of([base, counts, "synthetic-aggregate"]),
            }
            cases.append(row)
        if kind == "shuffle":
            rng = np.random.default_rng(CONFIG["shuffleSeed"] + len(report))
            original = [row["counts"] for row in cases]
            for i, j in enumerate(rng.permutation(len(cases))):
                cases[i]["counts"] = original[j]
                cases[i]["ratingSha256"] = digest_of([split, i, original[j], "shuffled-synthetic-aggregate"])
        report.append(
            {
                "schema": PACKET,
                "project": plan["project"],
                "split": split,
                "planSha256": digest_of(plan),
                "manifestSha256": digest_of(CONFIG),
                "custodySha256": digest_of([kind, split]),
                "synthetic": True,
                "cohorts": cases,
            }
        )
    return plan, *report


def fixture_authority(*raw: dict[str, Any]) -> Any:
    plan, train, calibration, held = raw
    permissions = {
        ("preregister", digest_of(plan)),
        ("synthetic-fit", digest_of(train)),
        ("calibrate", digest_of(calibration)),
        ("held-out", digest_of(held)),
        ("independent-custody", digest_of([digest_of(x) for x in raw] + [held["custodySha256"]])),
        *(("features", digest_of(row["condition"])) for packet in raw[1:] for row in packet["cohorts"]),
        *(("rating-provenance", row["ratingSha256"]) for packet in raw[1:] for row in packet["cohorts"]),
    }
    return lambda action, project, value: project == plan["project"] and (action, value) in permissions


def encoded(values: tuple[dict[str, Any], ...]) -> tuple[str, str, str, str]:
    return canonical(values[0]), canonical(values[1]), canonical(values[2]), canonical(values[3])
