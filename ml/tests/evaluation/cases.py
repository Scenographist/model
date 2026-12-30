"""Cases for the release rule. The limits here are invented, not the product's: the product's are read from its own file."""

from typing import Any

from scenographist_ml.evaluation.product_report import compare, gate

LIMITS: dict[str, Any] = {
    "version": "test",
    "mustBeat": {"coverageGain": 0.05, "editSurvival": 0.9, "meanCueResidualSecondsMax": 0.2},
    "hardFailuresMax": 1,
    "costUsdPerBriefMax": 0.004,
    "blindReview": {"minReviews": 5, "minAcceptRate": 0.6},
}


def summary(**changes: Any) -> dict[str, Any]:
    base = {
        "runner": "r", "evidence": ["model-recording"], "briefs": 4, "scored": 4, "missing": 0, "coverage": 0.9, "hardFailures": {},
        "editSurvival": 1, "meanCueResidualSeconds": 0, "costUsd": 0.004, "latencyMs": 1, "byDomain": {},
    }  # fmt: skip
    return {**base, **changes}


def judged(accept: int, other: int = 0, invented: int = 0) -> list[dict[str, Any]]:
    real = [{"synthetic": False, "judgment": "accept"}] * accept + [{"synthetic": False, "judgment": "revise"}] * other
    return real + [{"synthetic": True, "judgment": "accept"}] * invented


def cases(t: dict[str, Any]) -> list[dict[str, Any]]:
    """At each limit, just under and just over it."""
    must, blind = t["mustBeat"], t["blindReview"]
    base, step = summary(coverage=0.5, editSurvival=0.5), 1e-9
    n, rate = blind["minReviews"], blind["minAcceptRate"]
    enough = next(k for k in range(n + 1) if k / n >= rate)
    given: dict[str, tuple[dict[str, Any], dict[str, Any], dict[str, Any], list[dict[str, Any]]]] = {}

    def add(name: str, mine: dict[str, Any], *, rules: dict[str, Any] = base, second: dict[str, Any] = base, reviews: Any = None) -> None:
        given[name] = (mine, rules, second, judged(n) if reviews is None else reviews)

    for name, by in (("under", -step), ("at", 0.0), ("over", step)):
        # From 0, so that the sum is exact.
        add(f"coverage {name}", summary(coverage=must["coverageGain"] + by), rules=summary(coverage=0), second=summary(coverage=0))
        add(f"survival {name}", summary(editSurvival=must["editSurvival"] + by))
        add(f"cue {name}", summary(meanCueResidualSeconds=must["meanCueResidualSecondsMax"] + by))
        add(f"cost {name}", summary(costUsd=4 * (t["costUsdPerBriefMax"] + by)))
        add(f"survival of a baseline {name}", summary(editSurvival=0.97 + by), second=summary(coverage=0.5, editSurvival=0.97))
    # 0.55 - 0.5 is a little more than 0.05 in floating point, and 0.85 - 0.8 a little less.
    add("coverage 0.55 against 0.5", summary(coverage=0.55))
    add("coverage 0.85 against 0.8", summary(coverage=0.85), rules=summary(coverage=0.8), second=summary(coverage=0.8))
    # A ranker can order the first three far better than the rules and still begin with the same edit.
    add("better order, same first edit", summary(coverage=0.5))
    for k in (0, 1):
        add(f"hard failures {k} over", summary(hardFailures={"overlap": t["hardFailuresMax"] + k} if t["hardFailuresMax"] + k else {}))
    add("beats the rules only", summary(), second=summary(coverage=0.88))
    add("cost unknown", summary(costUsd="unknown"))
    add("cost unknown of a baseline", summary(), second={**base, "costUsd": "unknown"})
    add("invented evidence among real", summary(evidence=["model-recording", "synthetic"]))
    add("invented evidence of a baseline", summary(), rules={**base, "evidence": ["synthetic"]})
    add("one brief missing", summary(scored=3, missing=1))
    nothing = {"evidence": [], "scored": 0, "missing": 4, "coverage": None, "editSurvival": None, "costUsd": "unknown"}
    add("second baseline missing", summary(), second=summary(**nothing))
    add("nothing measured", summary(coverage=None, editSurvival=None, meanCueResidualSeconds=None))
    add("no cue measured", summary(meanCueResidualSeconds=None))
    add("no reviews", summary(), reviews=[])
    add("one review too few", summary(), reviews=judged(n - 1))
    add("invented reviews do not fill up", summary(), reviews=judged(n - 1, invented=50))
    add("just enough accept", summary(), reviews=judged(enough, n - enough))
    add("one accept too few", summary(), reviews=judged(enough - 1, n - enough + 1))
    out = []
    for name, (mine, rules, second, found) in given.items():
        verdict = compare(mine, rules, second, t)
        row = {"name": name, "candidate": mine, "rules": rules, "second": second, "reviews": found}
        out.append({**row, "comparison": verdict, "release": gate(found, verdict, t), "withoutComparison": gate(found, None, t)})
    return out
