"""Disputes, corrections and withdrawals together. The cases are those of the other answer to #328 (pull request 358),
told again with the documents of the product. The product finds the disputes. Here nobody may settle one or lose a side."""

import json
from typing import Any

import pytest

from scenographist_ml.context.product_session import Compacted
from scenographist_ml.errors import Refusal

from .sequences import Talk, line
from .test_product_session import marks, part, withdraw

GONE = "no-longer-holds"


def disputed() -> tuple[Talk, str, str]:
    """A width that a source gave, and another one that the person typed. The product has seen that they disagree."""
    talk = Talk(1)
    talk.source()
    seen = talk.ask("How wide?")
    talk.say("user", "How wide?")
    a = talk.remember("mk1x2", talk.say("assistant", "It is mk1x2", seen.manifest))
    talk.mark()
    b = talk.remember("mk1x3", talk.say("user", "I measured mk1x3"))
    talk.memory.append(line("memory", "contradiction", "contradiction-1", "computed", contradicts=[a, b]))
    return talk, a, b


def memory(got: Compacted) -> dict[str, dict[str, Any]]:
    return {x["id"]: x for x in part(got, "memory")}


@pytest.mark.parametrize("history", [0, 1_200])
def test_both_sides_and_the_dispute_stay_word_for_word(history: int) -> None:
    talk, a, b = disputed()
    got = memory(talk.ask("So?", history=history))
    assert (got[a]["text"], got[b]["text"]) == ("Keep mk1x2", "Keep mk1x3") and got["contradiction-1"]["contradicts"] == [a, b]


def test_one_side_is_never_dropped_to_save_room() -> None:
    talk, a, b = disputed()
    with pytest.raises(Refusal, match="SESSION_BUDGET"):
        talk.ask("So?", history=0, count=lambda text: 100_000)
    assert {a, b} <= memory(talk.ask("So?", history=0)).keys()


def test_a_withdrawn_side_leaves_the_other_and_a_place_that_says_so() -> None:
    talk, a, b = disputed()
    withdraw(talk)
    got = talk.ask("So?")
    assert memory(got)[a] == {"id": a, "trust": "computed", "state": GONE} and memory(got)[b]["text"] == "Keep mk1x3"
    assert "mk1x2" not in marks(got) and "mk1x2" not in json.dumps(got.manifest)


def test_an_answer_that_saw_a_dispute_falls_when_a_side_is_corrected() -> None:
    talk, a, _ = disputed()
    receipt = talk.ask("Which?").manifest
    talk.say("user", "Which?")
    talk.say("assistant", "Either mk1x2 or mk1x3", receipt)
    assert any("Either" in t["text"] for t in part(talk.ask("So?"), "turns"))
    talk.memory = [x for x in talk.memory if x["id"] not in (a, "contradiction-1")]
    talk.corrected.add(str(talk.origin["memory", a]))
    assert not [t for t in part(talk.ask("So?"), "turns") if "Either" in t["text"]]


def test_a_correction_beats_what_it_corrects_also_through_several() -> None:
    talk = Talk(1)
    for n in (500, 501, 502):
        talk.forget() if talk.memory else None
        talk.remember(f"mk1x{n}", talk.say("user", f"It is mk1x{n} wide"))
        talk.say("assistant", f"So mk1x{n}", talk.ask("Is it?").manifest)
    assert marks(talk.ask("So?")) - {"mk1x1"} == {"mk1x502"}


def test_a_withdrawn_correction_does_not_bring_back_what_the_person_left_behind() -> None:
    talk = Talk(1)
    talk.remember("mk1x500", talk.say("user", "It is mk1x500 wide"))
    talk.source()
    seen = talk.ask("What does the plan say?")
    talk.say("user", "What does the plan say?")
    talk.forget()
    new = talk.remember("mk1x2", talk.say("assistant", "The plan says mk1x2", seen.manifest))
    assert marks(talk.ask("So?")) - {"mk1x1"} == {"mk1x2"}
    withdraw(talk)
    got = talk.ask("So?")
    assert not marks(got) - {"mk1x1"} and memory(got) == {new: {"id": new, "trust": "computed", "state": GONE}}


def test_a_memory_that_is_accepted_again_holds_again() -> None:
    talk = Talk(1)
    said = talk.say("user", "It is mk1x500 wide")
    talk.remember("mk1x500", said)
    talk.forget()
    assert not marks(talk.ask("So?")) - {"mk1x1"}
    back = talk.remember("mk1x500", said)
    assert memory(talk.ask("So?"))[back]["text"] == "Keep mk1x500"
