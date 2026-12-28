"""Random sessions against a slow reading that asks every turn about every other one."""

import json
from random import Random
from typing import Any

import pytest

from scenographist_ml.canonical import canonical, sha256_hex
from scenographist_ml.context.session_compaction import INTENT, RECENT, Ask, Budget, SessionContext, State, compact
from scenographist_ml.context.session_evaluate import scene_digest, seal, turn
from scenographist_ml.errors import Refusal

SUBJECTS = ("aisle.width", "plinth.height", "lamp.count")


def session(r: Random) -> tuple[list[dict[str, Any]], str, State]:
    turns: list[dict[str, Any]] = []
    line: list[dict[str, Any]] = []
    last = r.randint(1, 3)
    for n in range(r.randint(1, 45)):
        side = bool(line) and r.random() < 0.1
        before = line[: r.randint(1, len(line))] if side else line
        intents = [t for t in before if t["kind"] in INTENT and t["subject"]]
        backs = [t for t in before if t["kind"] in INTENT | {"question", "take-back"}]
        questions = [t for t in before if t["kind"] == "question"]
        plain = [t for t in before if t["kind"] != "summary"]
        kinds = ["statement", "decision", "lock", "question", "computed", "computed", "citation", "summary", "chat"]
        kinds += ["correction"] * 4 * bool(intents) + ["take-back"] * 3 * bool(backs) + ["answer"] * 3 * bool(questions)
        kind = r.choice(kinds)
        over: dict[str, Any] = {"text": r.choice(("so", "that", "aisle", f"text {n}"))}
        if kind == "chat":
            kind = "statement"
        elif kind not in ("take-back", "summary"):
            over["subject"] = r.choice(SUBJECTS)
            if kind == "computed" or (kind != "question" and r.random() < 0.85):
                over |= {"value": r.choice((1, 1.5, 2)), "unit": r.choice(("m", "m", None))}
        if kind in ("correction", "answer"):
            aim = r.choice(intents if kind == "correction" else questions)
            over |= {"target": aim["id"], "subject": aim["subject"]}
        if kind == "take-back":
            over["target"] = r.choice(backs)["id"]
        elif r.random() < 0.4:
            over["rests"] = sorted({t["id"] for t in r.sample(plain, min(len(plain), 2))})
        if kind == "citation":
            over |= {"source": sha256_hex(f"s{r.randint(1, 4)}"), "permission": f"use-{r.randint(1, 4)}"}
        if kind == "computed":
            over["witness"] = {"query": "dimension", "ids": ["a"], "sha256": sha256_hex(f"w{r.randint(1, 5)}")}
        t = turn(f"t{n:02}", before[-1]["id"] if before else None, kind, r.randint(1, last), **over)
        if r.random() < 0.05:
            t["sceneSha256"] = "0" * 64
        turns.append(t)
        if not side:
            line.append(t)
    withdrawn = frozenset(r.sample([sha256_hex("s1"), "use-2", sha256_hex("w3"), "use-9"], r.randint(0, 3)))
    return turns, line[-1]["id"], State("project-1", "session-1", "main", last, scene_digest(last), 3, 2_000, withdrawn)


class Slow:
    def __init__(self, turns: list[dict[str, Any]], head: str, state: State) -> None:
        self.by, self.state = {t["id"]: t for t in turns}, state
        self.line: list[str] = []
        at: str | None = head
        while at is not None:
            self.line.insert(0, at)
            at = self.by[at]["parent"]

    def gone(self, i: str) -> bool:
        t = self.by[i]
        own = {t["source"], t["permission"], (t["witness"] or {}).get("sha256")}
        return bool(own & self.state.withdrawn) or any(self.gone(r) for r in t["rests"])

    def undone(self, i: str) -> bool:
        return any(self.by[j]["kind"] == "take-back" and self.by[j]["target"] == i and not self.undone(j) for j in self.line)

    def first(self, i: str) -> str:
        return self.first(self.by[i]["target"]) if self.by[i]["kind"] == "correction" else i

    def last(self, i: str) -> str | None:
        """The one that holds in the pile of `i`, shown or not."""
        pile = [j for j in self.line if self.by[j]["kind"] in INTENT and self.first(j) == self.first(i) and not self.undone(j)]
        return pile[-1] if pile else None

    def old(self, i: str) -> bool:
        t = self.by[i]
        if t["kind"] in INTENT and (self.last(i) != i or self.gone(i)):
            return True
        stale = t["kind"] == "computed" and (t["revision"], t["sceneSha256"]) != (self.state.revision, self.state.scene_sha256)
        return stale or any(self.old(r) for r in t["rests"])

    def open(self, i: str) -> bool:
        answers = [j for j in self.line if self.by[j]["kind"] == "answer" and self.by[j]["target"] == i]
        return not self.undone(i) and not any((end := self.last(j)) is not None and not self.gone(end) for j in answers)

    def holds(self, i: str) -> bool:
        kind = self.by[i]["kind"]
        if self.gone(i) or kind in ("summary", "take-back"):
            return False
        if kind in INTENT:
            return self.last(i) == i
        return self.open(i) if kind == "question" else kind == "citation" or not self.old(i)

    def must(self, i: str) -> bool:
        locked = any(self.by[j]["kind"] == "lock" and self.first(j) == self.first(i) for j in self.line if self.by[j]["kind"] in INTENT)
        return self.by[i]["kind"] in ("question", "correction") or (self.by[i]["kind"] in INTENT and locked)


def ids(made: SessionContext, reason: str) -> set[str]:
    return {i for row in made.loss.get(reason, {}).values() for i in row["ids"]}  # type: ignore[union-attr, misc]


@pytest.mark.parametrize("block", range(8))
def test_it_agrees_with_a_slow_reading_of_every_turn(block: int) -> None:
    seen = {"unsettled": 0, "dispute": 0, "also": 0, "expired": 0, "refused": 0, "tight": 0}
    for seed in range(block * 100, block * 100 + 100):
        r = Random(seed)  # noqa: S311 - not for secrets
        turns, head, state = session(r)
        slow, ask = Slow(turns, head, state), Ask("Tell me about the aisle", ("aisle",))
        made = compact(seal(turns, head), state, ask, Budget(64_000, 0, 0))
        first, *rows = map(json.loads, made.text.splitlines())
        by = {row["id"]: row for row in rows}

        # Everything that holds is here, itself or by its id, and nothing else is.
        chatter = ids(made, "chatter")
        assert all(slow.by[i]["subject"] is None and i in slow.line[:-RECENT] and slow.by[i]["text"] != "aisle" for i in chatter)
        named = {i for i in slow.line if slow.holds(i)}
        shown = set(by) | {i for row in rows for i in row.get("also", ()) if slow.holds(i)}
        assert shown == named - chatter, seed
        for i, row in by.items():
            t = slow.by[i]
            assert (row.get("value"), row.get("unit"), row.get("text", ""), row.get("witness")) == (
                t["value"],
                t["unit"],
                "" if t["kind"] == "computed" else t["text"],
                t["witness"],
            )
            for j in row.get("also", ()):
                other = slow.by[j]
                assert not slow.holds(j) or (canonical(other["value"]), other["unit"]) == (canonical(t["value"]), t["unit"])
                assert not (slow.holds(j) and slow.must(j)) or other["text"] == t["text"]

        # Both sides of every contradiction carry the same mark.
        for subject in SUBJECTS:
            for whose in ("user", "scene", "source"):
                sides = [row for row in rows if (row.get("subject"), row["authority"]) == (subject, whose) and "value" in row]
                marks = {row.get("dispute") for row in sides}
                if len({(canonical(row["value"]), row.get("unit")) for row in sides}) > 1:
                    seen["dispute"] += 1
                    assert len(marks) == 1 and None not in marks
                else:
                    assert marks <= {None}

        piles = {slow.first(i) for i in slow.line if slow.by[i]["kind"] in INTENT}
        behind = {
            slow.by[p]["subject"]
            for p in piles
            if (end := slow.last(p))
            and slow.gone(end)
            and any(not slow.gone(i) for i in slow.line if i != end and slow.by[i]["kind"] in INTENT and slow.first(i) == p)
        }
        assert set(first.get("unsettled", ())) == behind
        assert first["withheld"] == made.withheld == any(slow.gone(i) for i in slow.line)

        # Every turn is kept or accounted for, but a withdrawn one is named nowhere.
        lost = {i for reason in made.loss for i in ids(made, reason)}
        assert lost | set(by) == {i for i in slow.by if not slow.gone(i)} and not lost & set(by)
        everything = made.text + canonical(made.loss)
        assert not any(f'"{i}"' in everything for i in slow.by if slow.gone(i))
        assert not any(w in everything for w in state.withdrawn)
        assert not any(f'"{i}"' in made.text for i in slow.by if i not in slow.line)

        r.shuffle(turns)
        assert compact(seal(turns, head), state, ask, Budget(64_000, 0, 0)) == made
        room = r.randint(min(100, made.tokens), made.tokens)
        try:
            tight = compact(seal(turns, head), state, ask, Budget(room, 0, 0))
        except Refusal as refusal:
            seen["refused"] += refusal.code == "SESSION_BUDGET"
        else:
            seen["tight"] += bool(ids(tight, "over-budget"))
            assert tight.tokens <= room and all(i in tight.kept for i in by if slow.must(i))
            assert not (tight.complete and any(slow.by[i]["subject"] == "aisle.width" for i in ids(tight, "over-budget")))
        seen["unsettled"] += bool(behind)
        seen["also"] += any("also" in row for row in rows)
        seen["expired"] += bool(ids(made, "expired"))
    # Each of these has to happen, or the agreement would say nothing about it.
    assert min(seen.values()) >= 1, seen
