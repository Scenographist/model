"""Made-up conversations with a known truth, for `docs/ml/session-context.md`.

The assistant here is the worst one possible: it repeats all that it was shown.
Each fact is a word of its own, so it can be found again in any later text.
Nothing here is a real conversation, and nothing measures what a model answers.
"""

import copy
import random
import re
from collections.abc import Sequence
from dataclasses import dataclass, field
from typing import Any

from scenographist_ml.canonical import canonical, digest_of
from scenographist_ml.context.session_compaction import Budget, Compacted, Scene, compact, estimate, read_session

NOW = 1_000_000
BUDGET = Budget(total=16_000, output=2_000, tools=2_000, history=1_200)
MARK = re.compile(r"mk\d+x\d+")
FILLER = (
    "the wagon tracks upstage while the crew clears the wing and the lamp above the portal warms the wall behind the door "
    "so the entrance reads from the last row and the change stays inside the music"
).split()


@dataclass
class Talk:
    """What the product would hold: the session, the holds and the sources that are allowed now."""

    seed: int
    session: str = "session-1"
    rng: random.Random = field(init=False)
    revision: int = 1
    marks: int = 0
    turns: list[dict[str, Any]] = field(default_factory=list)
    holds: list[dict[str, Any]] = field(default_factory=list)
    witnesses: list[dict[str, Any]] = field(default_factory=list)
    objects: list[dict[str, Any]] = field(default_factory=list)
    gone: set[str] = field(default_factory=set)
    """Facts that may never be shown again."""
    scene_mark: str = ""
    last: Compacted | None = None

    def __post_init__(self) -> None:
        self.rng = random.Random(self.seed)  # noqa: S311 - a repeatable fixture
        self.objects = [{"id": f"o{i}", "name": f"Object {i}", "state": "current", "replacedBy": None} for i in range(6)]
        self.scene_mark = self.mark()

    def mark(self) -> str:
        self.marks += 1
        return f"mk{self.seed}x{self.marks}" if self.session == "session-1" else f"mk{self.seed}x9{self.marks}"

    def words(self, n: int) -> str:
        return " ".join(self.rng.choice(FILLER) for _ in range(n))

    def scene(self) -> Scene:
        return Scene("scene-1", self.revision, f"{self.revision:064x}")

    def say(self, role: str, text: str, *, rests: Sequence[str] = (), refs: Sequence[str] = (), event: Any = None) -> int:
        seq = len(self.turns) + 1
        revision = self.revision if role == "assistant" else None
        self.turns.append({"seq": seq, "role": role, "text": text, "refs": list(refs), "event": event, "revision": revision, "rests": list(rests)})
        return seq

    def raw(self, question: str, refs: Sequence[str] = ()) -> bytes:
        scene = self.scene()
        body: dict[str, Any] = {
            "schema": "sceno.model.session-projection/v1", "projectId": "project-1", "sessionId": self.session, "generation": 0,
            "clearedThrough": 0, "epoch": 4, "issuedAt": NOW, "expiresAt": NOW + 30_000,
            "scene": {"id": scene.id, "revision": scene.revision, "sha256": scene.sha256},
            "question": question, "refs": list(refs), "turns": self.turns, "holds": self.holds, "witnesses": self.witnesses, "objects": self.objects,
        }  # fmt: skip
        return canonical({**body, "digest": digest_of(body)}).encode()

    def ask(self, question: str, refs: Sequence[str] = ()) -> Compacted:
        p = read_session(self.raw(question, refs), project="project-1", session=self.session, epoch=4, scene=self.scene(), now_ms=NOW)
        return compact(p, BUDGET, now_ms=lambda: NOW, check=lambda _: None)

    # What a person or the product does between two questions.

    def constrain(self, seq: int, mark: str, rests: Sequence[str] = (), replaces: dict[str, Any] | None = None) -> None:
        new = {
            "id": f"h{len(self.holds) + 1}", "kind": self.rng.choice(["decision", "venue-constraint", "safety", "exclusion"]),
            "topic": f"topic {len(self.holds)}", "text": f"Keep {mark}", "objectId": None, "seq": seq, "supersededBy": None, "rests": list(rests),
        }  # fmt: skip
        if replaces is not None:
            replaces["supersededBy"] = new["id"]
            self.gone |= set(MARK.findall(replaces["text"]))
        self.holds.append(new)

    def source(self, dispute: str | None = None) -> dict[str, Any]:
        n = self.marks + 1
        w = {
            "id": f"w{n}", "source": f"plan-{n}.pdf", "revision": "1", "sha256": f"{n:064x}", "text": f"The plan says {self.mark()}",
            "status": "disputed" if dispute else self.rng.choice(["confirmed", "unconfirmed"]),
            "measurement": {"value": n / 4, "unit": "ft", "basis": self.rng.choice(["stated", "calibrated", "estimated"])},
            "dispute": dispute, "expiresAt": NOW + 60_000,
        }  # fmt: skip
        self.witnesses.append(w)
        return w

    def withdraw(self) -> None:
        free = [w for w in self.witnesses if w["dispute"] is None]
        if not free:
            return
        w = self.rng.choice(free)
        self.witnesses.remove(w)
        self.gone |= set(MARK.findall(w["text"]))
        # A decision that was taken from it can't be shown either.
        for h in self.holds:
            if w["id"] in h["rests"]:
                self.gone |= set(MARK.findall(h["text"]))

    def edit(self) -> None:
        self.gone.add(self.scene_mark)
        self.revision += 1
        self.scene_mark = self.mark()
        if self.rng.random() < 0.5 and any(o["state"] == "current" for o in self.objects):
            old = self.rng.choice([o for o in self.objects if o["state"] == "current"])
            new = {"id": f"o{len(self.objects)}", "name": f"Object {len(self.objects)}", "state": "current", "replacedBy": None}
            old |= {"state": "deleted", "replacedBy": new["id"]}
            self.objects.append(new)

    def active(self) -> list[dict[str, Any]]:
        known = {w["id"] for w in self.witnesses}
        return [h for h in self.holds if h["supersededBy"] is None and all(r in known for r in h["rests"])]

    def step(self, ask_back: bool = False) -> None:
        """A person says something, and the assistant answers from what the compactor gives it."""
        act = self.rng.choice(["talk", "talk", "constrain", "from-source", "correct", "source", "dispute", "withdraw", "edit"])
        text, mark = self.words(self.rng.randint(8, 25)), None
        refs = [self.rng.choice(self.objects)["id"]]
        if act in ("constrain", "from-source") or (act == "correct" and self.active()):
            mark = self.mark()
            text = f"{text}. Please keep {mark}."
        elif act == "source":
            self.source()
        elif act == "dispute":
            group = f"d{len(self.witnesses)}"
            self.source(group)
            self.source(group)
        elif act == "withdraw":
            self.withdraw()
        elif act == "edit":
            self.edit()
        origin = [self.source()["id"]] if act == "from-source" else []
        got = self.ask(text, refs)
        self.last = got
        seq = self.say("user", text, refs=refs, rests=origin)
        if mark is not None:
            self.constrain(seq, mark, origin, self.rng.choice(self.active()) if act == "correct" else None)
        seen = " ".join(dict.fromkeys(MARK.findall(got.data)))
        answer = f"{self.words(self.rng.randint(30, 70))} {self.scene_mark} {seen}"
        event = {"kind": "question", "id": None, "outcome": None} if ask_back else None
        self.say("assistant", answer, rests=[*got.rests, f"turn:{seq}"], refs=refs, event=event)

    def fork(self) -> "Talk":
        child = copy.deepcopy(self)
        child.session = "session-2"
        return child


@dataclass(frozen=True)
class Result:
    tokens: int
    forbidden: int
    """Facts in it that may not be shown any more."""
    lost: int
    """Constraints in force that aren't in it."""
    question_lost: bool
    one_sided: int


def judge(talk: Talk, data: str, tokens: int, foreign: frozenset[str] = frozenset()) -> Result:
    found = set(MARK.findall(data))
    must = {m for h in talk.active() for m in MARK.findall(h["text"])}
    groups: dict[str, list[bool]] = {}
    for w in talk.witnesses:
        if w["dispute"]:
            groups.setdefault(w["dispute"], []).append(MARK.findall(w["text"])[0] in found)
    last = talk.turns[-1]
    asked = bool(last["event"] and last["event"]["kind"] == "question")
    return Result(
        tokens,
        len(found & (talk.gone | foreign)),
        len(must - found),
        asked and '"kind":"question"' not in data,
        sum(any(g) and not all(g) for g in groups.values()),
    )


def full_replay(talk: Talk, question: str) -> str:
    """Everything that was said, and everything that may be used now."""
    turns = [{k: t[k] for k in ("role", "text", "refs", "event")} for t in talk.turns]
    holds = [{k: h[k] for k in ("id", "kind", "topic", "text", "objectId")} for h in talk.active()]
    return canonical({"question": question, "turns": turns, "holds": holds, "evidence": talk.witnesses, "objects": talk.objects})


def run(seed: int, turns: int) -> tuple[Talk, dict[str, Result]]:
    """`turns` questions with their answers. The last answer asks something back in every second conversation."""
    talk = Talk(seed)
    for n in range(turns):
        talk.step(ask_back=n == turns - 1 and seed % 2 == 0)
    question = f"What about {talk.words(6)}?"
    got = talk.ask(question, [talk.objects[0]["id"]])
    replay, bare = full_replay(talk, question), canonical({"question": question, "evidence": talk.witnesses})
    return talk, {
        "full-replay": judge(talk, replay, estimate(replay)),
        "structured": judge(talk, got.data, got.tokens),
        "no-history": judge(talk, bare, estimate(bare)),
    }
