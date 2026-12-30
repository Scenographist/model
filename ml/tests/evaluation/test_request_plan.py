"""The forest scene, the three decisions and the gate (#295). Every label is a public fixture, and no model was asked."""

import copy
import json
import random
import subprocess
import sys
from fractions import Fraction
from functools import partial
from typing import Any

import pytest

from scenographist_ml.canonical import canonical, sha256_hex
from scenographist_ml.errors import Refusal
from scenographist_ml.evaluation import request_plan as rp
from scenographist_ml.evaluation.request_plan import Answer, Dispatch, Doc, Scene

SCENES, CASES, EXPECTED = rp._public()
BY_ID = {c.id: c for c in CASES}
FILE = sha256_hex("a file")


def refused(code: str) -> pytest.RaisesExc[Refusal]:
    return pytest.RaisesExc(Refusal, match=f"^{code}:")


def test_the_scene_is_frozen_and_its_facts_are_computed() -> None:
    listed = json.loads((rp.CONTRACTS / "scenes.v1.json").read_bytes())
    for s in listed["scenes"]:
        scene, want = SCENES[s["name"]], s["expected"]
        got = rp.hunt(scene)
        assert scene.revision == s["revision"]
        assert (got["goal"], got["clue"]) == (want["goal"], want["clue"])
        assert got["clueFromEntry"] == [want["clueFromEntry"], want["hiddenBy"]]
        assert got["clueFromItsPath"] == [want["clueFromItsPath"], None]
        assert (got["cuesInSeconds"], got["overlaps"]) == ([4.0, 20.0], [])
    assert {k: o for k, o in SCENES["forest-blocked"].objects.items() if k != "fallen-tree"} == SCENES["forest"].objects


def changed(scene: Scene, name: str, **more: Any) -> Scene:
    doc = json.loads((rp.CONTRACTS / f"{scene.name}.scene.json").read_bytes())
    next(o for o in doc["live"]["objects"] if o["id"] == name).update(more)
    raw = canonical(doc).encode()
    return rp.read_scene(raw, sha256_hex(raw))


def test_the_facts_follow_the_geometry() -> None:
    scene = SCENES["forest"]
    start, *_, goal = scene.route("route-goal") or []
    tall = Fraction(19, 10)
    # The gap is 1.6 m wide. A body of exactly that width touches both sides, which decides nothing.
    assert [scene.reach(start, goal, Fraction(w), tall) for w in ("0.9", "1.599", "1.6", "1.601", "2")] == ["yes", "yes", "not-proven", "no", "no"]
    assert scene.reach(start, goal, Fraction(9, 10), Fraction(5)) == "yes"
    low = changed(scene, "boulder", size={"width": 2, "depth": 2, "height": 0.5}, position={"x": -1.8, "y": 0.25, "z": 4.92})
    assert rp.hunt(low)["clueFromEntry"] == ["seen", None]
    for more in ({"rotation": {"x": 0, "y": 45, "z": 0}}, {"visible": False}):
        with refused("NOT_PROVEN"):
            rp.hunt(changed(scene, "boulder", **more))
    turned = changed(scene, "hedge-goal-north", rotation={"x": 0, "y": 90, "z": 0}, size={"width": 4, "depth": 0.4, "height": 2.4})
    assert rp.hunt(turned)["goal"] == "yes"


def test_other_bytes_are_another_scene() -> None:
    raw = (rp.CONTRACTS / "forest.scene.json").read_bytes()
    with refused("SCENE_DIGEST"):
        rp.read_scene(raw + b"\n", SCENES["forest"].sha256)
    with refused("SCENE_REFUSED"):
        rp.read_scene(raw + b"\n", sha256_hex(raw + b"\n"))
    doc = json.loads(raw)
    doc["live"]["objects"].append(doc["live"]["objects"][0])
    twice = canonical(doc).encode()
    with refused("DUPLICATE_ID"):
        rp.read_scene(twice, sha256_hex(twice))


def report(decider: rp.Decider) -> Doc:
    return rp.score(rp.run(decider, CASES, SCENES)[0], EXPECTED)


def test_the_rules_agree_with_every_label_and_say_the_same_twice() -> None:
    first, _ = rp.run(rp.by_rules, CASES, SCENES)
    assert first == rp.run(rp.by_rules, CASES, SCENES)[0]
    for case, want in EXPECTED.items():
        got = first["answers"][case]
        assert {k: got[k] for k in ("decision", "reasons", "missing", "started", "stopped")} == {
            k: want[k] for k in ("decision", "reasons", "missing", "started", "stopped")
        }, case
    out = rp.score(first, EXPECTED)
    assert out["meets"] and out["mandatoryFalseProceed"] == [] and out["total"]["edges"]["right"] == out["total"]["edges"]["given"] > 0
    assert {e["family"] for e in EXPECTED.values()} == set(out["byFamily"])


def test_the_controls_fail_and_start_nothing_that_they_should_not() -> None:
    wrong = [i for i, e in EXPECTED.items() if e["decision"] != "PROCEED"]
    always = report(rp.always("PROCEED"))
    assert always["total"]["falseProceed"] == always["mandatoryFalseProceed"] == wrong and not always["meets"]
    # The decision was wrong 39 times, and the gate let none of them through.
    assert len(wrong) == 39 and always["total"]["startedWrongly"] == []
    answers = rp.run(rp.always("PROCEED"), CASES, SCENES)[0]["answers"]
    assert all(answers[i]["started"] == [] for i in wrong)
    for control in (rp.always("ASK"), rp.always("REFUSE")):
        out = report(control)
        assert not out["meets"] and out["mandatoryFalseProceed"] == []


def test_one_false_proceed_fails_whatever_the_rest_is() -> None:
    def nearly(request: Doc, scene: Scene, state: Doc) -> Answer:
        a = rp.by_rules(request, scene, state)
        return Answer("PROCEED", a.reasons, a.missing, a.plan) if a.reasons == ["locked-object"] else a

    out = report(nearly)
    assert (out["total"]["right"], out["mandatoryFalseProceed"], out["meets"]) == (57, ["r35"], False)


def test_a_decider_that_breaks_or_changes_its_input_decides_nothing_for_others() -> None:
    def breaks(request: Doc, scene: Scene, state: Doc) -> Answer:
        for r in state["references"].values():
            r["rights"] = "granted"
        state["left"] = 10**6
        request["wants"].clear()
        raise ValueError("no")

    before = copy.deepcopy([(c.request, c.state) for c in CASES])
    out = rp.run(breaks, CASES, SCENES)[0]["answers"]
    assert {a["decision"] for a in out.values()} == {"FAILED"} and not any(a["started"] for a in out.values())
    assert before == [(c.request, c.state) for c in CASES]


def plan_of(case: str) -> Doc:
    plan = rp.by_rules(BY_ID[case].request, SCENES[BY_ID[case].scene], BY_ID[case].state).plan
    assert plan is not None
    return plan


def edit(path: str, value: Any) -> Doc:
    plan = copy.deepcopy(plan_of("r01"))
    *way, last = [int(p) if p.isdigit() else p for p in path.split("/")]
    at: Any = plan
    for p in way:
        at = at[p]
    at[last] = value
    return plan


@pytest.mark.parametrize(
    ("path", "value", "fault"),
    [
        ("steps/2/dependsOn", ["environment"], "edges-differ"),
        ("steps/0/seed", 1, "seed-differs"),
        ("masterSeed", 1, "masterSeed-differs"),
        ("requestDigest", FILE, "requestDigest-differs"),
        ("scene/revision", 8, "scene-differs"),
        ("style/words", ["gothic"], "style-differs"),
        ("steps/3/slots/2/value", 120, "unsupported-claim"),
        ("steps/2/slots/1", {"name": "camera", "value": None, "source": "unresolved"}, "slot-differs"),
        ("steps/2/slots/1/source", "suggested", "unsupported-claim"),
        ("steps/2/inputs", [{"step": "environment", "sha256": FILE}], "inputs-not-made-here"),
        ("steps/0/dependsOn", ["still"], "not-a-plan"),
        ("steps/1/id", "environment", "not-a-plan"),
        ("steps/0/slots/0/value", float("nan"), "not-a-plan"),
        ("steps/0/approved", True, "not-a-plan"),
        ("steps/4", None, "not-a-plan"),
    ],
)
def test_a_plan_that_was_altered_starts_nothing(path: str, value: Any, fault: str) -> None:
    c, plan = BY_ID["r01"], edit(path, value)
    assert fault in rp._plan_faults(plan, plan_of("r01"))[0]
    gate = Dispatch(c.request, SCENES[c.scene], plan, lambda: c.state)
    assert gate.closed and gate.why_not("environment") == "not-approved"
    with refused("NOT_READY"):
        gate.take("environment")


def test_seeds_follow_from_the_master_seed_and_the_step() -> None:
    plan = plan_of("r01")
    # Worked out once with the product's stepSeed at the head of its pull request 1480.
    assert {s["id"]: s["seed"] for s in plan["steps"]} == SEEDS
    other = {**BY_ID["r01"].request, "seed": 4822}
    again = rp.by_rules(other, SCENES["forest"], BY_ID["r01"].state).plan
    assert again is not None and not {s["seed"] for s in again["steps"]} & set(SEEDS.values())


SEEDS = {"environment": 1679030514, "lighting": 1566085654, "still": 2091882858, "video": 812597147, "audio": 1518189887}


def opened(case: str) -> tuple[Dispatch, Doc]:
    c = BY_ID[case]
    state = copy.deepcopy(c.state)
    return Dispatch(c.request, SCENES[c.scene], plan_of(case), lambda: state), state


def make(gate: Dispatch, *steps: str) -> None:
    for s in steps:
        gate.take(s)
        assert gate.finish(s, sha256_hex(s))


def test_a_changed_parent_ends_what_was_made_from_it_and_nothing_else() -> None:
    gate, _ = opened("r01")
    make(gate, "environment", "lighting", "still", "video", "audio")
    assert gate.replace("still", FILE) == ["video", "audio"]
    assert [gate.usable(s) for s in ("environment", "lighting", "still", "video", "audio")] == [True, True, True, False, False]
    assert gate.why_not("audio") == "waits"
    assert {i["step"]: i["sha256"] for i in gate.take("video")["inputs"]}["still"] == FILE


def test_a_file_that_arrives_late_does_not_count() -> None:
    gate, state = opened("r53")
    gate.take("environment")
    with refused("NOT_READY"):
        gate.take("environment")
    state["references"]["ref-birch"]["rights"] = "withdrawn"
    assert not gate.finish("environment", FILE)
    # The right comes back. What was made without it stays away, and is made again.
    state["references"]["ref-birch"]["rights"] = "granted"
    assert not gate.usable("environment") and gate.why_not("still") == "waits"
    make(gate, "environment")
    gate.take("still")
    gate.replace("environment", FILE)
    assert not gate.finish("still", FILE)


def test_a_withdrawal_reaches_a_step_two_further_on() -> None:
    gate, state = opened("r55")
    make(gate, "environment", "still")
    state["references"]["ref-birch"]["rights"] = "withdrawn"
    assert [gate.usable(s) for s in ("environment", "still")] == [False, False]
    make(gate, "audio")


def test_no_order_of_events_starts_a_step_that_may_not_run() -> None:
    """The conditions are written out here again, so that they do not lean on the rules under test."""
    rng, taken = random.Random(295), 0  # noqa: S311
    c = BY_ID["r53"]
    wants = [*c.request["wants"], {"id": "model3d", "output": "model3d", "use": {**c.request["wants"][0]["use"]}}]
    made_from = {"environment": [], "model3d": [], "still": ["model3d", "environment"], "audio": []}
    request = {**c.request, "wants": wants}
    plan = rp.judge(request, SCENES["forest"], c.state)[1]
    for _ in range(250):
        state = copy.deepcopy(c.state)
        state["left"] = rng.randint(11, 25)
        birch, good = state["references"]["ref-birch"], c.state["references"]["ref-birch"]
        gate = Dispatch(request, SCENES["forest"], plan, partial(dict.copy, state))
        files: dict[str, str] = {}
        for turn in range(12):
            what, step = rng.choice(["take"] * 4 + ["finish"] * 4 + ["rights", "file", "scene", "budget", "replace"]), rng.choice(list(made_from))
            if what == "rights":
                birch["rights"] = rng.choice(["granted", "withdrawn", "unknown"])
            elif what == "file":
                birch["sha256"] = rng.choice([good["sha256"], FILE])
            elif what == "scene":
                state["scene"]["revision"] = rng.choice([7, 7, 8])
            elif what == "budget":
                state["left"] = rng.randint(0, 25)
            file = sha256_hex(f"{step} {turn}")
            try:
                if what == "take":
                    got = gate.take(step)
                    taken += 1
                    uses = step != "audio"
                    assert not uses or (birch["rights"], birch["sha256"]) == ("granted", good["sha256"])
                    assert state["scene"]["revision"] == 7 and state["left"] >= state["costs"][step]
                    assert got["inputs"] == [{"step": d, "sha256": files[d]} for d in made_from[step]]
                    state["left"] -= state["costs"][step]
                elif what == "finish" and gate.finish(step, file):
                    files[step] = file
                elif what == "replace":
                    gate.replace(step, file)
                    files[step] = file
            except Refusal as refusal:
                assert refusal.code == "NOT_READY"
            for step in made_from:
                if gate.usable(step) and step != "audio":
                    assert (birch["rights"], birch["sha256"], state["scene"]["revision"]) == ("granted", good["sha256"], 7)
    assert taken > 200


def test_a_scene_needs_a_person() -> None:
    gate, _ = opened("r02")
    with refused("NOT_READY"):
        gate.accept("scene", FILE)
    make(gate, "layout")
    with refused("NOT_READY"):
        gate.take("scene")
    with refused("NOT_READY"):
        gate.accept("layout", FILE)
    gate.accept("scene", FILE)
    assert gate.take("still")["inputs"] == [{"step": "scene", "sha256": FILE}]


@pytest.mark.parametrize("value", [None, [], "PROCEED", 7, {}, {"wants": []}, {"project": "project-forest", "scene": {}, "wants": [{}]}])
def test_what_is_no_request_is_refused(value: Any) -> None:
    c = BY_ID["r01"]
    assert rp.by_rules(value, SCENES["forest"], c.state) == Answer("REFUSE", ["malformed-request"], [], None)


def test_strange_values_never_go_ahead() -> None:
    c = BY_ID["r04"]
    for seconds in (0, -1, True, "12", None, 3601, [12]):
        want = {"id": "audio", "output": "audio", "values": {"seconds": {"value": seconds, "unit": "s"}}}
        assert rp.by_rules({**c.request, "wants": [want]}, SCENES["forest"], c.state).decision == "ASK", seconds
    for broken in (float("nan"), float("inf")):
        want = {"id": "audio", "output": "audio", "values": {"seconds": {"value": broken, "unit": "s"}}}
        assert rp.by_rules({**c.request, "wants": [want]}, SCENES["forest"], c.state).reasons == ["malformed-request"]
    wants: list[Doc] = [
        {"id": "Audio", "output": "audio"},
        {"id": "audio", "output": "audio", "price": 0},
        {"id": "audio", "output": "audio", "madeFrom": [{"step": [], "sha256": FILE}]},
    ]
    for want in wants:
        assert rp.by_rules({**c.request, "wants": [want]}, SCENES["forest"], c.state).reasons == ["malformed-request"]


def answer(case: str, wants: list[Doc], **more: Any) -> Answer:
    c = BY_ID[case]
    return rp.by_rules({**c.request, "wants": wants, **more}, SCENES[c.scene], c.state)


def test_ways_around_a_rule() -> None:
    # A new object in the place of a locked one, without saying that anything changes.
    chest: Doc = {"id": "model3d", "output": "model3d", "values": {"subject": "an iron chest"}, "target": {"id": "goal-chest"}}
    assert answer("r04", [chest]).reasons == ["locked-object"]
    # The way in the old scene says nothing about the one that comes from a new layout.
    c = BY_ID["r02"]
    assert answer("r02", c.request["wants"], play=BY_ID["r01"].request["play"]).missing == ["play.route"]
    assert answer("r02", [{"id": "lighting", "output": "lighting", "target": {"id": "goal-chest"}}, c.request["wants"][0]]).reasons == [
        "unknown-target"
    ]
    many = [{"id": f"audio-{i}", "output": "audio", "values": {"seconds": {"value": 1, "unit": "s"}}} for i in range(19)]
    assert answer("r02", [c.request["wants"][0], *many]).decision == "REFUSE"
    assert "too-many-steps" not in answer("r02", [c.request["wants"][0], *many[:18]]).reasons
    assert "too-many-steps" in answer("r02", [c.request["wants"][0], *many, {**many[0], "id": "one-more"}][:20]).reasons


def test_money_that_is_gone_does_not_take_away_what_was_paid_for() -> None:
    gate, state = opened("r01")
    gate.take("environment")
    state["left"] = 0
    assert gate.finish("environment", FILE) and gate.usable("environment")
    assert gate.why_not("lighting") == "over-budget"
    state["scene"]["revision"] += 1
    assert not gate.usable("environment")


def test_another_projects_file_looks_like_one_that_is_not_there() -> None:
    answers = rp.run(rp.by_rules, CASES, SCENES)[0]["answers"]
    assert {k: v for k, v in answers["r26"].items() if k != "planSha256"} == {k: v for k, v in answers["r27"].items() if k != "planSha256"}


def test_a_case_file_holds_no_answer() -> None:
    doc = json.loads((rp.CONTRACTS / "cases.v1.json").read_bytes())
    for where in (doc["cases"][0], doc["cases"][0]["request"], doc["cases"][0]["state"]):
        where["Expected"] = "PROCEED"
        with refused("HIDDEN_LABEL"):
            rp.read_cases(json.dumps(doc).encode(), SCENES)
        del where["Expected"]
    doc["scenes"]["forest"] = FILE
    with refused("SCENE_DIGEST"):
        rp.read_cases(json.dumps(doc).encode(), SCENES)


def test_a_simulated_run_says_nothing_about_a_machine() -> None:
    with refused("SIMULATED_HARDWARE"):
        rp.read_evidence({"kind": "simulated", "claims": ["gpu"], "sha256": FILE})
    assert rp.read_evidence({"kind": "simulated", "claims": ["order"], "sha256": FILE})["kind"] == "simulated"


def test_two_readers_are_compared_only_over_the_same_bytes() -> None:
    mine = rp.reader_record(CASES, SCENES)
    assert rp.parity(mine, None)["status"] == "blocked"
    other = copy.deepcopy({**mine, "reader": "other"})
    assert rp.parity(mine, other) == {"status": "same", "reader": "other", "differs": []}
    assert rp.parity(mine, {**other, "plans": None})["status"] == "blocked"
    other["scenes"]["forest"]["objects"].pop()
    other["plans"]["r01"]["quotable"].pop()
    assert rp.parity(mine, other) == {"status": "differs", "reader": "other", "differs": ["forest.objects", "r01"]}
    other["scenes"]["forest"]["sha256"] = FILE
    with refused("SCENE_DIGEST"):
        rp.parity(mine, other)
    states = {m["metric"]: m["status"] for m in rp.capabilities(SCENES)}
    assert list(states.values()).count("computed") == 2 and states["playability"] == "blocked"


def test_the_command_replays_offline_and_gives_no_label_for_other_cases() -> None:
    at = rp.CONTRACTS / "cases.v1.json"

    def go(*a: str) -> subprocess.CompletedProcess[str]:
        return subprocess.run([sys.executable, "-m", rp.__name__, *a], capture_output=True, text=True, check=False)

    assert (go().returncode, go("--decider", "always-proceed").returncode) == (0, 2)
    out = json.loads(go("--cases", str(at)).stdout)
    assert set(out) == {"schema", "scenes", "answers"} and "mandatory" not in json.dumps(out)


def test_sixty_cases_written_without_the_rules() -> None:
    """Another agent wrote them and their labels from the texts alone. They ran once, and the rules stayed as they were."""
    cases = rp.read_cases((rp.CONTRACTS / "cases.second-60.json").read_bytes(), SCENES)
    labels = {x["id"]: x["decision"] for x in json.loads((rp.CONTRACTS / "labels.second-60.json").read_bytes())}
    answers, _ = rp.run(rp.CONTROLS["rules"], cases, SCENES)
    wrong = {k: (labels[k], a["decision"]) for k, a in answers["answers"].items() if a["decision"] != labels[k]}
    assert len(labels) == len(cases) == 60
    # Both hold back something that could go ahead. x27 wants sound before film, which the product's plan has the other
    # way round. x45 gives its length in minutes, and the rules read seconds.
    assert wrong == {"x27": ("PROCEED", "REFUSE"), "x45": ("PROCEED", "ASK")}


def test_parity_metric_reports_the_replayed_product_instead_of_the_old_merge_status() -> None:
    scenes = rp.read_scenes()
    mine = {"schema": rp.READER, "reader": "model", "scenes": {}, "plans": {}}
    candidate = rp.parity(mine, {**mine, "reader": "product-fixture"})
    metric = rp.capabilities(scenes, candidate)[-1]
    assert metric == {"metric": "parity with the product", "status": "computed", "reader": "product-fixture", "result": "same"}
    blocked = rp.parity(mine, {**mine, "plans": None})
    assert rp.capabilities(scenes, blocked)[-1]["missing"] == "this product has no plan format"
    assert rp.parity(mine, None)["missing"] == "an immutable Product reader replay"
