"""Blind review by people: what they are shown, what they may answer, and what can be counted afterwards.

A packet has rooms and no source. Which runner made which room is in a key, and the key is another file for another
person. An answer names a letter and never a runner. Nothing here collects an answer or decides who is a professional:
the ledger of consents says that, and whoever runs a study keeps it.
"""

import itertools
import re
import secrets
from collections import Counter
from collections.abc import Mapping, Sequence
from dataclasses import dataclass
from pathlib import Path
from typing import Any, Literal

from ..canonical import Json, digest_of, parse_json, sha256_hex
from ..data.candidates import Candidate, make
from ..data.schema import Sample, closed, judge
from ..errors import Refusal, need
from .metrics import family_bootstrap, share, wilson

PACKET, KEY, ANSWER, STUDY = (f"scenographist-model.review-{k}/v1" for k in ("packet", "key", "answer", "study"))
#: The room as it was. It is one of the options, so that "no edit was needed" can be said.
UNCHANGED = "unchanged"
MAX_OPTIONS = 5
#: Our own caution, no threshold of the product: one room may not carry a study.
MAX_FAMILY_SHARE = 0.25
JUDGMENTS = ("accept", "revise", "reject")
type Outcome = Literal["chosen", "tie", "reject-all", "insufficient-information"]
_REVIEWER = re.compile(r"reviewer-[a-z0-9]{2,20}")
_HEX = re.compile(r"[0-9a-f]{64}")


@dataclass(frozen=True, slots=True)
class Question:
    """One brief and what each runner proposed for it. None where a runner gave no answer."""

    sample: Sample
    picks: Mapping[str, Candidate | None]


def _token(secret: str, what: str) -> str:
    return sha256_hex(f"{secret}:{what}")[:16]


def _shown(sample: Sample, choice: Candidate) -> dict[str, Json]:
    verdict = judge(sample.task, choice)
    if verdict.after is None or not verdict.feasible:
        # A person's time is not for edits that a rule already refuses.
        raise Refusal("OPTION_REFUSED", "an option breaks a hard rule")
    number = {o.id: f"o{n}" for n, o in enumerate(sample.task.scene.objects, 1)}
    objects: list[Json] = [{**o.to_json(), "id": number[o.id], "parentId": number.get(o.parent or "")} for o in verdict.after.objects]
    return {"objects": objects, "cues": dict(sorted(verdict.cues.items()))}


def build(questions: Sequence[Question], secret: str) -> tuple[dict[str, Json], dict[str, Json]]:
    """The packet and its key. The same questions and secret give the same bytes.

    Every runner gets every place about equally often. Two runners with the same edit share one option."""
    need(bool(_HEX.fullmatch(secret)), "SECRET_REFUSED", "64 hex digits are needed")
    ids = [q.sample.id for q in questions]
    need(questions and len(set(ids)) == len(ids), "PACKET_REFUSED", "no brief, or one twice")
    places: Counter[tuple[str, int]] = Counter()
    items: list[Json] = []
    keys: dict[str, Json] = {}
    for q in sorted(questions, key=lambda q: _token(secret, q.sample.id)):
        need(UNCHANGED not in q.picks, "PACKET_REFUSED", "a runner can't be called that")
        s, options = q.sample, {make(()).id: (make(()), [UNCHANGED])}
        for runner, pick in sorted(q.picks.items()):
            if pick is not None:
                options.setdefault(pick.id, (pick, []))[1].append(runner)
        broken: list[str] = []
        if not judge(s.task, make(())).feasible:
            # A room that breaks a rule as it is can't be offered. The key says who wanted to leave it so.
            broken = [r for r in options.pop(make(()).id)[1] if r != UNCHANGED]
        need(2 <= len(options) <= MAX_OPTIONS, "PACKET_REFUSED", f"{s.id} has nothing to compare, or too much")
        token = _token(secret, s.id)

        def cost(order: Sequence[str], options: Mapping[str, tuple[Candidate, list[str]]] = options, token: str = token) -> tuple[int, str]:
            taken = sum(places[r, n] for n, i in enumerate(order) for r in options[i][1])
            return taken, _token(secret, f"{token}:{','.join(order)}")

        order = min(itertools.permutations(sorted(options)), key=cost)
        letters = dict(zip("ABCDE", order, strict=False))
        places.update((r, n) for n, i in enumerate(order) for r in options[i][1])
        scene = s.task.scene
        items.append({
            "item": token, "discipline": scene.discipline, "bounds": scene.to_json()["bounds"], "brief": s.task.brief,
            "options": {k: _shown(s, options[i][0]) for k, i in letters.items()},
        })  # fmt: skip
        keys[token] = {
            "brief": s.id, "family": s.family, "runners": {k: options[i][1] for k, i in letters.items()},
            "noAnswer": sorted(r for r, p in q.picks.items() if p is None), "leftBroken": broken,
        }  # fmt: skip
    body: dict[str, Json] = {"schema": PACKET, "outcomes": ["chosen", "tie", "reject-all", "insufficient-information"], "items": items}
    packet: dict[str, Json] = {**body, "sha256": digest_of(body)}
    key: dict[str, Json] = {"schema": KEY, "packetSha256": packet["sha256"], "items": keys}
    return packet, {**key, "sha256": digest_of(key)}


def new_secret() -> str:
    return secrets.token_hex(32)


def write(packet: Mapping[str, Json], key: Mapping[str, Json], packets: Path, keys: Path) -> None:
    """Into two places. The key never lies beside the packet, nor inside a Git checkout."""
    from ..runtime.artifacts import pretty, write_new  # noqa: PLC0415 - torch comes with it, and counting needs none

    one, two = packets.resolve(), keys.resolve()
    need(one != two and one not in two.parents and two not in one.parents, "KEY_BESIDE_PACKET", "the key belongs in another folder")
    need(not any((p / ".git").exists() for p in (two, *two.parents)), "KEY_IN_GIT", "a key does not belong in a repository")
    for where in (one, two):
        where.mkdir(parents=True, exist_ok=True)
    write_new(two / "key.json", pretty(key))
    (two / "key.json").chmod(0o600)
    write_new(one / "packet.json", pretty(packet))


@dataclass(frozen=True, slots=True)
class Consent:
    """What whoever runs the study knows about one reviewer. The reviewer is a code, never a name."""

    reviewer: str
    professional: bool
    #: An invented identity. It can never count as a person.
    synthetic: bool
    purposes: frozenset[str] = frozenset({"evaluation"})
    withdrawn: bool = False


type Ledger = Mapping[str, Consent]


@dataclass(frozen=True, slots=True)
class Answer:
    packet: str
    item: str
    reviewer: str
    outcome: Outcome
    best: tuple[str, ...]
    judgments: Mapping[str, str]
    consent: str


def read_answer(value: object) -> Answer:
    """Letters and fixed words only. There is no field for a comment, so none can end up in a report."""
    v = closed(value, ("schema", "packetSha256", "item", "reviewer", "outcome", "best", "judgments", "consentSha256"), "an answer")
    need(v["schema"] == ANSWER and isinstance(v["reviewer"], str) and _REVIEWER.fullmatch(v["reviewer"]), "ANSWER_REFUSED", "version or reviewer")
    need(all(isinstance(v[k], str) and _HEX.fullmatch(v[k]) for k in ("packetSha256", "consentSha256")), "ANSWER_REFUSED", "a digest")
    best, marks, outcome = v["best"], v["judgments"], v["outcome"]
    need(isinstance(best, list) and isinstance(marks, dict) and isinstance(v["item"], str), "ANSWER_REFUSED", "its shape")
    need(all(isinstance(b, str) for b in best) and len(set(best)) == len(best), "ANSWER_REFUSED", "a letter twice")
    need(all(m in JUDGMENTS for m in marks.values()), "ANSWER_REFUSED", "a judgment")
    kept = all(marks.get(b) in ("accept", "revise") for b in best)
    ok = {
        "chosen": len(best) == 1 and kept, "tie": len(best) >= 2 and kept,
        "reject-all": not best and bool(marks) and set(marks.values()) == {"reject"}, "insufficient-information": not best and not marks,
    }.get(outcome if isinstance(outcome, str) else "")  # fmt: skip
    need(ok, "ANSWER_REFUSED", "the outcome and the judgments disagree")
    return Answer(v["packetSha256"], v["item"], v["reviewer"], outcome, tuple(best), dict(marks), v["consentSha256"])


@dataclass(frozen=True, slots=True)
class Admitted:
    answers: tuple[Answer, ...]
    received: int
    repeated: int
    withdrawn: int


def admit(rows: Sequence[object], packet: Mapping[str, Any], ledger: Ledger) -> Admitted:
    """Counts nothing that a consent doesn't cover. Called again after a withdrawal, it gives what is left."""
    items = {i["item"]: set(i["options"]) for i in packet["items"]}
    seen: dict[tuple[str, str], Answer] = {}
    repeated = withdrawn = 0
    for row in rows:
        a = read_answer(row)
        need(a.packet == packet["sha256"] and a.item in items, "ANSWER_REFUSED", "an answer to another packet")
        need(a.outcome == "insufficient-information" or set(a.judgments) == items[a.item], "ANSWER_REFUSED", "an option was not judged")
        c = ledger.get(a.consent)
        if c is None or c.reviewer != a.reviewer or "evaluation" not in c.purposes:
            raise Refusal("NO_CONSENT", "no consent covers this answer")
        if c.withdrawn:
            withdrawn += 1
            continue
        before = seen.setdefault((a.reviewer, a.item), a)
        if before is not a:
            need(before == a, "ANSWER_CONFLICT", "one person answered one question in two ways")
            repeated += 1
    return Admitted(tuple(seen.values()), len(rows), repeated, withdrawn)


def _together(packet: Mapping[str, Any], key: Mapping[str, Any]) -> None:
    """A key opens the one packet that it was made with. With another one, letters would name the wrong runners."""
    need(digest_of({k: v for k, v in packet.items() if k != "sha256"}) == packet["sha256"], "PACKET_REFUSED", "the packet was changed")
    need(key["packetSha256"] == packet["sha256"], "KEY_REFUSED", "the key of another packet")
    need(digest_of({k: v for k, v in key.items() if k != "sha256"}) == key["sha256"], "KEY_REFUSED", "the key was changed")


@dataclass(frozen=True, slots=True)
class Reviewed:
    """Judgments of one runner on their way to the release rule, with what `study` holds against them."""

    runner: str
    briefs: frozenset[str]
    rows: tuple[dict[str, Json], ...]
    blocked: tuple[str, ...]


def reviews(packet: Mapping[str, Any], key: Mapping[str, Any], rows: Sequence[object], ledger: Ledger, runner: str) -> Reviewed:
    """What the product's `releaseGate` reads: one judgment for each brief of this runner and each person, and no more."""
    _together(packet, key)
    found = admit(rows, packet, ledger).answers
    out: list[dict[str, Json]] = []
    for a in found:
        letter = _letter(key, a, runner)
        if letter and a.judgments:
            c = ledger[a.consent]
            # Somebody who is no professional is as little evidence to the gate as an invented person.
            out.append({"synthetic": c.synthetic or not c.professional, "judgment": a.judgments[letter]})
    briefs = frozenset(key["items"][a.item]["brief"] for a in found)
    return Reviewed(runner, briefs, tuple(out), _against(Counter(key["items"][a.item]["family"] for a in found), found, ledger))


def _against(families: Counter[str], found: Sequence[Answer], ledger: Ledger) -> tuple[str, ...]:
    blocked = [] if found else ["no-answers"]
    if found and max(families.values()) / len(found) > MAX_FAMILY_SHARE:
        blocked.append("family-imbalance")
    if any(ledger[a.consent].synthetic for a in found):
        blocked.append("synthetic-reviewers")
    return tuple(blocked)


def _letter(key: Mapping[str, Any], a: Answer, runner: str) -> str | None:
    return next((k for k, who in key["items"][a.item]["runners"].items() if runner in who), None)


def _interval(marked: Sequence[tuple[str, float]]) -> tuple[float, float] | None:
    """Of a share, with whole families drawn. Many people on one room are not many rooms. Where every family says the
    same, drawing shows no spread, so the families are counted as single trials."""
    found = family_bootstrap(marked)
    if found is None or found[1] < found[2]:
        return None if found is None else found[1:]
    families = len({f for f, _ in marked})
    return wilson(round(found[0] * families), families)


def study(packet: Mapping[str, Any], key: Mapping[str, Any], rows: Sequence[object], ledger: Ledger, runner: str) -> dict[str, Json]:
    """What people said about one runner, family by family. It has no verdict: that is for `product_report`."""
    _together(packet, key)
    found = admit(rows, packet, ledger)
    outcomes, families, first = Counter(a.outcome for a in found.answers), Counter[str](), 0
    marks: Counter[str] = Counter()
    wins: list[tuple[str, float]] = []
    accepted: dict[str, list[bool]] = {}
    for a in found.answers:
        family, letter = key["items"][a.item]["family"], _letter(key, a, runner)
        families[family] += 1
        first += "A" in a.best
        if letter and a.judgments:
            marks[a.judgments[letter]] += 1
            accepted.setdefault(family, []).append(a.judgments[letter] == "accept")
            wins.append((family, (letter in a.best) / max(1, len(a.best))))
    judged, total = sum(marks.values()), sum(families.values())
    marked, win = [(f, float(v)) for f, own in accepted.items() for v in own], family_bootstrap(wins)
    largest = max(families.values(), default=0) / total if total else None
    interval = _interval(marked)
    items = key["items"].values()
    return {
        "schema": STUDY, "packetSha256": packet["sha256"], "runner": runner, "blocked": [*_against(families, found.answers, ledger)],
        "answers": {"received": found.received, "counted": total, "repeated": found.repeated, "withdrawn": found.withdrawn},
        "reviewers": len({a.reviewer for a in found.answers}), "items": len({a.item for a in found.answers}),
        # Briefs where nobody could judge this runner. An accept rate says nothing about them.
        "notShown": {"noAnswer": sum(runner in i["noAnswer"] for i in items), "leftBroken": sum(runner in i["leftBroken"] for i in items)},
        "outcomes": {o: outcomes[o] for o in packet["outcomes"]},
        # `revise` on a chosen option is "good, but it needs edits".
        "judgments": {j: marks[j] for j in JUDGMENTS}, "judged": judged, "accepted": share([v for f in accepted.values() for v in f]),
        "accepted95": None if interval is None else [*interval],
        "bestShare": None if win is None else {"mean": win[0], "low95": win[1], "high95": win[2]},
        "families": {f: {"answers": n, "accepted": sum(accepted.get(f, ())), "judged": len(accepted.get(f, ()))}
                     for f, n in sorted(families.items())},
        "largestFamilyShare": largest, "firstPlaceChosen": first,
    }  # fmt: skip


def read_file(path: Path) -> dict[str, Any]:
    value = parse_json(path.read_bytes(), 32 * 1024 * 1024)
    if not isinstance(value, dict) or value.get("schema") not in (PACKET, KEY):
        raise Refusal("PACKET_REFUSED", "neither a packet nor a key")
    need(digest_of({k: v for k, v in value.items() if k != "sha256"}) == value.get("sha256"), "PACKET_REFUSED", "it was changed")
    return value
