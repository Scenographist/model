"""From single observations to the numbers that the product's release rule reads, and to its verdict.

The rule is the product's: `compareToBaselines` and `releaseGate` in `shared/ranker/spec.ts`. It is written here a second
time so that the two can be compared, case by case (`tests/ml/product-report.test.ts`). Where they differ, the product is
right. Its thresholds are read from its own file on every run and never copied: a plan holds their digest.
"""

import functools
import operator
from collections import Counter
from collections.abc import Collection, Mapping, Sequence
from dataclasses import dataclass, replace
from pathlib import Path
from typing import Any, Literal

from ..canonical import Json, canonical, digest_of, parse_json, sha256_hex
from ..data import challenge
from ..data.candidates import Candidate
from ..data.features import wish_misses
from ..data.scene import Op, Scene, apply_ops, constraint_failures, cue_rule_failures, read_scene, unknown_constraints
from ..data.schema import Labels, Sample, Task, closed, judge, sample_digest
from ..errors import Refusal, need
from .metrics import family_bootstrap
from .preferences import Reviewed

PLAN, REPORT = "scenographist-model.comparison-plan/v1", "scenographist-model.product-report/v1"
THRESHOLDS, RECIPE, SPECIFICATION = "evals/ranker/thresholds.v1.json", "evals/ranker/recipe.v1.json", "shared/ranker/spec.ts"
#: A wish counts as met this close to it: metres, metres, seconds.
MET = {"distance": 0.1, "height": 0.1, "cue": 0.1}
type Evidence = Literal["authored-rules", "model-recording", "synthetic"]


def total(values: Sequence[float]) -> float:
    """From left to right in plain steps, as JavaScript adds. Python's own `sum` rounds better and so differs."""
    return functools.reduce(operator.add, values, 0)


def _mean(values: Sequence[float]) -> float | None:
    return total(values) / len(values) if values else None


@dataclass(frozen=True, slots=True)
class Observation:
    """One runner on one brief, with the fields of the product's `BriefScore`."""

    runner: str
    brief: str
    family: str
    domain: str
    status: Literal["scored", "missing", "invalid"]
    evidence: Evidence | None = None
    requested: int = 0
    covered: int = 0
    hard_failures: Mapping[str, int] | None = None
    survived: bool | None = None
    cue_residuals: tuple[float | None, ...] = ()
    #: None when nobody measured it. Never 0 instead.
    cost_usd: float | None = None
    latency_ms: float | None = None
    #: What was offered, so that two runners are only compared on the same choice.
    candidates_sha256: str = ""


def _offered(task: Task) -> str:
    return digest_of([c.to_json() for c in task.candidates])


def observe(sample: Sample, runner: str, pick: Candidate | None, evidence: Evidence, *, cost_usd: float | None = None,
            latency_ms: float | None = None) -> Observation:  # fmt: skip
    """Scores the room after an edit. The wishes and rules of a brief are its requested features."""
    task = sample.task
    base = Observation(runner, sample.id, sample.family, task.scene.discipline, "missing", candidates_sha256=_offered(task))
    if pick is None:
        return base
    need(not (pick.ops or pick.cues) or any(c.id == pick.id for c in task.candidates), "FOREIGN_CANDIDATE", "an edit that was not offered")
    verdict = judge(task, pick)
    codes = Counter(str(w["code"]) for w in verdict.witnesses)
    if verdict.after is None:
        return replace(base, status="invalid", evidence=evidence)
    misses = wish_misses(task, pick)
    met = sum(m <= MET[o.kind] for m, o in zip(misses, task.objectives, strict=True))
    after = verdict.after
    kept = sum(not (unknown_constraints([c]) or constraint_failures(after, [c]) or cue_rule_failures(verdict.cues, [c])) for c in task.constraints)
    return replace(
        base, status="scored", evidence=evidence, requested=len(task.objectives) + len(task.constraints), covered=met + kept,
        hard_failures=dict(codes), survived=_survives(verdict.after, pick),
        cue_residuals=tuple(m for m, o in zip(misses, task.objectives, strict=True) if o.kind == "cue"), cost_usd=cost_usd, latency_ms=latency_ms,
    )  # fmt: skip


def _survives(scene: Scene, pick: Candidate) -> bool | None:
    """The product's test: a designer moves the object once more, the scene is saved, and everything is still there."""
    target = next((o.target for o in pick.ops if o.type == "move"), None)
    if target is None:
        return None
    x, y, z = scene.by_id()[target].position
    edited = apply_ops(scene, [Op("move", target, (x + 0.25, y, z))])
    return read_scene(parse_json(canonical(edited.to_json()))).digest() == edited.digest()


def summarize(rows: Sequence[Observation]) -> dict[str, Json]:
    """The product's `RunnerSummary` of one runner."""
    runners = {r.runner for r in rows}
    need(len(runners) == 1 and len({r.brief for r in rows}) == len(rows), "OBSERVATIONS_REFUSED", "one runner, and each brief once")
    scored = [r for r in rows if r.status == "scored"]
    need(all(r.requested > 0 for r in scored), "NO_DENOMINATOR", "a brief that asks for nothing can't be covered")
    failures: Counter[str] = Counter()
    for r in scored:
        failures.update(r.hard_failures or {})
    edits = [r.survived for r in scored if r.survived is not None]

    def known(values: Sequence[float | None]) -> Json:
        return total([v for v in values if v is not None]) if values and None not in values else "unknown"

    domains = dict.fromkeys(r.domain for r in rows)
    return {
        "runner": rows[0].runner, "evidence": sorted({str(r.evidence) for r in scored}), "briefs": len(rows), "scored": len(scored),
        "missing": len(rows) - len(scored), "coverage": _mean([r.covered / r.requested for r in scored]), "hardFailures": dict(failures),
        "editSurvival": sum(edits) / len(edits) if edits else None,
        "meanCueResidualSeconds": _mean([v for r in scored for v in r.cue_residuals if v is not None]),
        "costUsd": known([r.cost_usd for r in scored]), "latencyMs": known([r.latency_ms for r in scored]),
        "byDomain": {d: {"scored": sum(r.domain == d for r in scored), "coverage": _mean([r.covered / r.requested for r in scored if r.domain == d])}
                     for d in domains},
    }  # fmt: skip


def compare(candidate: Mapping[str, Any], rules: Mapping[str, Any], second: Mapping[str, Any], t: Mapping[str, Any]) -> dict[str, Json]:
    """The product's `compareToBaselines`, with its words. `second` has the name that the product gives it."""
    blocked = []
    for name, s in (("candidate", candidate), ("rules baseline", rules), ("Workers AI baseline", second)):
        if not s["scored"] or s["missing"]:
            blocked.append(f"{name}: {s['missing']} of {s['briefs']} briefs not scored")
        if "synthetic" in s["evidence"]:
            blocked.append(f"{name}: synthetic evidence")
    if candidate["costUsd"] == "unknown":
        blocked.append("candidate: cost not measured")
    if blocked:
        return {"verdict": "blocked", "reasons": list(blocked)}
    must, reasons = t["mustBeat"], []
    hard = sum(candidate["hardFailures"].values())
    if hard > t["hardFailuresMax"]:
        reasons.append(f"{hard} hard failures")
    for name, base in (("rules", rules), ("Workers AI", second)):
        if (candidate["coverage"] or 0) - (base["coverage"] or 0) < must["coverageGain"]:
            reasons.append(f"coverage gain over {name} below {canonical(must['coverageGain'])}")
        if (candidate["editSurvival"] or 0) < max(must["editSurvival"], base["editSurvival"] or 0):
            reasons.append(f"edit survival not above {name}")
    residual = candidate["meanCueResidualSeconds"]
    if residual is None or residual > must["meanCueResidualSecondsMax"]:
        reasons.append("cue residual above threshold")
    if candidate["costUsd"] / candidate["scored"] > t["costUsdPerBriefMax"]:
        reasons.append("cost per brief above threshold")
    return {"verdict": "below-thresholds" if reasons else "meets-thresholds", "reasons": list(reasons)}


def gate(found: Sequence[Mapping[str, Any]], comparison: Mapping[str, Any] | None, t: Mapping[str, Any]) -> dict[str, Json]:
    """The product's `releaseGate`. At best it says that an owner can decide."""
    rule, reasons = t["blindReview"], []
    real = [r for r in found if not r["synthetic"]]
    if len(real) < rule["minReviews"]:
        reasons.append(f"{len(real)} of {rule['minReviews']} professional blind reviews")
    elif sum(r["judgment"] == "accept" for r in real) / len(real) < rule["minAcceptRate"]:
        reasons.append("accept rate below threshold")
    if comparison is None:
        reasons.append("no benchmark comparison")
    elif comparison["verdict"] != "meets-thresholds":
        reasons.append(f"benchmark {comparison['verdict']}")
    return {"state": "blocked" if reasons else "ready-for-owner-decision", "reasons": list(reasons)}


@dataclass(frozen=True, slots=True)
class Plan:
    """What is compared, fixed before anything is measured."""

    raw: Mapping[str, Any]

    @property
    def sha256(self) -> str:
        return digest_of(self.raw)

    def comparator(self, role: str) -> Mapping[str, Any]:
        found: Mapping[str, Any] = self.raw["comparators"][role]
        return found


def read_plan(value: object) -> Plan:
    v = closed(value, ("schema", "task", "vocabulary", "candidate", "data", "product", "comparators", "alternative"), "a plan")
    need(v["schema"] == PLAN, "PLAN_REFUSED", "another version")
    closed(v["product"], ("commit", "specification", "specificationSha256", "thresholds", "thresholdsVersion", "thresholdsSha256"), "a product")
    closed(v["data"], ("manifestSha256", "seed", "split", "challengeSha256"), "its data")
    roles = closed(v["comparators"], ("rules", "second"), "comparators")
    for role in roles.values():
        c = closed(role, ("runner", "state", "reason", "decision"), "a comparator")
        # Whatever is not available says why, by name.
        need(c["state"] in ("available", "missing", "withdrawn"), "PLAN_REFUSED", "a comparator's state")
        need((c["state"] == "available") is (c["reason"] is None), "PLAN_REFUSED", "a comparator without a reason")
    mine = closed(v["candidate"], ("runner", "learned", "checkpointSha256", "features", "note"), "a candidate")
    need(type(mine["learned"]) is bool and mine["learned"] is (mine["checkpointSha256"] is not None), "PLAN_REFUSED", "learned weights have a digest")
    other = closed(v["alternative"], ("runner", "adopted"), "an alternative")
    need(other["adopted"] is False, "PLAN_REFUSED", "an adopted alternative belongs under the comparators")
    names = [mine["runner"], roles["rules"]["runner"], roles["second"]["runner"], other["runner"]]
    need(len(set(names)) == len(names), "PLAN_REFUSED", "one runner in two roles")
    return Plan(v)


@dataclass(frozen=True, slots=True)
class Limits:
    """The product's thresholds, as `read_thresholds` found them for one plan."""

    values: Mapping[str, Any]
    plan_sha256: str


def read_thresholds(product: Path, plan: Plan) -> Limits:
    """The product's file, if it is still the one that the plan and the product's own recipe name."""
    p = plan.raw["product"]
    need(p["specification"] == SPECIFICATION, "PLAN_REFUSED", "another file of the release rule")
    rule = sha256_hex((product / SPECIFICATION).read_bytes())
    need(
        rule == p["specificationSha256"],
        "RULE_CHANGED",
        "the product has another release rule than the plan. Compare them first",
    )
    need(p["thresholds"] == THRESHOLDS, "PLAN_REFUSED", "another file of thresholds")
    t: Any = parse_json((product / THRESHOLDS).read_bytes())
    recipe: Any = parse_json((product / RECIPE).read_bytes())
    found = digest_of(t)
    if found != p["thresholdsSha256"] or t.get("version") != p["thresholdsVersion"]:
        raise Refusal("THRESHOLDS_CHANGED", "the product's thresholds are not those of the plan. Review the difference and write a new plan")
    need(recipe.get("thresholdsDigest") == found, "THRESHOLDS_CHANGED", "the product's own recipe names others")
    return Limits(dict(t), plan.sha256)


@dataclass(frozen=True, slots=True)
class Asked:
    """The briefs that a plan is about: name, family and what was offered. Nothing else can be reported under it."""

    plan_sha256: str
    answerable: frozenset[tuple[str, str, str]]
    unanswerable: frozenset[tuple[str, str, str]]


def asked(plan: Plan, samples: Sequence[Sample], labels: Mapping[str, Labels], manifest: Mapping[str, Any]) -> Asked:
    """The split that the plan names, whole, out of the data that it names. `samples` may have other splits too."""
    d = plan.raw["data"]
    need(digest_of({k: v for k, v in manifest.items() if k != "sha256"}) == manifest["sha256"], "MANIFEST_REFUSED", "the manifest was changed")
    same = (d["manifestSha256"], d["seed"], d["challengeSha256"]) == (manifest["sha256"], manifest["seed"], challenge.manifest()["sha256"])
    need(same, "PLAN_REFUSED", "the plan names other data")
    entries = {e["id"]: e for e in manifest["entries"] if e["split"] == d["split"]}
    own = [s for s in samples if s.id in entries]
    need(entries and sorted(s.id for s in own) == sorted(entries), "DATASET_INCOMPLETE", f"not the whole split {d['split']}")
    found: dict[bool, set[tuple[str, str, str]]] = {True: set(), False: set()}
    for s in own:
        e, about = entries[s.id], labels[s.id]
        ok = (sample_digest(s), digest_of(about.to_json()), s.family) == (e["sampleSha256"], e["labelsSha256"], e["family"])
        need(ok, "DATASET_CHANGED", f"{s.id} is not what the manifest says")
        found[about.expected == "rank"].add((s.id, s.family, _offered(s.task)))
    return Asked(plan.sha256, frozenset(found[True]), frozenset(found[False]))


def apart_from_training(rows: Sequence[Observation], trained_on: Collection[str]) -> None:
    """No family that a model learned from may judge it."""
    shared = {r.family for r in rows} & set(trained_on)
    need(not shared, "LEAKED_FAMILY", f"{len(shared)} families were also used for training")


def report(
    plan: Plan, candidate: Sequence[Observation], rules: Sequence[Observation], second: Sequence[Observation], *,
    limits: Limits, briefs: Asked, unanswerable: Sequence[Observation], trained_on: Collection[str], reviews: Reviewed | None = None,
    alternative: Sequence[Observation] = (),
) -> dict[str, Json]:  # fmt: skip
    """The product's verdict with everything that it was made from. It releases nothing.

    Runners, briefs and reviews have to be those of the plan. The candidate has a row for every brief of the split, also
    where it gave no answer. `trained_on` are the families that it learned from, in every split that training read.

    `unanswerable` are briefs where the only right answer is none. The product's rule has no word for them: an abstention
    there would count as a missing answer. So they are counted apart, and an answer to one of them blocks."""
    thresholds, named = limits.values, plan.raw["candidate"]
    need(limits.plan_sha256 == briefs.plan_sha256 == plan.sha256, "PLAN_REFUSED", "limits or briefs of another plan")
    need(digest_of(dict(thresholds)) == plan.raw["product"]["thresholdsSha256"], "THRESHOLDS_CHANGED", "not the thresholds of the plan")
    for runner, rows in (
        (named["runner"], [*candidate, *unanswerable]), (plan.comparator("rules")["runner"], rules), (plan.comparator("second")["runner"], second),
        (plan.raw["alternative"]["runner"], alternative),
    ):  # fmt: skip
        need({r.runner for r in rows} <= {runner}, "FOREIGN_RUNNER", f"rows of something else than {runner}")
    need(_whole(candidate, briefs.answerable), "OBSERVATIONS_REFUSED", "the candidate has other briefs than the plan")
    need(_whole(unanswerable, briefs.unanswerable), "OBSERVATIONS_REFUSED", "the briefs without an answer are not those of the plan")
    need(trained_on or not named["learned"], "LINEAGE_REFUSED", "a learned candidate names the families that it learned from")
    apart_from_training([*candidate, *unanswerable], trained_on)
    answered = sum(r.status != "missing" for r in unanswerable)
    blocked = [f"candidate answered {answered} of {len(unanswerable)} briefs that have no right answer"] if answered else []
    for role, rows in (("rules", rules), ("second", second)):
        c = plan.comparator(role)
        if c["state"] != "available":
            need(not rows, "COMPARATOR_REFUSED", f"the plan says that {c['runner']} is {c['state']}")
            blocked.append(f"{role} comparator {c['runner']} is {c['state']}: {c['reason']} ({c['decision']})")
        elif not rows:
            blocked.append(f"{role} comparator {c['runner']} was not run")
        elif not _whole(rows, briefs.answerable):
            blocked.append(f"{role} comparator {c['runner']} had other briefs or other candidates")
    if reviews is not None:
        need(reviews.runner == named["runner"], "FOREIGN_RUNNER", "reviews of another runner")
        need(reviews.briefs <= {b for b, _, _ in briefs.answerable}, "REVIEWS_REFUSED", "reviews of other briefs than the plan's")
        blocked += [f"reviews: {b}" for b in reviews.blocked]
    judged = () if reviews is None else reviews.rows
    empty: dict[str, Json] = {
        "scored": 0,
        "missing": len(candidate),
        "briefs": len(candidate),
        "evidence": [],
        "coverage": None,
        "editSurvival": None,
    }
    mine = summarize(candidate)
    sides = [summarize(rows) if rows else empty for rows in (rules, second)]
    comparison = compare(mine, sides[0], sides[1], thresholds)
    if blocked and comparison["verdict"] != "blocked":
        comparison = {"verdict": "blocked", "reasons": []}
    # Names first, and then what the product's rule says itself.
    release = gate(judged, comparison, thresholds)
    beside: Json = None
    if alternative:
        need(_whole(alternative, briefs.answerable), "OBSERVATIONS_REFUSED", "the alternative had other briefs")
        beside = {
            "runner": alternative[0].runner, "promoting": False, "why": "nobody has adopted it as a comparator",
            "summary": summarize(alternative), "comparison": compare(mine, sides[0], summarize(alternative), thresholds),
        }  # fmt: skip
    return {
        "schema": REPORT, "planSha256": plan.sha256, "thresholds": {"version": thresholds["version"], "sha256": digest_of(dict(thresholds))},
        "releases": False, "blocked": list(blocked), "candidate": mine, "rules": sides[0], "second": sides[1], "comparison": comparison,
        "reviews": {"given": len(judged), "professional": sum(not r["synthetic"] for r in judged)}, "release": release,
        "unanswerable": {"briefs": len(unanswerable), "abstained": len(unanswerable) - answered},
        "families": _families(candidate, rules), "alternative": beside,
    }  # fmt: skip


def _whole(rows: Sequence[Observation], briefs: Collection[tuple[str, str, str]]) -> bool:
    """Each of these briefs once and no other."""
    return sorted((r.brief, r.family, r.candidates_sha256) for r in rows) == sorted(briefs)


def _families(candidate: Sequence[Observation], rules: Sequence[Observation]) -> Json:
    """How the gain in coverage is spread. A mean over briefs can come from one room."""
    base = {r.brief: r.covered / r.requested for r in rules if r.status == "scored"}
    gains = [(r.family, r.covered / r.requested - base[r.brief]) for r in candidate if r.status == "scored" and r.brief in base]
    found = family_bootstrap(gains)
    count = Counter(r.family for r in candidate)
    return {
        "count": len(count), "largest": max(count.values(), default=0), "missing": sum(r.status != "scored" for r in candidate),
        "coverageGainOverRules": None if found is None else {"mean": found[0], "low95": found[1], "high95": found[2]},
    }  # fmt: skip


def beside_ranking(product: Mapping[str, Any], ranking: Mapping[str, Any], learned: str) -> dict[str, Json]:
    """The product's verdict and how well the order was, in one record and apart.

    `ranking` is from `compare`. Its gain in NDCG changes no field of the verdict, and no gain in coverage is read from it."""
    own, reference = ranking["scorers"][learned], ranking["reference"]
    need(product["schema"] == REPORT and learned != reference, "PLAN_REFUSED", "a verdict and an order of two scorers")
    return {
        "schema": "scenographist-model.ranking-beside-release/v1", "product": dict(product),
        "ranking": {"metric": "ndcgAt3", "reference": reference, "learned": learned, "value": own["ndcg"], "gain": own["ndcgMinusReference"],
                    "advisory": True, "countsForRelease": False},
    }  # fmt: skip
