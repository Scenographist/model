"""Choices that people made, kept apart from the labels that a formula makes.

A label in `labels.py` is a number that this repository computed. A record here says that one person, who did not know
which edit came from what, preferred one of two edits. No such record exists yet, and nothing here can make one up:
the only reader asks an admission first, and there is no admission.
"""

from collections import Counter, defaultdict
from collections.abc import Callable, Mapping, Sequence
from dataclasses import dataclass
from typing import Any, Literal

from ..canonical import Json, digest_of
from ..errors import Refusal, need
from .schema import Sample, closed, judge, sample_digest

PREFERENCE_SCHEMA = "scenographist-model.scene-cue-preference/v1"
#: What the labels of a data set are. The two are never mixed in one number.
FORMULA, PEOPLE = "synthetic-formula/1", "people/1"
type Choice = Literal["first", "second", "neither"]


@dataclass(frozen=True, slots=True)
class Preference:
    sample: str
    sample_sha256: str
    #: In the order in which they were shown.
    shown: tuple[str, str]
    choice: Choice
    #: A name that the study gives, never the person's own.
    judge: str
    #: Digest of the record that permits this use of this person's answers.
    consent_sha256: str

    def to_json(self) -> dict[str, Json]:
        return {
            "schema": PREFERENCE_SCHEMA, "basis": PEOPLE, "sample": self.sample, "sampleSha256": self.sample_sha256, "shown": list(self.shown),
            "choice": self.choice, "judge": self.judge, "consentSha256": self.consent_sha256, "blind": True,
        }  # fmt: skip


#: Whether these exact records may be used to train. Session 5's intake decides that (#242, #265).
type Admission = Callable[[str], bool]


def nobody(records_sha256: str) -> bool:
    return False


def _hex(value: object) -> bool:
    return isinstance(value, str) and len(value) == 64 and set(value) <= set("0123456789abcdef")


def read_preference(value: object, samples: Mapping[str, Sample]) -> Preference:
    fields = ("schema", "basis", "sample", "sampleSha256", "shown", "choice", "judge", "consentSha256", "blind")
    v = closed(value, fields, "a preference")
    need(v["schema"] == PREFERENCE_SCHEMA and v["basis"] == PEOPLE, "PREFERENCE_REFUSED", "not a choice by a person")
    need(v["blind"] is True, "PREFERENCE_REFUSED", "whoever chose knew where the edits came from")
    need(v["choice"] in ("first", "second", "neither") and _hex(v["consentSha256"]), "PREFERENCE_REFUSED", "a choice or its consent")
    need(isinstance(v["judge"], str) and 0 < len(v["judge"]) <= 64 and v["judge"].isascii(), "PREFERENCE_REFUSED", "a judge")
    sample = samples.get(v["sample"]) if isinstance(v["sample"], str) else None
    if sample is None or sample_digest(sample) != v["sampleSha256"]:
        raise Refusal("PREFERENCE_STALE", "the choice was made about another sample")
    shown = v["shown"]
    allowed = {c.id for c in sample.task.candidates if judge(sample.task, c).feasible}
    ok = isinstance(shown, list) and len(shown) == 2 and shown[0] != shown[1] and set(shown) <= allowed
    need(ok, "PREFERENCE_REFUSED", "two different allowed edits have to be shown")
    return Preference(v["sample"], v["sampleSha256"], (shown[0], shown[1]), v["choice"], v["judge"], v["consentSha256"])


def admitted(rows: Sequence[object], samples: Mapping[str, Sample], admission: Admission = nobody) -> list[Preference]:
    """All of the records or none of them. Asked before a single one is read."""
    need(admission(digest_of(list(rows))) is True, "PREFERENCES_NOT_ADMITTED", "nobody has permitted the use of these answers")  # type: ignore[arg-type]
    out = [read_preference(r, samples) for r in rows]
    seen = Counter((p.sample, p.judge, tuple(sorted(p.shown))) for p in out)
    need(all(n == 1 for n in seen.values()), "PREFERENCE_REFUSED", "one person answered one question twice")
    return out


def agreement(rows: Sequence[Preference]) -> dict[str, Any]:
    """How often two people choose the same one of a pair. A ranker can't be expected to agree with people more often."""
    asked: dict[tuple[str, tuple[str, ...]], list[str | None]] = defaultdict(list)
    for p in rows:
        chosen = None if p.choice == "neither" else p.shown[0 if p.choice == "first" else 1]
        asked[p.sample, tuple(sorted(p.shown))].append(chosen)
    same = pairs = 0
    for answers in asked.values():
        for i, a in enumerate(answers):
            for b in answers[i + 1 :]:
                pairs += 1
                same += a == b
    first = sum(p.choice == "first" for p in rows)
    decided = sum(p.choice != "neither" for p in rows)
    return {
        "basis": PEOPLE, "choices": len(rows), "people": len({p.judge for p in rows}), "questions": len(asked),
        "agreement": same / pairs if pairs else None, "comparisons": pairs, "firstShown": first / decided if decided else None,
    }  # fmt: skip
