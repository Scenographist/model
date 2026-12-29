from typing import Any

import pytest

from scenographist_ml.dimensions.schema.ask import Answer, Clarify, Compare, Elsewhere, understand
from scenographist_ml.dimensions.schema.model import read, view
from scenographist_ml.dimensions.schema.number import written
from scenographist_ml.dimensions.schema.report import load

from .test_model import POLICY, SCENE, code, gallery, item


def plain(a: Answer) -> dict[str, Any]:
    match a:
        case Clarify():
            return {"kind": a.kind, "reason": a.reason, "options": [o.id for o in a.options]}
        case Compare():
            return {"kind": a.kind, "variant": a.variant, "choices": list(a.choices), "at": written(a.at)}
        case Elsewhere():
            return {"kind": a.kind, "namespace": a.namespace, "permitted": a.permitted}
        case _:
            return {"kind": a.kind}


@pytest.mark.parametrize("p", load("prompts.v1.json")["prompts"], ids=lambda p: p["text"] or "nothing")
def test_each_prompt_gives_the_answer_that_was_written_down_first(p: dict[str, Any]) -> None:
    assert plain(understand(p["text"], p["locale"], read(gallery()))) == p["gives"]


def test_the_question_about_the_fifth_dimension_names_what_the_scene_has() -> None:
    d = read(gallery())
    asked = understand("Make it 5D", "en", d)
    assert isinstance(asked, Clarify)
    assert "standard / quiet" in asked.options[0].text
    # And nothing that the reader may not see.
    hidden = understand("Make it 5D", "en", view(d, POLICY, [SCENE]))
    assert isinstance(hidden, Clarify)
    assert "quiet" not in hidden.options[0].text
    assert plain(understand("Compare quiet and standard at 12 s", "en", view(d, POLICY, [SCENE])))["kind"] == "not-understood"


def test_a_cost_stays_elsewhere_with_and_without_a_permission() -> None:
    d = read(gallery())
    for allowed in ([], ["bim.cost"]):
        got = understand("Show 5D cost by room", "en", d, allowed)
        assert isinstance(got, Elsewhere)
        assert got.permitted is bool(allowed)
        assert not any(ch.isdigit() for ch in got.text)


def test_two_variables_with_the_same_choices_are_a_question() -> None:
    doc = gallery()
    doc["variants"].append({**item(doc, "variants", "visit"), "id": "sound-mode", "name": "sound"})
    assert plain(understand("Compare quiet and standard at 12 s", "en", read(doc))) == {
        "kind": "clarify", "reason": "which-variable", "options": ["sound-mode", "visit"],
    }  # fmt: skip


def test_long_text_and_other_languages_are_refused() -> None:
    d = read(gallery())
    assert code(lambda: understand("5D " * 300, "en", d)) == "TEXT_REFUSED"
    assert code(lambda: understand("5D", "de", d)) == "LOCALE_UNKNOWN"  # type: ignore[arg-type]
