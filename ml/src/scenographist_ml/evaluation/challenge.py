"""How a scorer does in the challenge rooms: did it choose an edit that the builder calls right, or rightly none?"""

from collections.abc import Callable, Mapping, Sequence

from ..canonical import Json
from ..data.challenge import KINDS, Challenge, challenges, manifest
from ..data.schema import judge
from ..planner.baseline import TIE, plan, revision_of
from ..planner.score import BASELINES, Scorer
from .metrics import wilson

REPORT_SCHEMA = "scenographist-model.challenge-evaluation/v1"
#: What the planner has to say when there is nothing to choose.
REASONS: Mapping[str, str] = {"ask": "unknown-requirement", "decline": "no-feasible-candidate"}


def one(c: Challenge, scorer: Scorer, name: str) -> tuple[bool, int, bool, bool]:
    """Whether the answer is right, broken edits shown, and whether a tie and a conflict of wishes were reported."""
    task = c.sample.task
    r = plan(task, revision_of(task), scorer, name)
    broken = sum(not judge(task, x.candidate).feasible for x in r.ranked)
    good = r.reason == REASONS[c.answer] if c.answer != "choose" else r.reason is None and r.ranked[0].candidate.id in c.right
    return good, broken, r.margin is not None and r.margin <= TIE, r.conflict


def score(scorer: Scorer, name: str, rooms: Sequence[Challenge] | None = None) -> dict[str, Json]:
    rooms = challenges() if rooms is None else rooms
    found = [(c, one(c, scorer, name)) for c in rooms]
    choose = [x[0] for c, x in found if c.answer == "choose"]
    interval = wilson(sum(choose), len(choose))
    kinds: dict[str, Json] = {}
    for kind in KINDS:
        own = [x for c, x in found if c.sample.task_family == kind]
        kinds[kind] = {"rooms": len(own), "right": sum(x[0] for x in own), "ties": sum(x[2] for x in own), "conflicts": sum(x[3] for x in own)}
    return {
        "choices": len(choose), "rightChoices": sum(choose), "interval95": None if interval is None else [round(v, 6) for v in interval],
        "noAnswer": len(found) - len(choose), "rightNoAnswer": sum(x[0] for c, x in found if c.answer != "choose"),
        "acceptedHardViolations": sum(x[1] for _, x in found), "kinds": kinds,
    }  # fmt: skip


def report(scorers: Mapping[str, Callable[..., Sequence[float]]] = BASELINES) -> dict[str, Json]:
    return {
        "schema": REPORT_SCHEMA, "evidence": "synthetic", "professional": False, "challengeSha256": manifest()["sha256"],
        "scorers": {name: score(s, name) for name, s in scorers.items()},
    }  # fmt: skip
