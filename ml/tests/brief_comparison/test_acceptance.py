"""One sentence of #340 and what each change of the scene does to it."""

from dataclasses import replace

import pytest

from scenographist_ml.brief_comparison.ground import OTHER, answer, ground
from scenographist_ml.brief_comparison.intent import Question, revision
from scenographist_ml.canonical import canonical

from .helpers import ASKED, after, brief, close, counted_gap, one, only, place, said, thing, verdict


def asked(scene: str = "gallery", text: str = ASKED) -> Question:
    g = ground(brief(text, scene))
    assert g.decision == "ASK" and g.question is not None
    return g.question


def test_both_numbers_agree() -> None:
    i = one()
    assert (i.action, i.target.value, i.relation.value, i.reference and i.reference.value) == ("move", "case-1", "away", "pillar-1")
    assert close(place(i), (-0.1, 0.55, 0.0)) and i.world == (1.0, 0.0, 0.0)
    assert i.quantity and i.gap and (str(i.quantity.value), i.quantity.original, i.quantity.original_unit) == ("1/2", "0.5 m", "m")
    assert i.quantity.span is not None and ASKED[slice(*i.quantity.span)] == "0.5 m"
    assert [ASKED[slice(*s)] for s in i.target.spans] == ["case"]
    by = after(brief(), i)
    assert abs(counted_gap(by["pillar-1"], by["case-1"]) - 1) < 1e-3
    assert i.post[0] == {"kind": "gap", "objects": ["pillar-1", "case-1"], "metres": 1.0}


@pytest.mark.parametrize("yaw", [10, 30, 45, 77, -120])
def test_a_turned_case_moves_along_the_shortest_line(yaw: float) -> None:
    b = thing(brief("Move the case away from the pillar until the gap is 1 m."), "case-1", rotation=(0.0, yaw, 0.0))
    i = only(ground(b))
    by = after(b, i)
    assert abs(counted_gap(by["pillar-1"], by["case-1"]) - 1) < 1e-3
    pushed = replace(b, text="Move the case 0.5 m away from the pillar.")
    before, then = b.scene.by_id(), after(b, only(ground(pushed)))
    grown = counted_gap(then["pillar-1"], then["case-1"]) - counted_gap(before["pillar-1"], before["case-1"])
    assert abs(grown - 0.5) < 2e-3


def test_a_corner_to_a_corner_goes_diagonally() -> None:
    b = thing(brief("Move the case 1 m away from the pillar."), "case-1", position=(0.0, 0.55, 2.0))
    i = only(ground(b))
    # From the corner (-1.7, 0.3) to the corner (-0.6, 1.7).
    far = (1.1**2 + 1.4**2) ** 0.5
    assert close(place(i), (1.1 / far, 0.55, 2 + 1.4 / far))
    before, by = b.scene.by_id(), after(b, i)
    assert abs(counted_gap(by["pillar-1"], by["case-1"]) - counted_gap(before["pillar-1"], before["case-1"]) - 1) < 1e-3


def test_numbers_that_do_not_agree_are_both_named() -> None:
    q = asked("gallery-far")
    assert q.code == "QUANTITIES_CONFLICT" and all(n in q.text for n in ("0.8 m", "0.5 m", "1.3 m", "1 m"))
    b = brief(scene="gallery-far")
    for value, x, gap in (("distance", 0.2, 1.3), ("gap", -0.1, 1.0)):
        i = only(answer(b, q, value))
        assert close(place(i), (x, 0.55, 0.0))
        by = after(b, i)
        assert abs(counted_gap(by["pillar-1"], by["case-1"]) - gap) < 1e-3


@pytest.mark.parametrize(("scene", "wanted"), [
    ("gallery-overlap", ("REFUSE", "OVERLAP")), ("gallery-two-cases", ("ASK", "WHICH_OBJECT")), ("gallery-two-pillars", ("ASK", "WHICH_OBJECT")),
    ("gallery-open", ("ASK", "NOT_LOCKED")), ("gallery-fixed-case", ("REFUSE", "TARGET_LOCKED")), ("gallery-turned", ("ASK", "QUANTITIES_CONFLICT")),
])  # fmt: skip
def test_each_other_scene_has_its_own_code(scene: str, wanted: tuple[str, str]) -> None:
    assert verdict(ASKED, scene) == wanted


def test_what_may_not_change_does_not_change() -> None:
    assert verdict(ASKED, allowed=frozenset({"bench-1"})) == ("REFUSE", "NOT_PERMITTED")


def test_touching_has_no_direction() -> None:
    assert said(ground(thing(brief(), "case-1", position=(-1.1, 0.55, 0.0)))) == ("REFUSE", "OVERLAP")


def test_a_stale_brief_is_refused() -> None:
    b = brief()
    assert said(ground(replace(b, asked_at=replace(b.asked_at, revision=3)))) == ("REFUSE", "STALE_REVISION")
    assert said(ground(replace(b, asked_at=replace(b.asked_at, sha256="0" * 64)))) == ("REFUSE", "STALE_REVISION")


def test_an_answer_is_for_one_scene_and_one_text() -> None:
    b, q = brief(scene="gallery-far"), asked("gallery-far")
    newer = replace(b.scene, revision=b.scene.revision + 1)
    assert said(answer(replace(b, scene=newer, asked_at=revision(newer)), q, "gap")) == ("REFUSE", "STALE_REVISION")
    assert said(answer(thing(b, "bench-1", position=(3.1, 0.225, 3.0)), q, "gap")) == ("REFUSE", "STALE_REVISION")
    assert said(answer(replace(b, text=ASKED.replace("0.5", "0.6")), q, "gap")) == ("REFUSE", "ANSWER_REFUSED")
    assert said(answer(replace(b, allowed=frozenset({"case-1"})), q, "gap")) == ("REFUSE", "ANSWER_REFUSED")
    assert said(answer(b, q, "pillar-1")) == ("REFUSE", "ANSWER_REFUSED")
    assert said(answer(b, q, OTHER)) == ("REFUSE", "REPHRASE")


def test_answers_add_up_over_questions() -> None:
    b = brief("Move the plinth 0.4 m to the left.", "gallery-mirror")
    first = ground(b)
    assert first.question and first.question.slot in first.missing and len(first.missing) == 2
    second = answer(b, first.question, "plinth-2")
    assert second.question and second.question.code == "FRAME_UNCLEAR" and second.question.answered == (("0.target", "plinth-2"),)
    i = only(answer(b, second.question, "-z"))
    assert (i.target.value, i.target.origin) == ("plinth-2", "answer") and i.world == (0.0, 0.0, -1.0)


def test_a_missing_amount_takes_any_amount() -> None:
    q = asked(text="Move the case away from the pillar.")
    i = only(answer(brief("Move the case away from the pillar."), q, "20 cm"))
    assert i.quantity and (str(i.quantity.value), i.quantity.origin) == ("1/5", "answer")
    assert said(answer(brief("Move the case away from the pillar."), q, "5 s")) == ("REFUSE", "ANSWER_REFUSED")


def test_the_same_input_gives_the_same_bytes() -> None:
    assert canonical(ground(brief()).to_json()) == canonical(ground(brief()).to_json())
