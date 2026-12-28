import json

import pytest

from scenographist_ml.canonical import sha256_hex
from scenographist_ml.context.session_compaction import Budget, compact
from scenographist_ml.context.session_evaluate import ROOT, evaluate, judge, main, make, misuse, nothing, read, replay

DEV = json.loads((ROOT / "dev.json").read_text("utf-8"))
HELD = json.loads((ROOT / "heldout.json").read_text("utf-8"))
TARGETS = json.loads((ROOT / "targets.json").read_text("utf-8"))


def test_the_development_sessions_meet_the_targets(capsys: pytest.CaptureFixture[str]) -> None:
    assert main(["--set", "dev"]) == 0
    found = json.loads(capsys.readouterr().out)
    assert found["met"] and found["sessions"] == 45
    # Every kind of thing happens, or a target would be met by its absence.
    assert set(DEV["templates"][0]["weights"]) | {"withdraw"} == found["events"].keys() | {"scene"} and found["events"]["withdraw"] >= 10


def test_the_held_out_sessions_share_no_seed_subject_or_sentence_with_the_others() -> None:
    def parts(spec: dict[str, list[dict[str, dict[str, list[str]]]]]) -> set[str]:
        return {p for t in spec["templates"] for list_ in t["phrases"].values() for p in list_}

    assert not parts(DEV) & parts(HELD) and not set(DEV["seeds"]) & set(HELD["seeds"])
    subjects = [{s["id"] for t in spec["templates"] for s in t["subjects"]} for spec in (DEV, HELD)]
    assert not subjects[0] & subjects[1]
    assert len(HELD["templates"]) * len(HELD["seeds"]) * len(TARGETS["sizes"]) >= TARGETS["sessions"]["heldout"] >= 60


def test_the_reader_finds_a_mistake() -> None:
    case = make(DEV["templates"][0], 1, 50)
    text = compact(case.raw(), case.state, case.ask, Budget(20_000, 0, 0)).text
    assert all(judge(case, text).values()) and not all(judge(case, nothing(case)).values())
    lines = text.splitlines(keepends=True)
    needed = [n for n, line in enumerate(lines) if '"locked":true' in line or '"kind":"question"' in line]
    assert needed
    for n in needed:
        assert not all(judge(case, "".join(lines[:n] + lines[n + 1 :])).values())


def test_a_text_that_names_a_withdrawn_or_an_old_turn_is_counted() -> None:
    case = next(c for seed in range(50) if (c := make(DEV["templates"][1], seed, 50)).secret and c.forbidden)
    made = compact(case.raw(), case.state, case.ask, Budget(20_000, 0, 0))
    assert misuse(case, made) == 0
    case.forbidden.add(made.kept[0])
    assert misuse(case, made) == 1


def test_a_replay_says_what_the_session_says() -> None:
    case = next(c for seed in range(50) if not (c := make(DEV["templates"][2], seed, 20)).secret)
    assert all(judge(case, replay(case)).values())
    assert read(nothing(case), case.ask.about[0])["values"] == {}


def test_a_refusal_counts_as_a_failure() -> None:
    small = TARGETS | {"budget": {"total": 100, "answer": 0, "tools": 0}, "sizes": [5]}
    found = evaluate(DEV, small)
    assert not found["met"] and found["sizes"]["5"]["refused"] > 0


def test_a_session_is_the_same_every_time() -> None:
    assert sha256_hex(make(DEV["templates"][0], 1, 20).raw()) == sha256_hex(make(DEV["templates"][0], 1, 20).raw())
