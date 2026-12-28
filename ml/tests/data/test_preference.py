from dataclasses import replace
from typing import Any

import pytest

from scenographist_ml.canonical import digest_of
from scenographist_ml.data.generate import sample_of
from scenographist_ml.data.preference import Preference, admitted, agreement
from scenographist_ml.data.schema import judge, sample_digest
from scenographist_ml.errors import Refusal

SAMPLE = sample_of("stage", 0, 0, "people")
SAMPLES = {SAMPLE.id: SAMPLE}
ALLOWED = [c.id for c in SAMPLE.task.candidates if judge(SAMPLE.task, c).feasible]
#: Made up for this test. Nobody chose anything.
ONE = Preference(SAMPLE.id, sample_digest(SAMPLE), (ALLOWED[0], ALLOWED[1]), "first", "p1", "c" * 64)


def yes(records: str) -> bool:
    return True


def test_without_an_admission_nothing_is_read() -> None:
    with pytest.raises(Refusal, match=r"^PREFERENCES_NOT_ADMITTED"):
        admitted([ONE.to_json()], SAMPLES)
    asked: list[str] = []

    def named(records: str) -> bool:
        asked.append(records)
        return True

    assert admitted([ONE.to_json()], SAMPLES, named) == [ONE] and asked == [digest_of([ONE.to_json()])]


@pytest.mark.parametrize(("change", "code"), [
    ({"basis": "synthetic-formula/1"}, "PREFERENCE_REFUSED"), ({"blind": False}, "PREFERENCE_REFUSED"), ({"choice": "best"}, "PREFERENCE_REFUSED"),
    ({"consentSha256": ""}, "PREFERENCE_REFUSED"), ({"judge": ""}, "PREFERENCE_REFUSED"), ({"sampleSha256": "0" * 64}, "PREFERENCE_STALE"),
    ({"sample": "other"}, "PREFERENCE_STALE"), ({"shown": [ALLOWED[0], ALLOWED[0]]}, "PREFERENCE_REFUSED"), ({"grade": 3}, "SAMPLE_REFUSED"),
    ({"shown": [ALLOWED[0], next(c.id for c in SAMPLE.task.candidates if c.id not in ALLOWED)]}, "PREFERENCE_REFUSED"),
])  # fmt: skip
def test_what_is_no_choice_by_a_person_is_refused(change: dict[str, Any], code: str) -> None:
    with pytest.raises(Refusal, match=f"^{code}"):
        admitted([{**ONE.to_json(), **change}], SAMPLES, yes)


def test_one_person_answers_a_question_once() -> None:
    turned = replace(ONE, shown=ONE.shown[::-1], choice="second")
    with pytest.raises(Refusal, match="twice"):
        admitted([ONE.to_json(), turned.to_json()], SAMPLES, yes)


def test_agreement_ignores_the_order_in_which_edits_were_shown() -> None:
    turned = replace(ONE, shown=ONE.shown[::-1], choice="second", judge="p2")
    other = replace(ONE, choice="second", judge="p3")
    found = agreement([ONE, turned, other, replace(ONE, choice="neither", judge="p4")])
    assert found["comparisons"] == 6 and found["agreement"] == 1 / 6 and found["people"] == 4 and found["questions"] == 1
    assert found["firstShown"] == 1 / 3 and agreement([])["agreement"] is None
