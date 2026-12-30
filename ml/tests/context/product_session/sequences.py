"""Made-up conversations with a known truth, for `docs/ml/product-session.md`.

The documents have the form that the product gives them (`shared/session-context.ts`
of Scenographist/scenographist#1630). `documents` below repeats that in a few lines;
`product-example.v1.json` came out of the product itself.

The assistant is the worst one possible: it repeats all that it was shown. Each
fact is a word of its own, so it can be found again in any later text. Nothing
here is a real conversation, and nothing measures what a model answers.
"""

import copy
import json
import random
import re
from collections.abc import Mapping, Sequence
from dataclasses import dataclass, field
from typing import Any

from scenographist_ml.canonical import sha256_hex
from scenographist_ml.context.product_session import FORMAT, PARTS, Compacted, Manifest, Scope, compact, estimate

HISTORY = 1_200
MARK = re.compile(r"mk\d+x\d+")
FILLER = (
    "the wagon tracks upstage while the crew clears the wing and the lamp above the portal warms the wall behind the door "
    "so the entrance reads from the last row and the change stays inside the music"
).split()


def line(part: str, name: str, id_: str, trust: str, /, **value: Any) -> dict[str, Any]:
    text = json.dumps({"id": id_, "trust": trust, **value}, ensure_ascii=False, separators=(",", ":"))
    return {"part": part, "kind": name, "id": id_, "trust": trust, "text": text}


def documents(lines: Sequence[dict[str, Any]], session: str = "session-1", budget: int = 100_000) -> tuple[list[dict[str, str]], dict[str, Any]]:
    out, items, sums, tokens = [], [], [], 0
    for part in PARTS:
        here = [x for x in lines if x["part"] == part]
        if not here:
            continue
        text = "".join(f"{x['text']}\n" for x in here)
        kind = {"rules": "instruction", "turns": "transcript"}.get(part, "catalogue")
        out.append({"ref": f"session-{part}", "part": part, "kind": kind, "mediaType": "text/plain", "text": text})
        sums.append({"part": part, "tokens": estimate(text), "sha256": sha256_hex(text)})
        tokens += estimate(text)
        items += [
            {**{k: v for k, v in x.items() if k != "text"}, "tokens": estimate(x["text"] + "\n"), "sha256": sha256_hex(x["text"])} for x in here
        ]
    return out, {
        "format": FORMAT, "sessionId": session, "projectId": "project-1", "sceneId": "scene-1", "generation": 0, "clearedThrough": 0,
        "counter": {"id": "bytes-3", "exact": False}, "budget": {"maxInputTokens": budget, "maxOutputTokens": 2_000, "maxToolCalls": 0},
        "tokens": tokens, "documents": sums, "items": items, "leftOut": [], "contradictions": [],
    }  # fmt: skip


@dataclass
class Talk:
    """What the product would hold: the session, the accepted memory, the pins and the sources that are allowed now."""

    seed: int
    session: str = "session-1"
    rng: random.Random = field(init=False)
    inherited: tuple[Scope, ...] = ()
    revision: int = 1
    marks: int = 0
    turns: list[dict[str, Any]] = field(default_factory=list)
    earlier: dict[str, Manifest | None] = field(default_factory=dict)
    memory: list[dict[str, Any]] = field(default_factory=list)
    pins: list[dict[str, Any]] = field(default_factory=list)
    locks: list[dict[str, Any]] = field(default_factory=list)
    evidence: list[dict[str, Any]] = field(default_factory=list)
    origin: dict[tuple[str, str], str | None] = field(default_factory=dict)
    corrected: set[str] = field(default_factory=set)
    withdrawn: set[str] = field(default_factory=set)
    """Facts of sources that may not be used. They may be nowhere."""
    outdated: set[str] = field(default_factory=set)
    """Facts that were corrected, or belong to an older scene. Only a person's own pin or memory may still have them."""
    allowed: set[tuple[str, str]] = field(default_factory=set)
    behind: dict[str, set[str]] = field(default_factory=dict)
    """For each line that was ever shown, the facts of the sources behind it. Written down when it happens, from what was shown."""
    scene_mark: str = ""

    def __post_init__(self) -> None:
        self.rng = random.Random(self.seed)  # noqa: S311 - a repeatable fixture
        self.scene_mark = self.mark()

    def mark(self) -> str:
        self.marks += 1
        return f"mk{self.seed}x{'' if self.session == 'session-1' else 9}{self.marks}"

    def words(self, n: int) -> str:
        return " ".join(self.rng.choice(FILLER) for _ in range(n))

    def lines(self, turns: Sequence[dict[str, Any]], evidence: Sequence[dict[str, Any]]) -> list[dict[str, Any]]:
        scene = {"ref": {"kind": "scene", "id": "scene-1"}, "state": "current", "revision": self.revision, "facts": {"title": self.scene_mark}}
        return [
            {"part": "rules", "kind": "rules", "id": "rules-1", "trust": "rules", "text": "Rules\nof two lines"},
            *self.memory, *self.pins, *self.locks, *turns,
            line("references", "scene", "scene-1", "computed", **scene),
            *evidence,
            line("budget", "budget", "budget", "computed", turnsAnswered=len(self.turns)),
        ]  # fmt: skip

    def message(self, role: str, text: str, *, refs: Sequence[str] = (), event: Any = None) -> dict[str, Any]:
        seq = len(self.turns) + 1
        trust = "person" if role == "user" else "record" if event else "model"
        named = [{"kind": "object", "id": r, "sceneId": "scene-1"} for r in refs]
        return line("turns", "message", f"{self.session}-m{seq}", trust, seq=seq, role=role, text=text, refs=named, event=event)

    def say(self, role: str, text: str, gave: Manifest | None = None, *, refs: Sequence[str] = (), event: Any = None) -> str:
        m = self.message(role, text, refs=refs, event=event)
        self.turns.append(m)
        self.earlier[m["id"]] = gave
        return str(m["id"])

    def scope(self) -> Scope:
        return Scope("project-1", self.session, 0)

    def ask(self, question: str, refs: Sequence[str] = (), **over: Any) -> Compacted:
        # Knowledge gives only some of its sources for a question.
        some = random.Random(len(self.turns)).sample(self.evidence, min(4, len(self.evidence)))  # noqa: S311
        docs, manifest = documents(self.lines([*self.turns, self.message("user", question, refs=refs)], some), self.session)
        given: dict[str, Any] = {
            "scope": self.scope(), "history": HISTORY, "allowed": self.allowed.intersection, "origin": self.origin, "corrected": self.corrected,
            "inherited": self.inherited,
        }  # fmt: skip
        return compact(docs, manifest, self.earlier, **(given | over))

    # What a person or the product does between two questions.

    def remember(self, mark: str, message: str | None) -> str:
        id_ = f"mem-{self.marks}"
        kind = self.rng.choice(["decision", "venue-constraint", "safety", "exclusion"])
        self.memory.append(line("memory", kind, id_, "person", kind=kind, topic=f"topic {id_}", text=f"Keep {mark}"))
        self.origin["memory", id_] = message
        self.behind[id_] = self.behind.get(message or "", set())
        return id_

    def pin(self, text: str, message: str | None) -> None:
        id_ = f"pin-{len(self.turns)}"
        self.pins.append(line("pins", "pin", id_, "person", text=text, message=message))
        self.origin["pins", id_] = message
        self.behind[id_] = self.behind.get(message or "", set())

    def forget(self) -> None:
        """A person takes a memory back or corrects it."""
        old = self.rng.choice(self.memory)
        self.memory.remove(old)
        elsewhere = set(MARK.findall("".join(x["text"] for x in (*self.memory, *self.evidence)))) | {self.scene_mark}
        self.outdated |= set(MARK.findall(old["text"])) - elsewhere
        if (message := self.origin["memory", old["id"]]) is not None:
            self.corrected.add(message)

    def source(self) -> str:
        mark = self.mark()
        text = f"The plan says {mark}"
        new = line("evidence", "knowledge", f"k-{mark}", "source", revision="1", sha256=sha256_hex(text), text=text)
        self.evidence.append(new)
        self.allowed.add((new["id"], sha256_hex(new["text"])))
        return mark

    def withdraw(self) -> None:
        old = self.rng.choice(self.evidence)
        self.evidence.remove(old)
        self.allowed.remove((old["id"], sha256_hex(old["text"])))
        self.withdrawn |= set(MARK.findall(old["text"]))

    def edit(self) -> None:
        self.outdated.add(self.scene_mark)
        self.revision += 1
        self.scene_mark = self.mark()

    def step(self, ask_back: bool = False) -> None:
        """A person says something, and the assistant answers from what it is given."""
        act = self.rng.choice(["talk", "talk", "remember", "correct", "source", "source", "withdraw", "edit", "lock", "pin", "unpin", "accept"])
        text, mark, refs = self.words(self.rng.randint(8, 25)), None, [f"o{self.rng.randrange(6)}"]
        if act == "correct" and self.memory:
            self.forget()
        if act in ("remember", "correct"):
            mark = self.mark()
            text = f"{text}. Please keep {mark}."
        elif act == "source":
            self.source()
        elif act == "withdraw" and self.evidence:
            self.withdraw()
        elif act == "edit":
            self.edit()
        elif act == "lock":
            id_ = f"lock-{self.mark()}"
            self.locks.append(line("ledger", "lock", id_, "record", kind="lock", sceneId="scene-1", objectId=refs[0], locked=True))
        got = self.ask(text, refs)
        asked = self.say("user", text, refs=refs)
        if mark is not None:
            self.remember(mark, asked)
        seen = " ".join(dict.fromkeys(MARK.findall("".join(d["text"] for d in got.documents))))
        event = {"kind": "question"} if ask_back else None
        shown = [json.loads(x) for d in got.documents if d["part"] != "rules" for x in d["text"][:-1].split("\n")]
        sources = {m for x in shown if "sha256" in x for m in MARK.findall(x["text"])} | {m for x in shown for m in self.behind.get(x["id"], ())}
        answer = self.say("assistant", f"{self.words(self.rng.randint(30, 70))} {seen}", got.manifest, refs=refs, event=event)
        self.behind[answer] = sources
        if act == "pin":
            self.pin(f"Pinned {seen}", answer)
        elif act == "unpin" and self.pins:
            self.pins.remove(self.rng.choice(self.pins))
        elif act == "accept" and seen:
            # The assistant proposes to remember something that it read, and the person accepts it.
            self.marks += 1
            self.remember(self.rng.choice(seen.split()), answer)

    def fork(self) -> "Talk":
        child = copy.deepcopy(self)
        child.session = "session-2"
        child.inherited = (*self.inherited, self.scope())
        return child


@dataclass(frozen=True)
class Result:
    tokens: int
    forbidden: int
    """Facts in it that may not be shown any more."""
    protected_lost: int
    """Lines of memory, pins, ledger and the question that are neither there word for word nor replaced for a good reason."""
    question_lost: bool


def judge(talk: Talk, docs: Sequence[Mapping[str, str]], foreign: frozenset[str] = frozenset()) -> Result:
    text = "".join(d["text"] for d in docs)
    kept = "".join(d["text"] for d in docs if d["part"] in ("memory", "pins"))
    rest = "".join(d["text"] for d in docs if d["part"] not in ("memory", "pins"))
    found, found_kept = set(MARK.findall(rest)), set(MARK.findall(kept))
    # What a person still has pinned, or what is locked, may be repeated by an answer.
    outdated = talk.outdated - set(MARK.findall("".join(x["text"] for x in (*talk.memory, *talk.pins, *talk.locks))))
    lines = set(text.split("\n"))

    must = [x["text"] for x in (*talk.memory, *talk.pins, *talk.locks) if x["part"] == "ledger" or not talk.behind[x["id"]] & talk.withdrawn]
    asked = talk.turns[-1] if json.loads(talk.turns[-1]["text"])["event"] else None
    return Result(
        estimate(text),
        len(found & (talk.withdrawn | outdated | foreign)) + len(found_kept & (talk.withdrawn | foreign)),
        sum(m not in lines for m in must),
        asked is not None and f'"id":"{asked["id"]}"' not in text,
    )


def run(seed: int, turns: int) -> tuple[Talk, dict[str, Result]]:
    """`turns` questions with their answers. The last answer asks something back in every second conversation."""
    talk = Talk(seed)
    for n in range(turns):
        talk.step(ask_back=n == turns - 1 and seed % 2 == 0)
    question = f"What about {talk.words(6)}?"
    got = talk.ask(question, ["o0"])
    last = talk.message("user", question, refs=["o0"])
    replay, _ = documents(talk.lines([*talk.turns, last], talk.evidence))
    bare, _ = documents([x for x in talk.lines([last], talk.evidence) if x["part"] not in ("memory", "pins", "ledger")])
    return talk, {"full-replay": judge(talk, replay), "structured": judge(talk, got.documents), "no-history": judge(talk, bare)}
