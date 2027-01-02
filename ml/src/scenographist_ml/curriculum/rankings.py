"""Paired and listwise development projections of the frozen domain curriculum."""

import argparse
import re
from collections import Counter
from collections.abc import Collection, Mapping, Sequence
from dataclasses import dataclass
from pathlib import Path
from typing import Any, Literal

from ..canonical import Json, canonical, digest_of, parse_json, sha256_hex
from ..data.schema import Rights, Sample, judge, open_questions, sample_digest
from ..errors import Refusal, need
from .build import collisions, everything, kit, manifest, split
from .twins import GENERATOR, Case, decide, entry

CONTRACTS = Path(__file__).resolve().parents[4] / "contracts/evaluation/domain-curriculum"
SCHEMA = "scenographist-model.curriculum-rankings/v1"
type Pair = tuple[str, str]
type Outcome = Literal["rank", "ask", "reject-all", "gate-mismatch"]


@dataclass(frozen=True, slots=True)
class Ranking:
    sample: Sample
    domain: str
    split: str
    outcome: Outcome
    preferred: tuple[str, ...] = ()
    other_feasible: tuple[str, ...] = ()
    infeasible: tuple[str, ...] = ()
    unresolved: tuple[str, ...] = ()

    @property
    def preference_pairs(self) -> tuple[Pair, ...]:
        """Top formula tier over the other usable candidates. Members of one tier are unordered."""
        return tuple((better, worse) for better in self.preferred for worse in self.other_feasible)

    @property
    def feasibility_pairs(self) -> tuple[Pair, ...]:
        """Independent hard-gate controls, separate from preference supervision."""
        return tuple((valid, bad) for valid in (*self.preferred, *self.other_feasible) for bad in self.infeasible)

    def label(self) -> dict[str, Json]:
        return {
            "sample": self.sample.id,
            "sampleSha256": sample_digest(self.sample),
            "outcome": self.outcome,
            "preferenceBasis": "synthetic-formula/1",
            "preferred": list(self.preferred),
            "otherFeasible": list(self.other_feasible),
            "infeasible": list(self.infeasible),
            "unresolved": list(self.unresolved),
            "preferencePairs": [list(pair) for pair in self.preference_pairs],
            "feasibilityPairs": [list(pair) for pair in self.feasibility_pairs],
        }


def rank_case(case: Case) -> Ranking:
    part, sample = split(case.domain, case.world), case.sample
    need(part != "test", "PURPOSE_REFUSED", "public holdout stays outside the development projection")
    need(sample.source == GENERATOR and sample.rights == Rights(), "PURPOSE_REFUSED", "only authored curriculum material belongs here")
    task = sample.task
    verdicts = {candidate.id: judge(task, candidate).feasible for candidate in task.candidates}
    need(len(verdicts) == len(task.candidates), "LABELS_STALE", "candidate IDs must be unique")
    infeasible = tuple(sorted(i for i, feasible in verdicts.items() if not feasible))
    unresolved = tuple(sorted(c.id for c in task.candidates if verdicts[c.id] and open_questions(task, c)))
    allowed = tuple(sorted(set(verdicts) - set(infeasible) - set(unresolved)))
    current = decide(task)
    need(allowed == case.by_rules and current == case.decision, "LABELS_STALE", "the recorded decision disagrees with the scene witnesses")
    if allowed != current.allowed:
        return Ranking(sample, case.domain, part, "gate-mismatch")
    if not allowed:
        return Ranking(sample, case.domain, part, "ask" if unresolved else "reject-all", infeasible=infeasible, unresolved=unresolved)
    others = tuple(i for i in allowed if i not in current.best)
    return Ranking(sample, case.domain, part, "rank", current.best, others, infeasible, unresolved)


def _asset_origins(case: Case) -> set[str]:
    return {obj.asset.split("/", 1)[0] for obj in case.sample.task.scene.objects if obj.asset}


def project(found: Sequence[Case], frozen: Mapping[str, Any], sealed: Collection[str] = ()) -> tuple[Ranking, ...]:
    """Bind the projection to the frozen generator and verify lineage before emitting any development examples."""
    need(all(c.sample.source == GENERATOR and c.sample.rights == Rights() for c in found), "PURPOSE_REFUSED", "unexpected curriculum source")
    rebuilt = manifest(found)
    need(rebuilt == frozen, "CURRICULUM_CHANGED", "the cases do not reproduce the frozen manifest")
    entries = [entry(c, split(c.domain, c.world), kit(c.domain, c.world)) for c in found]
    assets: dict[str, str] = {}
    sealed = frozenset(sealed)
    need(all(isinstance(d, str) and re.fullmatch(r"[a-f0-9]{64}", d) for d in sealed), "HOLDOUT_REFUSED", "provide only sealed digests")
    need(not collisions(entries, sealed), "SPLIT_LEAK", "scene or lineage collides with sealed evaluation")
    for case in found:
        part = split(case.domain, case.world)
        for origin in _asset_origins(case):
            need(assets.setdefault(origin, part) == part, "SPLIT_LEAK", "an asset origin crosses splits")
            need(sha256_hex(origin) not in sealed, "SPLIT_LEAK", "an asset origin collides with sealed evaluation")
    return tuple(rank_case(c) for c in sorted(found, key=lambda c: c.sample.id) if split(c.domain, c.world) != "test")


def summary(rows: Sequence[Ranking], frozen: Mapping[str, Any]) -> dict[str, Json]:
    splits: dict[str, Json] = {}
    for part in ("train", "validation"):
        selected = [row for row in rows if row.split == part]
        splits[part] = {
            "outcomes": dict(Counter(row.outcome for row in selected)),
            "domains": dict(Counter(row.domain for row in selected)),
            "preferencePairs": sum(len(row.preference_pairs) for row in selected),
            "feasibilityPairs": sum(len(row.feasibility_pairs) for row in selected),
            "tiedTopTiers": sum(len(row.preferred) > 1 for row in selected),
            "labelsSha256": digest_of([row.label() for row in selected]),
        }
    body: dict[str, Json] = {
        "schema": SCHEMA,
        "curriculumSha256": frozen["sha256"],
        "rights": Rights().to_json(),
        "publicHoldoutWithheld": frozen["counts"]["splits"]["test"],
        "sealedHoldout": "external",
        "splits": splits,
    }
    return {**body, "sha256": digest_of(body)}


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    mode = parser.add_mutually_exclusive_group()
    mode.add_argument("--check", action="store_true", help="compare counts and digests against the committed receipt")
    mode.add_argument("--emit", choices=("train", "validation"), help="emit inputs and labels separately for offline development")
    parser.add_argument("--sealed-digests", type=Path, help="optional custody-provided list of digests")
    args = parser.parse_args()
    sealed: list[str] = []
    if args.sealed_digests:
        data = parse_json(args.sealed_digests.read_bytes(), 8 * 1024 * 1024)
        if not isinstance(data, list) or not all(isinstance(d, str) for d in data):
            raise Refusal("HOLDOUT_REFUSED", "provide only a list of sealed digests")
        sealed = data
    frozen: dict[str, Any] = parse_json((CONTRACTS / "manifest.v1.json").read_bytes())
    rows = project(everything(), frozen, sealed)
    if args.emit:
        selected = [row for row in rows if row.split == args.emit]
        print(canonical({
            "schema": SCHEMA, "split": args.emit, "rights": Rights().to_json(),
            "inputs": [row.sample.to_json() for row in selected], "labels": [row.label() for row in selected],
        }))  # fmt: skip
        return
    receipt = summary(rows, frozen)
    if args.check:
        need(receipt == parse_json((CONTRACTS / "rankings.v1.json").read_bytes()), "FIXTURE_STALE", "the ranking receipt changed")
    print(canonical(receipt))


if __name__ == "__main__":
    main()
