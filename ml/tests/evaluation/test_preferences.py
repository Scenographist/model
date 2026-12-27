import json
import random
from collections import Counter
from dataclasses import fields, replace
from pathlib import Path
from typing import Any

import pytest

from scenographist_ml.canonical import digest_of
from scenographist_ml.data.candidates import make
from scenographist_ml.data.schema import Task, judge
from scenographist_ml.errors import Refusal
from scenographist_ml.evaluation.metrics import wilson
from scenographist_ml.evaluation.preferences import UNCHANGED, Question, _interval, admit, build, new_secret, read_file, reviews, study, write
from scenographist_ml.evaluation.review import RULES, choice, invented, pairs, questions
from scenographist_ml.planner.score import WISHES

SECRET = "5e" * 32
FOUND = pairs()
ASKED = questions(FOUND)
PACKET: Any
KEY: Any
PACKET, KEY = build(ASKED, SECRET)
ROWS, LEDGER = invented(PACKET, 3)


def real(**changes: Any) -> dict[str, Any]:
    """The same answers, with consents as a real study would keep them."""
    return {k: replace(c, professional=True, synthetic=False, **changes) for k, c in LEDGER.items()}


def test_the_same_questions_and_secret_give_the_same_bytes() -> None:
    assert build(list(reversed(ASKED)), SECRET) == (PACKET, KEY)
    other: Any = build(ASKED, new_secret())
    assert other[0]["sha256"] != PACKET["sha256"]
    assert {i["item"] for i in other[0]["items"]}.isdisjoint(i["item"] for i in PACKET["items"])


def test_a_packet_says_nothing_about_who_made_a_room() -> None:
    text = json.dumps(PACKET)
    hidden = [WISHES, RULES, UNCHANGED, SECRET, "runner", "family", "cand-", "score", "revision"]
    hidden += [q.sample.id for q in ASKED] + [q.sample.family for q in ASKED]
    assert [h for h in hidden if h in text] == []
    # An id that a runner gave could name it, so everything is numbered again.
    shown = {o["id"] for i in PACKET["items"] for p in i["options"].values() for o in p["objects"]}
    assert shown == {f"o{n + 1}" for n in range(len(shown))}


def test_every_runner_gets_every_place_about_equally_often() -> None:
    places = Counter((r, k) for i in KEY["items"].values() for k, who in i["runners"].items() for r in who)
    for runner in (WISHES, RULES):
        counts = [places[runner, k] for k in "AB"]
        assert min(counts) > 0.3 * sum(counts)


def test_the_room_as_it_is_is_an_option_unless_it_breaks_a_rule() -> None:
    for q in ASKED:
        token = next(k for k, v in KEY["items"].items() if v["brief"] == q.sample.id)
        runners = KEY["items"][token]["runners"].values()
        assert any(UNCHANGED in who for who in runners) is judge(q.sample.task, make(())).feasible


def test_an_edit_that_breaks_a_rule_is_never_shown() -> None:
    sample, bad = next((s, c) for s, _ in FOUND for c in s.task.candidates if not judge(s.task, c).feasible)
    with pytest.raises(Refusal, match="hard rule"):
        build([Question(sample, {"a": bad, "b": choice(sample, WISHES)})], SECRET)


def test_a_missing_answer_is_in_the_key_and_not_in_the_packet() -> None:
    q = next(q for q in ASKED if judge(q.sample.task, make(())).feasible)
    key: Any = build([Question(q.sample, {**q.picks, "silent": None})], SECRET)[1]
    (item,) = key["items"].values()
    assert item["noAnswer"] == ["silent"]


def test_a_key_is_kept_apart(tmp_path: Path) -> None:
    write(PACKET, KEY, tmp_path / "packets", tmp_path / "keys")
    assert read_file(tmp_path / "packets/packet.json") == PACKET
    assert read_file(tmp_path / "keys/key.json") == KEY
    assert (tmp_path / "keys/key.json").stat().st_mode & 0o077 == 0
    for where in ("packets", "packets/keys"):
        with pytest.raises(Refusal, match="another folder"):
            write(PACKET, KEY, tmp_path / "packets", tmp_path / where)
    (tmp_path / "repo/.git").mkdir(parents=True)
    with pytest.raises(Refusal, match="repository"):
        write(PACKET, KEY, tmp_path / "p2", tmp_path / "repo/keys")
    text = (tmp_path / "packets/packet.json").read_text().replace('"stage"', '"film"')
    (tmp_path / "packets/changed.json").write_text(text)
    with pytest.raises(Refusal, match="changed"):
        read_file(tmp_path / "packets/changed.json")


def by_hand(rows: list[dict[str, Any]], runner: str) -> tuple[Counter[str], Counter[str]]:
    outcomes, marks = Counter[str](), Counter[str]()
    for r in rows:
        outcomes[r["outcome"]] += 1
        for letter, who in KEY["items"][r["item"]]["runners"].items():
            if runner in who and r["judgments"]:
                marks[r["judgments"][letter]] += 1
    return outcomes, marks


def test_the_counts_are_those_counted_by_hand() -> None:
    out: Any = study(PACKET, KEY, ROWS, LEDGER, WISHES)
    outcomes, marks = by_hand(ROWS, WISHES)
    assert set(outcomes) == set(out["outcomes"]) == {"chosen", "tie", "reject-all", "insufficient-information"}
    assert out["outcomes"] == dict(outcomes)
    assert out["judgments"] == dict(marks)
    assert out["accepted"] == marks["accept"] / marks.total()
    assert sum(f["answers"] for f in out["families"].values()) == len(ROWS)
    assert out["blocked"] == ["synthetic-reviewers"]
    assert study(PACKET, KEY, ROWS, real(), WISHES)["blocked"] == []


def test_a_withdrawal_takes_every_answer_of_that_person_away() -> None:
    ledger = real()
    gone = next(iter(ledger))
    ledger[gone] = replace(ledger[gone], withdrawn=True)
    left = [r for r in ROWS if r["consentSha256"] != gone]
    before: Any = study(PACKET, KEY, ROWS, real(), WISHES)
    after: Any = study(PACKET, KEY, ROWS, ledger, WISHES)
    assert after["answers"] == {"received": len(ROWS), "counted": len(left), "repeated": 0, "withdrawn": len(ROWS) - len(left)}
    assert after["judgments"] == dict(by_hand(left, WISHES)[1]) != before["judgments"]
    assert len(reviews(PACKET, KEY, ROWS, ledger, WISHES).rows) == after["judged"] < before["judged"]


def test_the_same_answer_twice_counts_once_and_two_different_ones_not_at_all() -> None:
    ledger = real()
    assert admit([*ROWS, *ROWS], PACKET, ledger).repeated == len(ROWS)
    assert study(PACKET, KEY, [*ROWS, ROWS[0]], ledger, WISHES)["judgments"] == study(PACKET, KEY, ROWS, ledger, WISHES)["judgments"]
    judged = next(r for r in ROWS if r["judgments"])
    with pytest.raises(Refusal, match="two ways"):
        admit([judged, {**judged, "outcome": "insufficient-information", "best": [], "judgments": {}}], PACKET, ledger)


def test_leaving_a_broken_room_as_it_is_is_counted() -> None:
    fine = {s.id: [c for c in s.task.candidates if judge(s.task, c).feasible] for s, _ in FOUND}
    sample = next(s for s, _ in FOUND if not judge(s.task, make(())).feasible and len(fine[s.id]) > 1)
    one, two = fine[sample.id][:2]
    packet, key = build([Question(sample, {"a": one, "b": two, "idle": make(())})], SECRET)
    out: Any = study(packet, key, [], {}, "idle")
    assert out["notShown"] == {"noAnswer": 0, "leftBroken": 1}


def test_many_people_on_one_room_are_not_many_rooms() -> None:
    """Ten people who agree on every room. The interval has to hold the true share about 95 times in 100."""
    held = narrow = 0
    for n in range(100):
        r = random.Random(n)  # noqa: S311 - not for secrets
        marked = [(f"f{f}", float(yes)) for f in range(30) for yes in [r.random() < 0.6] * 10]
        low, high = _interval(marked) or (0, 0)
        held += low <= 0.6 <= high
        few = wilson(sum(int(v) for _, v in marked), 300) or (0, 0)
        narrow += few[0] <= 0.6 <= few[1]
    assert held >= 90
    assert narrow < 60
    assert _interval([(f"f{f}", 1.0) for f in range(10)]) == wilson(10, 10)
    assert _interval([("f", 1.0)] * 50) is None


def test_nothing_counts_without_a_consent_for_this_purpose() -> None:
    for ledger in ({}, real(purposes=frozenset({"training"})), real(reviewer="reviewer-other")):
        with pytest.raises(Refusal, match="no consent"):
            admit(ROWS, PACKET, ledger)


def test_someone_who_is_no_professional_is_no_evidence_to_the_product() -> None:
    assert all(r["synthetic"] for r in reviews(PACKET, KEY, ROWS, LEDGER, WISHES).rows)
    amateurs = {k: replace(c, professional=False) for k, c in real().items()}
    assert all(r["synthetic"] for r in reviews(PACKET, KEY, ROWS, amateurs, WISHES).rows)
    assert not any(r["synthetic"] for r in reviews(PACKET, KEY, ROWS, real(), WISHES).rows)


def test_one_room_may_not_carry_a_study() -> None:
    item = PACKET["items"][0]["item"]
    out: Any = study(PACKET, KEY, [r for r in ROWS if r["item"] == item], real(), WISHES)
    assert out["blocked"] == ["family-imbalance"]
    assert out["largestFamilyShare"] == 1
    assert study(PACKET, KEY, [], real(), WISHES)["blocked"] == ["no-answers"]


def _first(**changes: Any) -> dict[str, Any]:
    return {**next(r for r in ROWS if r["outcome"] == "chosen"), **changes}


@pytest.mark.parametrize(
    "row",
    [
        _first(schema="x"), _first(reviewer="A. Person"), _first(outcome="tie"), _first(outcome="reject-all"), _first(best=[]), _first(best=["Z"]),
        _first(judgments={"A": "fine"}), _first(judgments={}), _first(comment="I know this designer"), _first(outcome=["chosen"]),
        _first(packetSha256="0" * 64), _first(item="0" * 16), _first(judgments={_first()["best"][0]: "accept"}), _first(consentSha256=3),
    ],
)  # fmt: skip
def test_a_wrong_answer_is_refused(row: dict[str, Any]) -> None:
    with pytest.raises(Refusal):
        admit([row], PACKET, real())


def test_a_key_or_packet_of_something_else_is_refused() -> None:
    # Half of the questions under the same secret: the tokens fit, the letters need not.
    half: Any = build(ASKED[::2], SECRET)[0]
    rows, ledger = invented(half, 2)
    for call in (study, reviews):
        with pytest.raises(Refusal, match="another packet"):
            call(half, KEY, rows, ledger, WISHES)
        with pytest.raises(Refusal, match="key was changed"):
            call(PACKET, {**KEY, "items": dict(list(KEY["items"].items())[1:])}, [], LEDGER, WISHES)
    changed = {**PACKET, "items": PACKET["items"][1:]}
    for packet, key in ((PACKET, {**KEY, "packetSha256": "0" * 64}), (changed, KEY)):
        with pytest.raises(Refusal):
            study(packet, key, [], real(), WISHES)


def test_a_scorer_can_not_see_a_key_or_a_judgment() -> None:
    names = {f.name for f in fields(Task)}
    assert names.isdisjoint({"labels", "reviews", "judgments", "key", "runner"})
    seen: list[str] = []

    def spy(task: Task, candidates: Any) -> list[float]:
        seen.append(repr(task) + repr(candidates))
        return [0.0 for _ in candidates]

    from scenographist_ml.planner.baseline import plan, revision_of  # noqa: PLC0415

    for q in ASKED:
        plan(q.sample.task, revision_of(q.sample.task), spy, "spy")
    private = [SECRET, str(KEY["sha256"]), *KEY["items"], *LEDGER]
    assert seen
    assert not any(p in text for p in private for text in seen)


def test_packets_grow_in_a_straight_line(monkeypatch: pytest.MonkeyPatch) -> None:
    from scenographist_ml.evaluation import review  # noqa: PLC0415

    monkeypatch.setattr(review, "pairs", lambda _: FOUND)
    out: Any = review.times((5, 20), 2)
    a, b = out["sizes"]
    assert (a["briefs"], b["briefs"], b["answers"]) == (5, 20, 40)
    assert b["build"]["peakBytes"] < 8 * a["build"]["peakBytes"]


def test_the_digest_covers_the_packet() -> None:
    assert digest_of({k: v for k, v in PACKET.items() if k != "sha256"}) == PACKET["sha256"]
