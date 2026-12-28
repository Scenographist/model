"""Cue proposals (#342): the public cases, and what has to hold for any score."""

import json
import random
import subprocess
import sys
from collections.abc import Mapping
from dataclasses import replace
from fractions import Fraction
from itertools import combinations
from pathlib import Path
from typing import Any

import pytest

from scenographist_ml.canonical import digest_of
from scenographist_ml.errors import Refusal
from scenographist_ml.evaluation import cue_cases
from scenographist_ml.evaluation import cue_proposals as cp
from scenographist_ml.evaluation.cue_time import CLOCKS, Moment, Rate, between, exact, root, text, timecode

ROOT = Path(__file__).resolve().parents[3]
SCRIPT = ROOT / "scripts" / "check-cue-proposals.py"
BASE, CASES, CAPABILITY = cue_cases.load()
HEAD = {"schema": cp.PROPOSALS[1], "status": "proposed", "reason": None}
RUNS = [(c, v) for c in CASES for v in c.get("clocks", [1, 2])]


def wish(scene: Mapping[str, Any], cues: list[dict[str, Any]]) -> dict[str, Any]:
    base = {"projectId": scene["project"], "sceneId": scene["scene"], "revision": scene["revision"], "sha256": digest_of(scene)}
    return {"schema": cp.REQUEST, "base": base, "cues": cues}


def to_tick(cue: str, tick: int, version: int = 1) -> dict[str, Any]:
    return {"cue": cue, "at": {"value": tick, "unit": "tick", "ticksPerSecond": CLOCKS[version]}}


@pytest.mark.parametrize(("case", "version"), RUNS, ids=[f"{c['id']}-{v}" for c, v in RUNS])
def test_public_case(case: dict[str, Any], version: int) -> None:
    built = cue_cases.build(case, BASE, version)
    kept = json.dumps(built)
    report = cp.check(*built, CAPABILITY)
    assert cue_cases.compare(case, report, version) == []
    assert cp.check(*built, CAPABILITY) == report, "a second run is the same"
    assert json.dumps(built) == kept, "nothing that was given has changed"


def test_no_proposal_with_a_cue_ever_goes_on_by_itself() -> None:
    """Whatever the rest says: a wish for a cue, or a cue in a proposal, and the room does not change on its own."""
    seen = 0
    for case, version in RUNS:
        scene, request, proposal = cue_cases.build(case, BASE, version)
        report = cp.check(scene, request, proposal)
        starts = {c["id"]: c["trigger"].get("at", c["trigger"].get("after")) for c in scene["score"]["cues"]}
        moved = any(c["toTick"] != starts.get(c["cueId"]) for c in (proposal or {"cues": []})["cues"])
        if moved or (case["wishes"] and report["verdict"] != "nothing"):
            seen += 1
            assert report["automaticEditMayContinue"] is False
            # What an unknown format holds is not known either, so it can't be listed. It doesn't go on all the same.
            if proposal and proposal["edit"] and proposal["schema"] in cp.PROPOSALS:
                assert report["withheld"] == [a["op"] for a in proposal["edit"]["body"]["actions"]]
        if report["verdict"] != "manual":
            assert report["handoff"] is None, "no steps for something that is wrong or open"
    assert seen > 90


def test_a_wish_that_is_met_does_not_hold_back_the_room() -> None:
    near = next(c for c in CASES if c["id"] == "speaker-near")
    scene, _, proposal = cue_cases.build(near, BASE, 1)
    assert cp.check(scene, wish(scene, [to_tick("flash", 30 * CLOCKS[1])]), proposal)["verdict"] == "spatial"
    assert cp.check(scene, wish(scene, [to_tick("flash", 30 * CLOCKS[1] + 1)]), proposal)["verdict"] == "refused"


def test_what_the_planner_really_said() -> None:
    """Its answers before and after it learned to keep a wished cue (#345), and to give it to a person (#349)."""
    held = json.loads((cue_cases.FOLDER / "planner.v1.json").read_text())
    reports: Any = [cp.check(held["scene"], wish(held["scene"], held["wishes"]), a["proposal"]) for a in held["answers"]]
    codes = [{f["code"] for f in r["findings"]} for r in reports]
    assert [r["verdict"] for r in reports] == ["refused", "manual", "ask", "manual", "ask"]
    assert "CUE_WISH_DROPPED" in codes[0]
    assert "PLANNER_GAVE_NONE" in codes[2] & codes[4]
    assert [r["withheld"] for r in reports] == [[held["answers"][0]["proposal"]["edit"]["body"]["actions"][0]["op"]]] * 2 + [
        [],
        reports[0]["withheld"],
        [],
    ]
    assert reports[1]["handoff"]["cues"] == reports[3]["handoff"]["cues"]


def test_a_plan_for_a_person_is_not_believed_either() -> None:
    held = json.loads((cue_cases.FOLDER / "planner.v1.json").read_text())
    whole = held["answers"][3]["proposal"]

    def said(change: Any) -> tuple[str, set[str]]:
        p = json.loads(json.dumps(whole))
        change(p)
        report: Any = cp.check(held["scene"], wish(held["scene"], held["wishes"]), p)
        assert report["automaticEditMayContinue"] is False
        return report["verdict"], {f["code"] for f in report["findings"]}

    def late(p: Any) -> None:
        p["cues"][0]["toTick"] = p["handoff"]["cues"][0]["plannedTick"] = 901

    assert said(late) == ("refused", {"CUE_TIME_WRONG", "CUE_SHIFT_HAS_NO_OPERATION", "EDIT_WITHHELD"})
    for spoil in (
        lambda p: p["cues"][0].update(toTick=901),
        lambda p: p.update(edit=p["handoff"]["heldEdit"]),
        lambda p: p.update(cues=[], handoff={**p["handoff"], "cues": []}),
        lambda p: p.update(handoff=None),
    ):
        assert said(spoil)[0] == "refused"


@pytest.mark.parametrize("version", [1, 2])
def test_there_and_back(version: int) -> None:
    """A change, the next revision, the change back: the score is the first one again, and no old report fits any more."""
    scene = cue_cases.scene_at(BASE, version)
    first = scene["score"]
    there: Any = cp.check(scene, wish(scene, [to_tick("flash", 32 * CLOCKS[version], version)]), None)
    second = cp.revised(scene, there)
    assert second["revision"] == 8
    assert digest_of(second["score"]) != digest_of(first)
    back: Any = cp.check(second, wish(second, [to_tick("flash", 30 * CLOCKS[version], version)]), None)
    third = cp.revised(second, back)
    assert third["score"] == first
    assert digest_of(third) != digest_of(scene), "the same content at another revision is another scene"
    for old, now in ((scene, second), (second, third), (second, scene), (third, scene)):
        report = cp.check(now, wish(old, [to_tick("flash", 33 * CLOCKS[version], version)]), None)
        assert report["verdict"] == "refused"
        assert "STALE_REVISION" in {f["code"] for f in report["findings"]}  # type: ignore[union-attr,index,call-overload]


def test_a_withheld_move_comes_with_the_cue() -> None:
    case = next(c for c in CASES if c["id"] == "move-and-cue")
    scene, request, proposal = cue_cases.build(case, BASE, 1)
    after = cp.revised(scene, cp.check(scene, request, proposal))
    assert next(o for o in after["objects"] if o["id"] == "speaker")["position"] == [3, 1.2, -2]
    with pytest.raises(Refusal, match="NOT_MANUAL"):
        cp.revised(scene, cp.check(scene, wish(scene, []), None))


@pytest.mark.parametrize("version", [1, 2])
def test_one_tick_is_found_anywhere(version: int) -> None:
    rng = random.Random(342)  # noqa: S311 - a seed
    scene = cue_cases.scene_at(BASE, version)
    here = {"projectId": scene["project"], "sceneId": scene["scene"], "revision": 7, "documentSha256": digest_of(scene)}
    for _ in range(60):
        wanted = rng.randrange(31 * CLOCKS[version], 39 * CLOCKS[version])
        for off in (-1, 0, 1):
            cues = [{"cueId": "flash", "fromTick": 30 * CLOCKS[version], "toTick": wanted + off}]
            report: Any = cp.check(scene, wish(scene, [to_tick("flash", wanted, version)]), {**HEAD, "scene": here, "edit": None, "cues": cues})
            assert report["cues"][0]["residualTicks"] == str(off)
            assert report["verdict"] == ("refused" if off else "manual")


@pytest.mark.parametrize(
    ("got", "hint"),
    [(1920, "60 times too late"), ("8/15", "60 times too early"), ("32000", "1000 times"), ("32.032", "1001/1000"), ("1.024/33", None)],
)
def test_known_mistakes_get_a_name(got: Any, hint: str | None) -> None:
    value = exact(str(got)) if "/" not in str(got) or "." not in str(got) else Fraction(1024, 33000)
    found = cp._ratio(value, Fraction(32), 30)
    assert found is None if hint is None else found is not None and found.startswith(hint)


def naive(before: Mapping[str, cp.Cue], after: Mapping[str, cp.Cue]) -> tuple[set[frozenset[str]], dict[frozenset[str], str]]:
    """Every pair by itself: which fire the other way round, and which are in each other's way."""
    flipped = {frozenset((a, b)) for a, b in combinations(before, 2) if (before[a].key < before[b].key) != (after[a].key < after[b].key)}
    clash = {}
    for a, b in combinations(after, 2):
        one, two = sorted((after[a], after[b]), key=lambda c: c.key)
        for t in one.tracks.keys() & two.tracks.keys():
            if one.at == two.at:
                clash[frozenset((a, b))] = "SAME_TICK_SAME_TRACK"
            elif one.at + one.tracks[t] > two.at:
                clash[frozenset((a, b))] = "FADE_CUT_SHORT"
    return flipped, clash


def test_sweeps_equal_a_comparison_of_every_pair() -> None:
    rng = random.Random(1)  # noqa: S311 - a seed
    flips = clashes = 0
    for _ in range(150):
        n = rng.randrange(2, 16)
        before = {
            f"c{i}": cp.Cue(f"c{i}", "time", rng.randrange(12), rng.randrange(3), None, {f"t{rng.randrange(3)}": rng.randrange(5)}) for i in range(n)
        }
        changed = rng.sample(list(before), rng.randrange(1, n + 1))
        after = {i: replace(c, at=rng.randrange(12)) if i in changed else c for i, c in before.items()}
        starts = [{i: (Fraction(c.at), Fraction(c.at)) for i, c in s.items()} for s in (before, after)]
        order: Any = cp._order(after, changed, (before, starts[0]), starts[1])
        want, clash = naive(before, after)
        assert {frozenset(p["now"]) for p in order["changedPairs"]} == want
        assert order["changedPairCount"] == len(want)
        for p in order["changedPairs"]:
            assert before[p["was"][0]].key < before[p["was"][1]].key
            assert after[p["now"][0]].key < after[p["now"][1]].key
        found = cp._clashes(after, set(changed), starts[1])
        assert {frozenset(k[1:]): v for k, v in found.items()} == {k: v for k, v in clash.items() if k & set(changed)}
        flips, clashes = flips + len(want), clashes + len(found)
    assert flips > 500
    assert clashes > 300


def test_a_cut_list_says_so() -> None:
    scene, _ = cue_cases.dense(300)
    last = scene["score"]["durationTicks"] - 1
    report: Any = cp.check(scene, wish(scene, [to_tick("c0000", last)]), None)
    order = report["order"]
    assert (order["changedPairCount"], len(order["changedPairs"]), order["complete"]) == (299, cp.MAX_LISTED, False)


def test_too_many_overlaps_are_refused_and_not_cut() -> None:
    scene, _ = cue_cases.dense(250)
    for c in scene["score"]["cues"]:
        c["changes"] = [{"trackId": "t0", "curve": "linear", "points": [{"at": 100 * CLOCKS[1], "value": 1}]}]
    per = {"value": 1, "unit": "tick", "ticksPerSecond": CLOCKS[1]}
    report: Any = cp.check(scene, wish(scene, [{"cue": f"c{i:04}", "by": per} for i in range(250)]), None)
    assert report["verdict"] == "refused"
    assert {f["code"] for f in report["findings"]} == {"TOO_MANY_OVERLAPS"}


def test_doubts_that_two_times_share_cancel() -> None:
    span: Any = between
    late = Moment(Fraction(20), {"visitor": (Fraction(-1), Fraction(1))})
    assert span(late, late.later(Fraction(2))) == (2, 2)
    assert span(Moment(Fraction(19)), late) == (0, 2)
    assert span(late, Moment(Fraction(19), {"other": (Fraction(0), Fraction(3))})) == (-2, 3)


def test_roots_enclose() -> None:
    rng = random.Random(2)  # noqa: S311 - a seed
    five: Any = root(Fraction(25))
    assert five == (5, 5)
    assert root(Fraction(9, 4)) == (Fraction(3, 2), Fraction(3, 2))
    for _ in range(300):
        square = Fraction(rng.randrange(1, 10**9), rng.randrange(1, 10**6))
        low, high = root(square)
        assert low * low <= square <= high * high
        assert high - low <= Fraction(1, 10**15)


def test_times_are_written_exactly() -> None:
    for value, want in (
        ("32.1", "32.1"),
        ("-0.4", "-0.4"),
        ("1001/30000", "1001/30000"),
        ("3/8", "0.375"),
        ("0", "0"),
        ("7/3", "7/3"),
        ("120", "120"),
    ):
        assert text(exact(value)) == want
        assert exact(text(exact(value))) == exact(value)
    for bad in (1.5, True, None, "1e3", "NaN", "1/0", "", "1.2.3", "9" * 40, " 1"):
        with pytest.raises(Refusal, match="TIME_REFUSED"):
            exact(bad)
    assert timecode(Fraction(3661), Rate(25, 1)) == ("01:01:01:00", True)
    assert timecode(Fraction(1001, 1000), Rate(30000, 1001)) == ("00:00:01:00", True)
    with pytest.raises(Refusal, match="RATE_REFUSED"):
        Rate(0, 1)


def test_broken_input_is_an_answer_and_not_a_crash() -> None:
    """Any one field gone or of another kind: always a report, and never one that lets an edit go on by mistake."""
    case = next(c for c in CASES if c["id"] == "move-and-cue")
    built = cue_cases.build(case, BASE, 1)

    def places(value: Any, way: tuple[Any, ...] = ()) -> list[tuple[Any, ...]]:
        inner = value.items() if isinstance(value, dict) else enumerate(value) if isinstance(value, list) else ()
        return [way, *(p for k, v in inner for p in places(v, (*way, k)))]

    count = 0
    for which, whole in enumerate(built):
        for way in places(whole)[1:]:
            value: Any
            for value in (None, "x", -1, 1.5, [], {}):
                broken = json.loads(json.dumps(built))
                at = broken[which]
                for k in way[:-1]:
                    at = at[k]
                at[way[-1]] = value
                assert cp.check(*broken)["automaticEditMayContinue"] is False
                count += 1
    assert count > 1500
    assert cp.check(None, None, None)["verdict"] == "refused"


def test_vectors_are_current() -> None:
    assert (cue_cases.FOLDER / "vectors.v1.json").read_text() == cue_cases.vector_text()


def test_capability_names_the_pin_and_no_operation() -> None:
    pin = (ROOT / "src/product/pin.ts").read_text()
    known: Any = CAPABILITY
    roles = {p["role"]: p for p in known["products"]}
    assert roles["supported pin"]["commit"] in pin
    for p in roles.values():
        assert p["cueOperation"] is None
        assert p["wrong"] == []


def test_command() -> None:
    def run(*args: str) -> subprocess.CompletedProcess[str]:
        return subprocess.run([sys.executable, "-I", str(SCRIPT), *args], capture_output=True, text=True, check=False, cwd="/")

    done = run("--offline")
    assert done.returncode == 0, done.stderr
    assert json.loads(done.stdout)["wrong"] == 0
    assert run().returncode == 2, "it runs offline or not at all"
    assert run("--offline", "--proposal", "x").returncode == 2


def test_command_for_one_report(tmp_path: Path) -> None:
    for name, code in (("move-and-cue", 0), ("dropped-wish", 1)):
        built = cue_cases.build(next(c for c in CASES if c["id"] == name), BASE, 1)
        files = [tmp_path / f"{name}-{i}.json" for i in range(3)]
        for f, value in zip(files, built, strict=True):
            f.write_text(json.dumps(value))
        args = ["--scene", str(files[0]), "--request", str(files[1]), "--proposal", str(files[2])]
        done = subprocess.run([sys.executable, str(SCRIPT), "--offline", *args], capture_output=True, text=True, check=False)
        assert done.returncode == code
        report = json.loads(done.stdout)
        assert report == cp.check(*built, CAPABILITY)


def test_the_largest_score_stays_small() -> None:
    rows = cue_cases.bench()
    assert rows[-1]["cues"] == cp.MAX_CUES
    assert rows[-1]["changed"] == cp.MAX_CUES - 1
    assert rows[-1]["peakKiB"] < 64 * 1024
