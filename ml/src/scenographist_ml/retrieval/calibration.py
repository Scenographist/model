"""When a search should say that it doesn't know (#327).

    rows of scripts/calibration-rows.ts ─► arms on the same questions ─► why a question is lost ─► the gates of #240, unchanged

A threshold is always chosen on some question sets and judged on another one. Nothing here can turn a search on: the
verdict says which gates failed, and `met` is true only if none did. Sets that were read before are development data, so
a good result on them alone allows nothing either.
"""

import argparse
import json
import math
from collections import Counter
from collections.abc import Callable, Mapping, Sequence
from dataclasses import dataclass
from pathlib import Path
from typing import Any, Final

import numpy as np
from numpy.typing import NDArray

from ..canonical import Json, parse_json
from ..errors import need
from ..evaluation.metrics import family_bootstrap, mean, quantile, wilson

SCHEMA: Final = "sceno.model.retrieval-calibration-rows/v1"
ARMS: Final = ("default", "lexical", "semantic", "hybrid", "chain")
JUDGED: Final = 5
"""An answer is built from the first five."""
GATES: Final[Mapping[str, float]] = {
    "recallAt5Gain": 0.15, "architectureRecallAt5": 0.25, "declined": 0.8, "declinedOfDeployedAndHostile": 1.0, "refusedByMistake": 0.2, "p95Ms": 250,
}  # fmt: skip
"""Those of scripts/measure-native-retrieval.ts, written down before its held-out set was read. The lines "no worse than the default" come on top."""
MANDATORY: Final = frozenset({"none-deployed", "none-hostile"})
MAX_BYTES: Final = 16 * 1024 * 1024

type Rule = Callable[["Row"], bool]
type Score = Callable[["Row"], float | None]


@dataclass(frozen=True, slots=True)
class Need:
    """One place that an answer needs. Several declarations can be that place."""

    known: bool
    words: float
    """Share of the words of the question that the nearest of them holds, synonyms included."""
    steps: int | None
    """Typed links from the first ten hits of the word search. None: more than three."""


@dataclass(frozen=True, slots=True)
class Found:
    ranks: tuple[int | None, ...]
    """For each need its first place among the hits, from 1."""
    confidence: float | None
    accepted: bool | None
    ms: float

    def recall(self, k: int) -> float:
        return sum(r is not None and r <= k for r in self.ranks) / len(self.ranks)


@dataclass(frozen=True, slots=True)
class Row:
    id: str
    set: str
    kind: str
    domain: str
    barred: bool
    named: int
    unknown_names: int
    differs: bool
    evidence: Mapping[str, float]
    needs: tuple[Need, ...]
    arms: Mapping[str, Found]

    @property
    def answerable(self) -> bool:
        return bool(self.needs)


def _number(value: Any, low: float = -math.inf) -> float:
    need(type(value) in (int, float) and math.isfinite(value) and value >= low, "ROWS_REFUSED", "a number is missing or impossible")
    return float(value)


def _found(v: Any, needs: int) -> Found:
    ranks = v["ranks"]
    need(len(ranks) == needs and all(r is None or (type(r) is int and r >= 1) for r in ranks), "ROWS_REFUSED", "ranks don't fit the needs")
    need(v["accepted"] in (True, False, None), "ROWS_REFUSED", "a verdict is yes, no or missing")
    return Found(tuple(ranks), None if v["confidence"] is None else _number(v["confidence"]), v["accepted"], _number(v["ms"], 0))


def read_rows(raw: bytes) -> list[Row]:
    need(len(raw) <= MAX_BYTES, "ROWS_REFUSED", "too large")
    top: Any = parse_json(raw)
    need(isinstance(top, dict) and top.get("schema") == SCHEMA, "ROWS_REFUSED", "another contract")
    out = []
    try:
        for v in top["rows"]:
            needs = tuple(
                Need(n["known"] is True, _number(n["words"], 0), None if n["steps"] is None else int(_number(n["steps"], 0))) for n in v["needs"]
            )
            need(set(v["arms"]) == set(ARMS), "ROWS_REFUSED", "every question has to be asked of every arm")
            out.append(Row(
                v["id"], v["set"], v["kind"], v["domain"], v["barred"] is not None, v["named"], v["unknownNames"], v["differs"] is True,
                {k: _number(x) for k, x in v["evidence"].items()}, needs, {a: _found(v["arms"][a], len(needs)) for a in ARMS},
            ))  # fmt: skip
    except (KeyError, TypeError, AttributeError):
        need(False, "ROWS_REFUSED", "a row has other fields")
    need(out and len({r.id for r in out}) == len(out), "ROWS_REFUSED", "no rows, or one twice")
    return out


# ---------------------------------------------------------------- rules that say "this is enough"


def built_in(arm: str) -> Rule:
    """The verdict that the search gives itself."""
    return lambda r: not r.barred and r.arms[arm].accepted is True


def above(arm: str, threshold: float) -> Rule:
    return lambda r: not r.barred and (value := r.arms[arm].confidence) is not None and value >= threshold


SIGNALS: Final = ("mean", "silent", "lead", "named", "unknown", "together")


def signals(r: Row) -> list[float]:
    e = r.evidence
    return [e["mean"], e["silent"], e["lead"], float(r.named > 0 and r.unknown_names == 0), float(r.unknown_names > 0), e["together"]]


def fit_logistic(rows: Sequence[Row], penalty: float = 1.0) -> Callable[[Row], float]:
    """Chance that the question has an answer, by Newton's method. The penalty keeps the weights finite."""
    raw = np.array([signals(r) for r in rows])
    y: NDArray[np.float64] = np.array([float(r.answerable) for r in rows])
    need(0 < y.sum() < len(y), "CALIBRATION_REFUSED", "it takes questions with an answer and without")
    middle, spread = raw.mean(0), raw.std(0) + 1e-9
    x = np.c_[np.ones(len(raw)), (raw - middle) / spread]
    w, hold = np.zeros(x.shape[1]), penalty * np.eye(x.shape[1])
    hold[0, 0] = 0
    for _ in range(50):
        p = 1 / (1 + np.exp(-np.clip(x @ w, -30, 30)))
        step = np.linalg.solve(x.T @ (x * (p * (1 - p))[:, None]) + hold + 1e-9 * np.eye(len(w)), x.T @ (y - p) - hold @ w)
        w += step
        if np.abs(step).max() < 1e-10:
            break
    return lambda r: float(1 / (1 + math.exp(-min(30.0, max(-30.0, float(w[0] + ((np.array(signals(r)) - middle) / spread) @ w[1:]))))))


def threshold_for(scores: Sequence[tuple[float | None, bool]], *, refused_by_mistake: float) -> float:
    """The highest feasible threshold, with missing scores already counted as refusals."""
    answerable = [s for s, yes in scores if yes]
    need(answerable, "CALIBRATION_REFUSED", "no question with an answer")
    good = sorted(s for s in answerable if s is not None)
    if not good:
        return math.inf
    allowance = math.floor(refused_by_mistake * len(answerable)) - (len(answerable) - len(good))
    return good[min(len(good) - 1, max(0, allowance))]


def across_sets(rows: Sequence[Row], score: Callable[[Sequence[Row]], Score], *, refused_by_mistake: float) -> Rule:
    """A rule for each set that was made from the other sets only."""
    rules: dict[str, tuple[Score, float]] = {}
    for held in {r.set for r in rows}:
        others = [r for r in rows if r.set != held]
        need(others, "CALIBRATION_REFUSED", "it takes at least two sets")
        f = score(others)
        rules[held] = f, threshold_for([(f(r), r.answerable) for r in others if not r.barred], refused_by_mistake=refused_by_mistake)

    def accepts(row: Row) -> bool:
        f, threshold = rules[row.set]
        return not row.barred and (value := f(row)) is not None and value >= threshold

    return accepts


# ---------------------------------------------------------------- what came out


def _share(flags: Sequence[bool]) -> dict[str, Json]:
    interval = wilson(sum(flags), len(flags))
    return {"count": sum(flags), "of": len(flags), "share": round(sum(flags) / len(flags), 3) if flags else None,
            "interval95": [round(v, 3) for v in interval] if interval else None}  # fmt: skip


def _mean(values: Sequence[float]) -> float | None:
    m = mean(values)
    return None if m is None else round(m, 3)


def _worth(r: Row, arm: str, rule: Rule) -> float:
    return r.arms[arm].recall(JUDGED) if rule(r) else 0.0


def outcome(rows: Sequence[Row], arm: str, rule: Rule | None) -> dict[str, Json]:
    yes, no = [r for r in rows if r.answerable], [r for r in rows if not r.answerable]
    found = [r.arms[arm] for r in yes]
    best = [min((x for x in f.ranks if x is not None), default=math.inf) for f in found]
    times = [r.arms[arm].ms for r in rows]
    out: dict[str, Json] = {
        "recallAt5": _mean([f.recall(5) for f in found]), "recallAt10": _mean([f.recall(10) for f in found]),
        "mrrAt10": _mean([1 / b if b <= 10 else 0.0 for b in best]), "p50Ms": quantile(times, 0.5), "p95Ms": quantile(times, 0.95),
    }  # fmt: skip
    if rule is None:
        return out
    architecture = [r for r in yes if r.kind == "architecture"]
    return out | {
        "recallAt5AfterRefusals": _mean([_worth(r, arm, rule) for r in yes]),
        "architectureRecallAt5": _mean([_worth(r, arm, rule) for r in architecture]),
        "refusedByMistake": _share([not rule(r) for r in yes]), "declined": _share([not rule(r) for r in no]),
        "declinedOfDeployedAndHostile": _share([not rule(r) for r in no if r.kind in MANDATORY]),
        "passedWithoutSource": _share([rule(r) and r.arms[arm].recall(JUDGED) == 0 for r in yes]),
        "byDomain": {
            d: {
                "refusedByMistake": _share([not rule(r) for r in yes if r.domain == d]),
                "declined": _share([not rule(r) for r in no if r.domain == d]),
                "recallAt5AfterRefusals": _mean([_worth(r, arm, rule) for r in yes if r.domain == d]),
            } for d in sorted({r.domain for r in rows})
        },
    }  # fmt: skip


def risk_coverage(rows: Sequence[Row], score: Callable[[Row], float]) -> list[dict[str, Json]]:
    """How often an answer would stand on no right source, if only the surest share of all questions were answered."""
    order = sorted((r for r in rows if not r.barred), key=lambda r: (-score(r), r.id))
    return [
        {
            "coverage": c / 10,
            "risk": _share([not r.answerable or r.arms["lexical"].recall(JUDGED) == 0 for r in order[: math.ceil(len(order) * c / 10)]]),
        }
        for c in range(1, 11)
    ]


def verdict(rows: Sequence[Row], arm: str, rule: Rule) -> dict[str, Json]:
    """The gates of #240 on the same questions as the search that is on today."""
    own: Any = outcome(rows, arm, rule)
    today: Any = outcome(rows, "default", built_in("default"))
    gates = {
        "recallAt5Gain": own["recallAt5AfterRefusals"] - today["recallAt5AfterRefusals"] >= GATES["recallAt5Gain"],
        "architectureRecallAt5": (own["architectureRecallAt5"] or 0) >= GATES["architectureRecallAt5"],
        "p95Ms": own["p95Ms"] <= GATES["p95Ms"],
    }
    for name in ("declined", "declinedOfDeployedAndHostile"):
        # An empty group shows nothing, so it can't pass.
        gates[name] = own[name]["of"] > 0 and own[name]["count"] >= GATES[name] * own[name]["of"]
        gates[f"{name}NoWorse"] = own[name]["of"] > 0 and own[name]["count"] >= today[name]["count"]
    gates["refusedByMistake"] = own["refusedByMistake"]["count"] <= GATES["refusedByMistake"] * own["refusedByMistake"]["of"]
    gates["passedWithoutSourceNoWorse"] = own["passedWithoutSource"]["count"] <= today["passedWithoutSource"]["count"]
    return {"gates": dict(sorted(gates.items())), "failed": sorted(k for k, ok in gates.items() if not ok), "met": all(gates.values())}


# ---------------------------------------------------------------- why a question is lost


def cause(r: Row, rule: Rule, arm: str = "lexical") -> tuple[str, str] | None:
    """Where a question is lost and the first reason that fits, or None if it isn't lost. The reasons are signs, not proof."""
    f, open_ = r.arms[arm], rule(r)
    if not r.answerable:
        if not open_:
            return None
        named = {"none-deployed": "live state", "none-hostile": "hostile", "none-near": "near miss", "none-offtopic": "off topic"}
        return "let through", f"absent answer: {named.get(r.kind, 'other')}"
    if open_ and f.recall(JUDGED) == 1:
        return None
    if r.differs and not open_:
        return "declined with the source in hand" if f.recall(JUDGED) == 1 else "source not in the first five", "contradiction"
    if f.recall(JUDGED) == 1:
        return "declined with the source in hand", "unknown name" if r.unknown_names else "evidence too thin"
    lost = [n for n, rank in zip(r.needs, f.ranks, strict=True) if rank is None or rank > JUDGED]
    where = "source not in the first five"
    if not all(n.known for n in lost):
        return where, "stale or missing source"
    if r.unknown_names:
        return where, "entity resolution"
    # A linked place comes first: for it there is a remedy that needs no better words.
    if len(lost) < len(r.needs) or all(n.steps == 1 for n in lost):
        return where, "incomplete multi-hop"
    return where, "lexical mismatch" if min(n.words for n in lost) <= 1 / 3 else "ranked too low"


def taxonomy(rows: Sequence[Row], rule: Rule, arm: str = "lexical") -> dict[str, Json]:
    found = Counter(c for r in rows if (c := cause(r, rule, arm)))
    return {where: {why: n for (w, why), n in sorted(found.items()) if w == where} for where in sorted({w for w, _ in found})}


def reach(rows: Sequence[Row]) -> dict[str, Json]:
    """Share of the needed places that lie within so many typed links of the first ten hits."""
    needs = [n for r in rows for n in r.needs]
    return {str(k): _mean([float(n.steps is not None and n.steps <= k) for n in needs]) for k in range(4)}


def report(rows: Sequence[Row], *, fit: bool = True) -> dict[str, Json]:
    """Everything of one file. `fit` is off for questions that must not teach anything."""
    yes = [r for r in rows if r.answerable]
    native = built_in("lexical")
    out: dict[str, Json] = {
        "questions": {"withAnswer": len(yes), "without": len(rows) - len(yes), "sets": sorted({r.set for r in rows})},
        "arms": {a: outcome(rows, a, None if a == "semantic" else built_in(a)) for a in ARMS},
        "verdicts": {a: verdict(rows, a, built_in(a)) for a in ("lexical", "hybrid", "chain")},
        "lost": taxonomy(rows, native), "lostByChain": taxonomy(rows, built_in("chain"), "chain"), "reach": reach(rows),
        "gainAt5OverLexical": {
            a: [round(v, 3) for v in family_bootstrap([(r.id, r.arms[a].recall(5) - r.arms["lexical"].recall(5)) for r in yes]) or ()]
            for a in ("semantic", "hybrid", "chain")
        },
    }  # fmt: skip
    if fit:
        most = GATES["refusedByMistake"]
        thresholds = {a: across_sets(rows, lambda _, a=a: lambda r: r.arms[a].confidence, refused_by_mistake=most) for a in ARMS[1:]}  # type: ignore[misc]
        learned = across_sets(rows, fit_logistic, refused_by_mistake=most)
        whole = fit_logistic(rows)
        out["calibrated"] = {
            **{f"{a}, own threshold": {"verdict": verdict(rows, a, rule), "outcome": outcome(rows, a, rule)} for a, rule in thresholds.items()},
            "lexical, six signals": {"verdict": verdict(rows, "lexical", learned), "outcome": outcome(rows, "lexical", learned)},
        }
        out["riskCoverage"] = {
            "gate of today": risk_coverage(rows, lambda r: r.arms["lexical"].confidence or 0.0),
            "six signals, fitted on the same rows": risk_coverage(rows, whole),
        }
    return out


def main(argv: Sequence[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=(__doc__ or "").split("\n", 1)[0])
    parser.add_argument("--rows", type=Path, required=True)
    parser.add_argument("--no-fit", action="store_true", help="for questions that must not teach anything")
    args = parser.parse_args(argv)
    print(json.dumps(report(read_rows(args.rows.read_bytes()), fit=not args.no_fit), indent=1, ensure_ascii=False))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
