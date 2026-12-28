"""Proposed cue changes against exact fractions, through `scripts/check-cue-proposals.py` (#342)."""

import importlib.util
import json
import subprocess
import sys
from pathlib import Path
from typing import Any

import pytest

from scenographist_ml.evaluation.cue_proposals import MAX_TICK, Change, Cue, Timeline, analyse, fired, projected

SCRIPT = Path(__file__).resolve().parents[3] / "scripts/check-cue-proposals.py"
SPEC = importlib.util.spec_from_file_location("check_cue_proposals", SCRIPT)
assert SPEC is not None
assert SPEC.loader is not None
check: Any = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(check)
BOOK: Any = json.loads((check.HOME / "cases.v1.json").read_text())
LINE = Timeline(3, 48_000, "show start", 480_000, (Cue("a", 100), Cue("b", 200)))


def test_the_command_passes_and_says_that_it_qualifies_nothing() -> None:
    done = subprocess.run([sys.executable, str(SCRIPT), "--offline"], capture_output=True, text=True, check=False)
    said = json.loads(done.stdout)
    assert (done.returncode, said["passed"], said["qualifies"], said["wrong"]) == (0, True, False, [])
    assert said["mistakesTried"] > 200 and said["mistakesMissed"] == 0
    assert subprocess.run([sys.executable, str(SCRIPT)], capture_output=True, check=False).returncode == 2


def test_a_wrong_expectation_ends_the_check() -> None:
    for change in ({"status": "ask"}, {"broken": ["light-on-arrival"]}, {"at": {"blackout": "13"}}):
        case = {**next(c for c in BOOK["cases"] if c["id"] == "both-later"), **change}
        assert check.check({**BOOK, "cases": [case]})[0]["wrong"]


@pytest.mark.parametrize("bad", [
    {"status": "nothing-to-do"}, {"heldWith": "x"}, {"questions": [{"cue": "blackout", "about": "unit"}]},
    {"refused": [{"code": "FOREIGN_ID", "cue": None}]},
])  # fmt: skip
def test_every_part_of_a_report_counts(bad: dict[str, Any]) -> None:
    ref = check.Reference(BOOK, BOOK["cases"][0], 48_000)
    good: Any = analyse(ref.timeline(), 3, ref.changes())
    assert check.problems(ref, good) == [] and check.problems(ref, {**good, **bad})


def test_nothing_is_shown_unless_a_person_can_do_it() -> None:
    for case in BOOK["cases"]:
        ref = check.Reference(BOOK, case, 705_600_000)
        line, report = ref.timeline(), analyse(ref.timeline(), case.get("revision", 3), ref.changes())
        assert report["automatic"] is False and (report["action"] is not None) == (report["status"] == "by-hand")
        if report["status"] != "by-hand":
            assert report["changes"] == [] and projected(line, report) is line


@pytest.mark.parametrize(("amount", "unit", "about"), [
    ("1,5", "s", "amount"), ("", "s", "amount"), ("1/0", "s", "amount"), ("1e3", "s", "amount"), ("nan", "s", "amount"),
    ("0.5", "tick", "between-ticks"),
])  # fmt: skip
def test_what_is_no_plain_number_is_asked_about(amount: str, unit: Any, about: str) -> None:
    questions: Any = analyse(LINE, 3, [Change("a", "to", amount, unit)])["questions"]
    assert [q["about"] for q in questions] == [about]


def test_the_ends_of_both_clocks() -> None:
    for rate, most in ((705_600_000, MAX_TICK), (48_000, MAX_TICK // 14_700)):
        line = Timeline(3, rate, "show start", 10, (Cue("a", 1),))
        assert analyse(line, 3, [Change("a", "to", "0", "tick")])["status"] == "by-hand"
        assert analyse(line, 3, [Change("a", "to", str(most), "tick")])["status"] == "by-hand"
        assert analyse(line, 3, [Change("a", "to", str(most + 1), "tick")])["status"] == "refused"
    refused: Any = analyse(Timeline(3, 1000, "show start", 10, (Cue("a", 1),)), 3, [Change("a", "to", "2", "ms")])["refused"]
    assert [r["code"] for r in refused] == ["UNKNOWN_CLOCK"]


def test_cancelling_and_going_on_loses_no_cue_and_repeats_none() -> None:
    whole = fired(LINE, [(0, "play", 0)], 1000)
    assert whole == [(100, "a"), (200, "b")] == fired(LINE, [(0, "play", 0), (100, "pause", 0), (100, "play", 0)], 1000)
    assert fired(LINE, [(0, "play", 0), (100, "pause", 0)], 1000) == []
    assert fired(LINE, [], 1000) == []
