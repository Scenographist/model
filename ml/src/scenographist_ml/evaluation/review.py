"""Runs the whole review offline with invented people, so that it can be read, timed and tested before a real one."""

import time
import tracemalloc
from collections.abc import Mapping, Sequence
from dataclasses import replace
from pathlib import Path
from typing import Any

from ..canonical import Json, parse_json, sha256_hex
from ..data.candidates import Candidate, make
from ..data.files import frozen
from ..data.schema import Labels, Sample
from ..planner.baseline import plan, revision_of
from ..planner.score import BASELINES, WISHES
from .preferences import ANSWER, UNCHANGED, Consent, Question, build, reviews, study
from .product_report import Observation, asked, observe, read_plan, read_thresholds, report

WHERE = "contracts/ml/review"
RULES = "product-reference/1"
type Pairs = Sequence[tuple[Sample, Labels]]


def pairs(split: str = "test") -> Pairs:
    samples, labels, manifest = frozen()
    entries: Any = manifest["entries"]
    wanted = {e["family"] for e in entries if e["split"] == split}
    return [(s, labels[s.id]) for s in samples if s.family in wanted]


def choice(sample: Sample, runner: str) -> Candidate | None:
    if runner == UNCHANGED:
        return make(())
    r = plan(sample.task, revision_of(sample.task), BASELINES[runner], runner)
    return r.ranked[0].candidate if r.reason is None else None


def observations(found: Pairs, runner: str, answerable: bool = True) -> list[Observation]:
    """Marked synthetic whatever the runner is: a computer made up these rooms."""
    return [observe(s, runner, choice(s, runner), "synthetic") for s, labels in found if (labels.expected == "rank") is answerable]


def questions(found: Pairs, runners: Sequence[str] = (WISHES, RULES)) -> list[Question]:
    """Only where the runners disagree. The same room twice teaches nothing."""
    out = []
    for s, labels in found:
        picks = {r: choice(s, r) for r in runners}
        if labels.expected == "rank" and len({p.id for p in picks.values() if p}) > 1:
            out.append(Question(s, picks))
    return out


def invented(packet: Mapping[str, Any], people: int) -> tuple[list[dict[str, Json]], dict[str, Consent]]:
    """Answers that a hash draws. They say nothing about any room, and their consents say that nobody gave them."""
    rows: list[dict[str, Json]] = []
    ledger = {}
    for n in range(people):
        code, consent = f"reviewer-invented{n:02d}", sha256_hex(f"invented consent {n}")
        ledger[consent] = Consent(code, professional=False, synthetic=True)
        for item in packet["items"]:
            letters = sorted(item["options"])
            draw = int(sha256_hex(f"{code}:{item['item']}")[:8], 16)
            marks: dict[str, Json] = {k: ("accept", "revise", "reject")[(draw >> 2 * i) % 3] for i, k in enumerate(letters)}
            kept = [k for k in letters if marks[k] != "reject"]
            best = [] if not kept else kept[:2] if len(kept) > 1 and draw % 5 == 0 else [kept[draw % len(kept)]]
            outcome = "insufficient-information" if draw % 11 == 0 else "reject-all" if not best else "tie" if len(best) > 1 else "chosen"
            if outcome == "insufficient-information":
                marks, best = {}, []
            rows.append({
                "schema": ANSWER, "packetSha256": packet["sha256"], "item": item["item"], "reviewer": code, "outcome": outcome, "best": best,
                "judgments": marks, "consentSha256": consent,
            })  # fmt: skip
    return rows, ledger


def samples(root: Path, product: Path) -> dict[str, Json]:
    """Three reports: everything there but invented, some answers missing, and a baseline that had other rooms."""
    chosen = read_plan(parse_json((root / WHERE / "plan.v1.json").read_bytes()))
    limits = read_thresholds(product, chosen)
    every, labels, manifest = frozen()
    found, briefs = pairs(), asked(chosen, every, labels, manifest)
    mine, rules, none = observations(found, WISHES), observations(found, RULES), observations(found, WISHES, answerable=False)
    packet, key = build(questions(found), sha256_hex("a secret for invented people only"))
    rows, ledger = invented(packet, 3)
    kept = study(packet, key, rows, ledger, WISHES)
    judged = reviews(packet, key, rows, ledger, WISHES)
    incomplete = [replace(o, status="missing") if n % 4 == 0 else o for n, o in enumerate(mine)]
    other = [o for o in rules if o.family != rules[0].family]
    alternative = observations(found, UNCHANGED)
    about: Any = {"limits": limits, "briefs": briefs, "unanswerable": none, "trained_on": ()}
    return {
        "complete": report(chosen, mine, rules, (), **about, reviews=judged, alternative=alternative),
        "incomplete": report(chosen, incomplete, rules, (), **about, reviews=replace(judged, rows=judged.rows[:10])),
        "mismatched": report(chosen, mine, other, (), **about),
        "study": kept,
    }  # fmt: skip


def times(sizes: Sequence[int] = (10, 30, 90), people: int = 5) -> dict[str, Json]:
    """Milliseconds here, and the most memory that Python itself held. Not a promise for another machine."""
    every, out = questions(pairs("train")), []
    for size in sizes:
        chosen = every[:size]

        def packed(chosen: list[Question] = chosen) -> tuple[dict[str, Json], dict[str, Json]]:
            return build(chosen, sha256_hex("times"))

        packet, key = packed()
        rows, ledger = invented(packet, people)

        def counted(p: Any = packet, k: Any = key, r: Any = rows, c: Any = ledger) -> object:
            return study(p, k, r, c, WISHES)

        row: dict[str, Json] = {"briefs": len(chosen), "answers": len(rows)}
        for name, work in (("build", packed), ("count", counted)):
            start = time.perf_counter_ns()
            work()
            spent = (time.perf_counter_ns() - start) / 1e6
            tracemalloc.start()
            work()
            peak = tracemalloc.get_traced_memory()[1]
            tracemalloc.stop()
            row[name] = {"millis": round(spent, 2), "peakBytes": peak}
        out.append(row)
    return {"schema": "scenographist-model.review-times/v1", "sizes": [*out]}
