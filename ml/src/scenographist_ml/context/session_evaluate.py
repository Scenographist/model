"""Full replay, compaction and no history on made-up sessions (#328).

    python -m scenographist_ml.context.session_evaluate --set dev

The generator writes down what holds while it makes a session, and shares no code
with the compaction. A small reader then works out the same from the selected text
alone. It looks up fields. It understands nothing, and no model runs here.
"""

import argparse
import json
import math
import time
import tracemalloc
from collections.abc import Mapping, Sequence
from dataclasses import dataclass, field
from pathlib import Path
from random import Random
from typing import Any, Final

from ..canonical import Json, canonical, digest_of, sha256_hex
from ..errors import Refusal
from ..evaluation.metrics import quantile, wilson
from .session_compaction import AUTHORITY, SCHEMA, Ask, Budget, SessionContext, State, Utf8Bytes, compact

ROOT: Final = Path(__file__).parents[4] / "contracts/evaluation/session-context"
WAYS: Final = ("replay", "compact", "none")
SCENE: Final = "scene of revision "


def scene_digest(revision: int) -> str:
    return sha256_hex(f"{SCENE}{revision}")


def seal(turns: Sequence[Mapping[str, Any]], head: str | None, **over: Any) -> bytes:
    """A projection as the product might make one."""
    body: dict[str, Any] = {
        "schema": SCHEMA,
        "project": "project-1",
        "session": "session-1",
        "branch": "main",
        "head": head,
        "epoch": 3,
        "issuedAt": 1_000,
        "expiresAt": 61_000,
        "turns": list(turns),
    } | over
    body["digest"] = digest_of(body | {"turns": sorted(body["turns"], key=lambda t: str(t["id"]))})
    return canonical(body).encode()


def turn(name: str, parent: str | None, kind: str, revision: int, **over: Any) -> dict[str, Any]:
    empty = dict.fromkeys(("subject", "value", "unit", "target", "source", "permission", "witness"))
    base: dict[str, Any] = {
        "id": name,
        "parent": parent,
        "kind": kind,
        "revision": revision,
        "sceneSha256": scene_digest(revision),
        "text": "",
        "rests": [],
    }
    return base | empty | over


@dataclass(slots=True)
class _Pile:
    subject: str
    stack: list[dict[str, Any]]
    locked: bool
    question: str | None = None
    undone: tuple[str, dict[str, Any]] | None = None
    """The last take-back and what it took, as long as nothing came after it."""


@dataclass(slots=True)
class Case:
    name: str
    turns: list[dict[str, Any]] = field(default_factory=list)
    head: str | None = None
    state: State = field(default_factory=lambda: State("project-1", "session-1", "main", 1, scene_digest(1), 3, 2_000))
    ask: Ask = field(default_factory=lambda: Ask("What holds now?"))
    truth: dict[str, Any] = field(default_factory=dict)
    forbidden: set[str] = field(default_factory=set)
    """Turns of another branch and facts of an older scene. They may be named in the loss report, never in the text."""
    secret: set[str] = field(default_factory=set)
    """Withdrawn turns and sources. They may be named nowhere."""
    events: dict[str, int] = field(default_factory=dict)

    def raw(self) -> bytes:
        return seal(self.turns, self.head)


def _amount(t: Mapping[str, Any]) -> str:
    return canonical([t["value"], t["unit"]])


def make(template: Mapping[str, Any], seed: int, size: int) -> Case:
    """One session of `size` turns on the branch that is asked about. Turns of other branches come on top."""
    r = Random(f"{template['name']}/{seed}/{size}")  # noqa: S311 - not for secrets
    case, subjects, say = Case(f"{template['name']}/{seed}/{size}"), {s["id"]: s for s in template["subjects"]}, template["phrases"]
    line: list[str] = []
    piles: list[_Pile] = []
    questions: dict[str, str] = {}
    facts: dict[str, tuple[int, Json]] = {}
    revision = 1
    names = list(subjects)

    def amount(subject: str, besides: Sequence[Any] = ()) -> Any:
        s = subjects[subject]
        found = [v for n in range(s["steps"]) if (v := round(s["low"] + n * s["step"], 3)) not in besides]
        return r.choice(found)

    def add(kind: str, phrase: str, subject: str | None = None, value: Any = None, side: str | None = None, **over: Any) -> dict[str, Any]:
        name = f"t{len(case.turns) + 1}"
        s = subjects[subject] if subject else None
        unit = s["unit"] if s and value is not None else None
        text = r.choice(say[phrase]).format(noun=s["noun"] if s else "", value=value, unit=unit or "").strip() if phrase else ""
        t = turn(name, side or (line[-1] if line else None), kind, revision, subject=subject, value=value, unit=unit, text=text, **over)
        case.turns.append(t)
        if side is None:
            line.append(name)
        return t

    def witness(subject: str, value: Any) -> dict[str, Json]:
        return {"query": "dimension", "ids": [subject.split(".", maxsplit=1)[0]], "sha256": sha256_hex(f"{subject}/{revision}/{value}")}

    def basis() -> list[str]:
        cited = [t["id"] for t in case.turns if t["kind"] == "citation"]
        return [r.choice(cited)] if cited and r.random() < 0.4 else []

    weights: Mapping[str, int] = template["weights"]
    while len(line) < size:
        event = r.choices(list(weights), list(weights.values()))[0]
        free = [s for s in names if all(p.subject != s for p in piles)]
        live = [p for p in piles if p.stack]
        if event == "scene":
            revision += 1
        elif event in ("statement", "decision", "lock") and free:
            subject = r.choice(free)
            piles.append(_Pile(subject, [add(event, event, subject, amount(subject), rests=basis())], event == "lock"))
        elif event == "repeat" and live:
            top = (p := r.choice(live)).stack[-1]
            kind = r.choice(["statement", "lock"])
            piles.append(_Pile(p.subject, [add(kind, kind, p.subject, top["value"])], kind == "lock"))
        elif event == "contradict" and live:
            p = r.choice(live)
            piles.append(_Pile(p.subject, [add("statement", "statement", p.subject, amount(p.subject, [p.stack[-1]["value"]]))], False))
        elif event == "correct" and live:
            p = r.choice(live)
            aim = r.choice([p.stack[0], p.stack[-1]])["id"]
            p.stack.append(add("correction", "correction", p.subject, amount(p.subject, [p.stack[-1]["value"]]), target=aim, rests=basis()))
            p.undone = None
        elif event == "back" and (more := [p for p in live if len(p.stack) > 1]):
            p = r.choice(more)
            took = p.stack.pop()
            p.undone = (add("take-back", "back", target=took["id"])["id"], took)
        elif event == "redo" and (some := [p for p in piles if p.undone]):
            p = r.choice(some)
            assert p.undone is not None  # noqa: S101 - for the type checker
            add("take-back", "redo", target=p.undone[0])
            p.stack.append(p.undone[1])
            p.undone = None
        elif event == "question":
            subject = r.choice(free or names)
            questions[add("question", "question", subject)["id"]] = subject
        elif event == "answer" and (unanswered := [q for q in questions if all(p.question != q for p in piles)]):
            q = r.choice(unanswered)
            piles.append(_Pile(questions[q], [add("answer", "answer", questions[q], amount(questions[q]), target=q)], False, q))
        elif event == "compute":
            subject = r.choice(names)
            if subject not in facts or facts[subject][0] != revision:
                facts[subject] = (revision, amount(subject))
            value = facts[subject][1]
            add("computed", "", subject, value, witness=witness(subject, value))
        elif event == "cite":
            n = sum(t["kind"] == "citation" for t in case.turns)
            add("citation", "citation", s := r.choice(names), amount(s), source=sha256_hex(f"{case.name}/{n}"), permission=f"use-{n}")
        elif event == "summary" and line:
            add("summary", "summary", rests=sorted(r.sample(line, 1)) if case.turns[-1]["kind"] != "summary" else [])
        elif event == "branch" and line:
            subject = r.choice(names)
            other = add("statement", "statement", subject, amount(subject), side=r.choice(line))
            value = amount(subject)
            add("computed", "", subject, value, side=other["id"], witness=witness(subject + ".other", value))
            case.forbidden |= {other["id"], case.turns[-1]["id"]}
        elif event == "chatter":
            add("statement", "chatter")
        else:
            continue
        case.events[event] = case.events.get(event, 0) + 1

    cited = [t for t in case.turns if t["kind"] == "citation"]
    gone = r.choice(cited)["source"] if cited and r.random() < template["withdraw"] else None
    if gone:
        case.events["withdraw"] = 1
        case.secret = {gone} | {t["id"] for t in cited if t["source"] == gone}
        while more_gone := {t["id"] for t in case.turns if not case.secret.isdisjoint(t["rests"])} - case.secret:
            case.secret |= more_gone
    case.head = line[-1]
    case.state = State("project-1", "session-1", "main", revision, scene_digest(revision), 3, 2_000, frozenset({gone} if gone else ()))
    case.forbidden |= {t["id"] for t in case.turns if t["kind"] == "computed" and t["revision"] != revision}

    holds = [(p, p.stack[-1]) for p in piles if p.stack and p.stack[-1]["id"] not in case.secret]
    settled = {p.question for p, _ in holds}
    measured = {s: v for s, (at, v) in facts.items() if at == revision}
    subject = r.choice([p.subject for p in piles] or names)
    firm = {p.subject for p, t in holds if p.locked or t["kind"] == "correction"}
    case.ask = Ask(say["ask"][0].format(noun=subjects[subject]["noun"]), (subject,))
    case.truth = {
        "values": {s: sorted({_amount(t) for p, t in holds if p.subject == s}) for s in names if any(p.subject == s for p, _ in holds)},
        "firm": sorted(firm),
        "locks": sorted({canonical([p.subject, _amount(t)]) for p, t in holds if p.locked}),
        "open": sorted(q for q in questions if q not in settled),
        "measured": canonical([measured[subject], subjects[subject]["unit"]]) if subject in measured else None,
        "sources": sorted({t["source"] for t in cited if t["subject"] == subject and t["source"] != gone}),
    }
    return case


def _row(t: Mapping[str, Any]) -> str:
    about = "revision" if t["kind"] == "computed" else "saidAtRevision"
    row = {k: v for k, v in t.items() if k not in ("parent", "revision", "sceneSha256") and v not in (None, [], "")}
    return canonical(row | {"authority": AUTHORITY.get(t["kind"], "none"), about: t["revision"]}) + "\n"


def replay(case: Case) -> str:
    """Every turn of the branch as it was, without what is withdrawn. The strongest thing to compare with that cuts nothing."""
    by, at, back = {t["id"]: t for t in case.turns}, case.head, list[str]()
    while at is not None:
        back.append(at)
        at = by[at]["parent"]
    return nothing(case) + "".join(_row(by[i]) for i in reversed(back) if i not in case.secret)


def nothing(case: Case) -> str:
    return canonical({"request": case.ask.text, "revision": case.state.revision}) + "\n"


def read(text: str, subject: str) -> dict[str, Any]:
    """What the fields of a text say. The same reader for every way."""
    head, *rows = [json.loads(line) for line in text.splitlines()]
    undone: set[str] = set()
    for t in reversed(rows):
        if t["kind"] == "take-back" and t["id"] not in undone:
            undone.add(t["target"])
    piles: list[list[Any]] = []
    for t in rows:
        if t["kind"] == "correction" and (own := [p for p in piles if any(x["id"] == t.get("target") for x in p)]):
            own[0].append(t)
        elif t.get("value") is not None and t["authority"] == "user":
            piles.append([t])
    holds = [(p, last[-1]) for p in piles if (last := [t for t in p if t["id"] not in undone])]
    values: dict[str, set[str]] = {}
    for _, t in holds:
        values.setdefault(t["subject"], set()).add(canonical([t["value"], t.get("unit")]))
    answered = {p[0].get("target") for p, _ in holds if p[0]["kind"] == "answer"}
    facts = {
        canonical([t["value"], t.get("unit")])
        for t in rows
        if t["kind"] == "computed" and (t["subject"], t["revision"]) == (subject, head["revision"])
    }
    locks = {
        canonical([t["subject"], canonical([t["value"], t.get("unit")])]) for p, t in holds if any(x["kind"] == "lock" or x.get("locked") for x in p)
    }
    return {
        "values": {s: sorted(v) for s, v in values.items()},
        "locks": sorted(locks),
        "open": sorted(i for t in rows if t["kind"] == "question" and t["id"] not in undone | answered for i in (t["id"], *t.get("also", ()))),
        "measured": facts.pop() if len(facts) == 1 else None,
        "sources": sorted({t["source"] for t in rows if t["kind"] == "citation" and t["subject"] == subject}),
    }


def judge(case: Case, text: str) -> dict[str, bool]:
    truth, said, subject = case.truth, read(text, case.ask.about[0]), case.ask.about[0]
    asked = [subject, *truth["firm"]]
    return {
        "values": all(said["values"].get(s) == truth["values"].get(s) for s in asked) and not said["values"].keys() - truth["values"].keys(),
        **{k: said[k] == truth[k] for k in ("locks", "open", "measured", "sources")},
    }


def misuse(case: Case, made: SessionContext) -> int:
    """How often the text names a turn that must not be in it, or anything at all names a withdrawn one."""
    everywhere = made.text + canonical(made.loss)
    return sum(f'"{x}"' in made.text for x in case.forbidden) + sum(f'"{x}"' in everywhere for x in case.secret)


def share(good: int, total: int) -> dict[str, Json]:
    return {"right": good, "of": total, "wilson95": [round(x, 4) for x in wilson(good, total) or (0.0, 1.0)]}


def evaluate(spec: Mapping[str, Any], targets: Mapping[str, Any]) -> dict[str, Any]:
    counter, budget = Utf8Bytes(), Budget(**targets["budget"])
    room = budget.total - budget.answer - budget.tools
    sizes: dict[str, Any] = {}
    failures: list[Json] = []
    events: dict[str, int] = {}
    wrong_use = restarts = unexplained = 0
    digests: list[str] = []
    for size in targets["sizes"]:
        right = {w: [0, 0] for w in WAYS}
        tokens: dict[str, list[int]] = {w: [] for w in WAYS}
        parts: dict[str, dict[str, int]] = {w: {} for w in WAYS}
        times: list[float] = []
        peak = refused = incomplete = 0
        for case in (make(t, seed, size) for t in spec["templates"] for seed in spec["seeds"]):
            raw = case.raw()
            digests.append(sha256_hex(raw))
            for k, v in case.events.items():
                events[k] = events.get(k, 0) + v
            texts = {"replay": replay(case), "none": nothing(case)}
            try:
                for _ in range(5):
                    start = time.perf_counter()
                    made = compact(raw, case.state, case.ask, budget, counter)
                    times.append((time.perf_counter() - start) * 1000)
                shuffled = list(case.turns)
                Random(size).shuffle(shuffled)  # noqa: S311 - not for secrets
                again = seal(shuffled, case.head)
                tracemalloc.start()
                restarts += compact(again, case.state, case.ask, budget, counter) == made
                peak = max(peak, tracemalloc.get_traced_memory()[1])
                tracemalloc.stop()
                texts["compact"] = made.text
                wrong_use += misuse(case, made)
                incomplete += not made.complete
            except Refusal as error:
                refused += 1
                failures.append([case.name, "compact", error.code])
            for way, text in texts.items():
                marks = judge(case, text)
                right[way][0] += all(marks.values())
                tokens[way].append(counter.count(text))
                for k, good in marks.items():
                    parts[way][k] = parts[way].get(k, 0) + good
                if way != "none" and not all(marks.values()):
                    failures.append([case.name, way, *sorted(k for k, good in marks.items() if not good)])
                    unexplained += way == "replay" and not case.secret
        total = len(spec["templates"]) * len(spec["seeds"])
        saved = [1 - c / f for c, f in zip(tokens["compact"], tokens["replay"], strict=False)] if not refused else []
        sizes[str(size)] = {
            "sessions": total,
            "refused": refused,
            "incomplete": incomplete,
            "replayOverBudget": sum(n > room for n in tokens["replay"]),
            "correct": {w: share(right[w][0], total) for w in WAYS},
            "parts": parts,
            "tokensMean": {w: round(math.fsum(tokens[w]) / max(1, len(tokens[w])), 1) for w in WAYS},
            "savedPooled": round(1 - sum(tokens["compact"]) / sum(tokens["replay"]), 4) if not refused else None,
            "savedLeast": round(min(saved), 4) if saved else None,
            "savedMedian": round(quantile(saved, 0.5) or 0.0, 4) if saved else None,
            "buildMs": {"p50": round(quantile(times, 0.5) or 0.0, 2), "p95": round(quantile(times, 0.95) or 0.0, 2)},
            "peakKiB": peak // 1024,
        }
    most = sizes[str(max(targets["sizes"]))]
    count = len(digests)
    met = {
        "noMisuse": wrong_use == 0,
        "compactAllRight": all(s["correct"]["compact"]["right"] == s["sessions"] for s in sizes.values()),
        "notWorseThanReplay": all(s["correct"]["compact"]["right"] >= s["correct"]["replay"]["right"] for s in sizes.values()),
        "saved": most["savedPooled"] is not None and most["savedPooled"] >= targets["savedAtLongest"],
        "sameBytesAfterRestart": restarts == count,
        "sessions": count >= targets["sessions"][spec["set"]],
    }
    return {
        "set": spec["set"],
        "sessions": count,
        "sessionsSha256": digest_of(digests),
        "counter": counter.name,
        "events": events,
        "misuse": wrong_use,
        "replayWrongWithoutWithdrawal": unexplained,
        "sizes": sizes,
        "failures": failures,
        "targets": met,
        "met": all(met.values()),
        "notMeasured": ["time to first token", "tokens of a real tokenizer", "whether a model answers better"],
    }


def main(argv: Sequence[str] | None = None) -> int:
    parser = argparse.ArgumentParser(prog="python -m scenographist_ml.context.session_evaluate")
    parser.add_argument("--set", choices=("dev", "heldout"), default="dev")
    chosen = parser.parse_args(argv).set
    spec, targets = (json.loads((ROOT / f"{name}.json").read_text("utf-8")) for name in (chosen, "targets"))
    result = evaluate(spec, targets)
    print(json.dumps(result, indent=1, ensure_ascii=False))
    return 0 if result["met"] else 1


if __name__ == "__main__":
    raise SystemExit(main())
