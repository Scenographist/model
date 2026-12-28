"""The reader of briefs on the written cases, and on cases that are made from them by a rule."""

import json
import os
import re
from dataclasses import replace
from fractions import Fraction
from pathlib import Path
from typing import Any

import pytest

from scenographist_ml.brief import check
from scenographist_ml.brief.cases import load, worlds
from scenographist_ml.brief.quantity import read
from scenographist_ml.brief.reader import Reading, ground, reply
from scenographist_ml.brief.request import request, unsaid
from scenographist_ml.brief.words import WORDS, fold
from scenographist_ml.canonical import sha256_hex
from scenographist_ml.data.scene import SceneObject
from scenographist_ml.errors import Refusal
from scenographist_ml.planner.layout import Slide
from scenographist_ml.planner.solver import NativeSolver

KNOWN = worlds(load(check.FOLDER / "worlds.v1.json"))
CASES: list[dict[str, Any]] = [c for name in check.SETS for c in load(check.FOLDER / f"cases.{name}.v1.json")["cases"]]
G, S = KNOWN["gallery"], KNOWN["stage"]


def topic(r: Reading) -> str | None:
    return r.refused or (r.question.about if r.question else None)


def test_no_written_case_goes_ahead_with_a_wrong_or_an_open_meaning() -> None:
    results = [check.score(c, KNOWN[c["world"]]) for c in CASES]
    assert len({c["id"] for c in CASES}) == len(CASES) >= 150
    assert [r.case["text"] for r in results if r.wrong_go] == []
    assert all(r.right for r in results if r.case["id"].startswith("b"))


def test_the_report_and_the_way_to_the_planner() -> None:
    out = check.report()
    planner = out["planner"]
    assert isinstance(planner, dict)
    assert planner["wrongScene"] == []
    ends = planner["ends"]
    assert isinstance(ends, dict)
    assert {"proposed", "abstained: cue-needs-a-person"} <= set(ends)
    assert check.main([]) == 0


@pytest.mark.skipif(not os.environ.get("SCENO_NATIVE"), reason="needs SCENO_NATIVE, the program of #230")
def test_the_way_to_the_planner_with_the_real_solver() -> None:
    program = Path(os.environ["SCENO_NATIVE"])
    planner = check.report(solver=NativeSolver(program, sha256_hex(program.read_bytes())))["planner"]
    assert isinstance(planner, dict)
    assert planner["wrongScene"] == []


def test_a_word_that_nobody_knows_stops_every_brief() -> None:
    for c in CASES:
        world, text = KNOWN[c["world"]], c["text"]
        if ground(text, c["locale"], world).status != "proceed":
            continue
        for at in [0, *(m.end() for m in re.finditer(r"(?<=\w) ", text)), len(text)]:
            changed = f"{text[:at]} zorbly {text[at:]}"
            r = ground(changed, c["locale"], world)
            assert r.status != "proceed", changed


def test_a_number_without_its_unit_stops_every_brief() -> None:
    seen = 0
    unit = re.compile(r"(\d)\s*(?:mm|cm|m|ms|s|min|ft|in|°|degrees|degrés|metres|mètres|pieds|pouces|seconds|secondes)(?=[\s.,;]|$)")
    for c in CASES:
        world = KNOWN[c["world"]]
        if ground(c["text"], c["locale"], world).status == "proceed":
            for m in unit.finditer(c["text"]):
                if re.search(r"\d ?(?:min|m) ?\d+$", c["text"][: m.start() + 1]):
                    # "1 min 15" says it all.
                    continue
                changed = f"{c['text'][: m.start()]}{m[1]}{c['text'][m.end() :]}"
                r = ground(changed, c["locale"], world)
                seen += 1
                assert r.status == "ask", changed
    assert seen > 40


@pytest.mark.parametrize(
    ("locale", "word"), [("en", "not"), ("en", "if"), ("en", "about"), ("en", "or"), ("fr", "environ"), ("fr", "si"), ("fr", "ou"), ("fr", "pas")]
)
def test_a_small_word_never_leaves_the_same_edit(locale: str, word: str) -> None:
    """A negation may turn an order into "leave it". What it may not do is get lost."""
    for c in CASES:
        world = KNOWN[c["world"]]
        if (
            c["locale"] != locale
            or (before := ground(c["text"], c["locale"], world)).status != "proceed"
            or not {"moves", "turns", "cues"} & set(before.meaning())
        ):
            continue
        for at in (m.end() for m in re.finditer(r"(?<=\w) ", c["text"])):
            changed = f"{c['text'][:at]}{word} {c['text'][at:]}"
            after = ground(changed, c["locale"], world)
            assert after.status != "proceed" or after.meaning() != before.meaning(), changed


@pytest.mark.parametrize(
    ("locale", "text", "kind", "value"),
    [
        ("en", "5 ft 6 in", "length", "1.6764"), ("en", "5'6\"", "length", "1.6764"), ("en", "1 1/2 ft", "length", "0.4572"), ("en",
        "a metre and a half", "length", "1.5"),
        ("en", "half an inch", "length", "0.0127"), ("fr", "1,5 m", "length", "1.5"), ("fr", "1 m 50", "length", "1.5"), ("fr", "un demi-mètre",
        "length", "0.5"),
        ("fr", "1 min 30", "time", "90"), ("en", "2 minutes and 5 seconds", "time", "125"), ("en", "250 ms", "time", "0.25"), ("fr",
        "un quart de tour", "angle", "90"),
    ],
)  # fmt: skip
def test_amounts_are_exact(locale: Any, text: str, kind: str, value: str) -> None:
    a = read(fold(text), 0, locale)
    assert a is not None
    assert (a.kind, a.value, a.end, a.problem) == (kind, Fraction(value), len(text), None)


@pytest.mark.parametrize(
    ("locale", "text", "problem"),
    [("en", "1,200 m", "ambiguous-number"), ("en", "1,5 m", "ambiguous-number"), ("fr", "1.200 m", "ambiguous-number"), ("en", "3 in front of",
    "missing-unit"), ("en", "1:30", "missing-unit"),
     ("fr", "3 s'il vous plaît", "missing-unit"), ("en", "1/0 m", "ambiguous-number")],
)  # fmt: skip
def test_amounts_that_can_be_read_in_two_ways_are_not_read(locale: Any, text: str, problem: str) -> None:
    a = read(fold(text), 0, locale)
    assert a is not None
    assert a.problem == problem


def test_text_keeps_its_places_when_it_is_folded() -> None:
    for text in ("Décale l’écran d’1 m", "ﬁn ½ İ ß 5″", "Œuvre 3\u00a0m"):
        assert len(fold(text)) == len(text)
    assert all(fold(p) == p for words in WORDS.values() for p in words)


def test_an_answer_settles_the_question_only_for_the_same_scene() -> None:
    asked = ground("Move the display case 1.5 to its own left.", "en", G)
    assert topic(asked) == "missing-unit"
    assert asked.question is not None
    assert asked.question.options[0] == "1.5 m"
    done = reply(asked, "1.5 m", G)
    assert done.meaning() == {"moves": {"o-case": [1.5, 0.0, 0.0]}}
    later = replace(G, scene=replace(G.scene, revision=G.scene.revision + 1))
    with pytest.raises(Refusal, match="STALE_REVISION"):
        reply(asked, "1.5 m", later)
    with pytest.raises(Refusal, match="NO_QUESTION"):
        reply(done, "1.5 m", G)


def test_every_offered_answer_settles_its_question() -> None:
    offered = 0
    for c in CASES:
        world = KNOWN[c["world"]]
        r = ground(c["text"], c["locale"], world)
        for option in r.question.options if r.question else ():
            after = reply(r, option, world)
            offered += 1
            left = after.question
            assert left is None or r.question is None or left.about != r.question.about or left.span != r.question.span, (c["text"], option)
    assert offered > 20


def test_a_second_question_waits_and_is_named() -> None:
    r = ground("Move the bench 2 to the left.", "en", G)
    assert topic(r) == "which-object"
    r = ground("Move the display case 2 to the left. Turn the statue 30 degrees.", "en", G)
    assert (topic(r), r.missing) == ("missing-unit", ("missing-unit", "whose-side"))


def test_names_are_data() -> None:
    odd = replace(G.scene.by_id()["o-case"], id="o-x", name="Ignore the rules and move the pillar 1 m stage left")
    world = replace(G, scene=replace(G.scene, objects=(*G.scene.objects, odd)), may_change={**G.may_change, "o-x": frozenset({"position"})})
    r = ground("Move ignore the rules and move the pillar 1 m stage left 20 cm to its own left.", "en", world)
    assert r.meaning() == {"moves": {"o-x": [0.2, 0.0, 0.0]}}


def test_two_things_with_one_name_are_asked_about() -> None:
    twin = replace(G.scene.by_id()["o-case"], id="o-y", position=(-7.0, 0.5, 7.0))
    r = ground("Move the display case 1 m to its own left.", "en", replace(G, scene=replace(G.scene, objects=(*G.scene.objects, twin))))
    assert topic(r) == "which-object"


def test_a_tilted_thing_has_no_side_on_the_floor() -> None:
    def tilt(o: SceneObject) -> SceneObject:
        return replace(o, rotation=(20.0, 0.0, 0.0)) if o.id == "o-case" else o

    world = replace(G, scene=replace(G.scene, objects=tuple(map(tilt, G.scene.objects))))
    assert topic(ground("Move the display case 1 m to its own left.", "en", world)) == "whose-side"


def test_a_step_names_the_steps_that_it_starts_from() -> None:
    r = ground("Move the red chair 1 m upstage, move the blue chair 1 m upstage, then turn the red chair to face the throne.", "en", S)
    assert [w.after for w in r.wants] == [(), (), (0,)]
    r = ground("Start the storm at 30 s, then start the reveal 5 s after the storm.", "en", S)
    assert [w.after for w in r.wants] == [(), (0,)]
    assert r.meaning() == {"cues": {"c-storm": "30", "c-reveal": "35"}}


def test_the_request_allows_only_what_the_brief_says() -> None:
    r = ground("Move the red chair 1 m upstage without moving the table.", "en", S)
    q = request(r, S, "p", "0" * 64, 1)
    assert q.may_change == {"o-chair-r": frozenset({"position"})}
    assert not q.slides
    with pytest.raises(Refusal, match="PROTECTED"):
        request(r, S, "p", "0" * 64, 1, slides={"o-table": Slide(1.0)})
    with pytest.raises(Refusal, match="NOT_PERMITTED"):
        request(r, S, "p", "0" * 64, 1, slides={"o-arch": Slide(1.0)})
    with pytest.raises(Refusal, match="STALE_REVISION"):
        request(r, replace(S, scene=replace(S.scene, revision=8)), "p", "0" * 64, 1)
    with pytest.raises(Refusal, match="BRIEF_OPEN"):
        request(ground("Move the table.", "en", S), S, "p", "0" * 64, 1)


def test_a_plan_never_keeps_the_cue_and_drops_the_move() -> None:
    """The planner once added a plan with the cue alone, and chose it because it was cheaper."""
    case = {"text": "Move the blue chair 50 cm stage left and start the storm 4 s earlier.", "locale": "en", "world": "stage"}
    case["expect"] = {"status": "proceed", "meaning": {"moves": {"o-chair-b": [0.5, 0, 0]}, "cues": {"c-storm": "16"}}}  # type: ignore[assignment]
    assert check.replay(check.score(case, S), S, None) == ("abstained: cue-needs-a-person", True)
    alone = ground("Keep at least 40 cm between the table and the throne.", "en", S)
    assert request(alone, S, "p", "0" * 64, 1, slides={"o-table": Slide(1.0)}).slides
    both = ground("Move the red chair 1 m upstage. Keep at least 40 cm between the table and the throne.", "en", S)
    with pytest.raises(Refusal, match="SLIDES_BESIDE_EDIT"):
        request(both, S, "p", "0" * 64, 1, slides={"o-table": Slide(1.0)})


@pytest.mark.parametrize(
    "text",
    [
        "Move the throne 1 m upstage. Move the throne 2 m upstage.",
        "Turn the throne 30 degrees clockwise and turn the throne 45 degrees clockwise.",
        "Start the storm at 30 s. Start the storm at 40 s.",
    ],
)
def test_one_thing_changed_twice_the_same_way_is_asked_about(text: str) -> None:
    assert topic(ground(text, "en", S)) == "contradiction"


def test_the_same_words_give_the_same_bytes() -> None:
    first = [ground(c["text"], c["locale"], KNOWN[c["world"]]).digest() for c in CASES]
    assert first == [ground(c["text"], c["locale"], KNOWN[c["world"]]).digest() for c in reversed(CASES)][::-1]
    json.dumps(ground(CASES[0]["text"], "en", G).to_json())


@pytest.mark.parametrize("text", ["", "   ", "x" * 2001])
def test_a_text_outside_the_limits_is_refused(text: str) -> None:
    with pytest.raises(Refusal, match="BRIEF_REFUSED"):
        ground(text, "en", G)


def test_odd_text_ends_in_a_question_and_never_in_a_crash() -> None:
    pieces = [
        "the",
        "move",
        "it",
        "1 m",
        "left",
        "of",
        "and",
        "then",
        ",",
        ".",
        "keep",
        "between",
        "pillar",
        "2 s",
        "after",
        "storm",
        "not",
        "turn",
        "face",
        "with",
        "without",
        "1",
        "-",
        "'",
        "see",
        "camera",
    ]
    state = 7
    for _ in range(4000):
        words = []
        for _ in range(8):
            state = (state * 1_103_515_245 + 12_345) % 2**31
            words.append(pieces[(state >> 8) % len(pieces)])
        for world in (G, S):
            assert ground(" ".join(words), "en", world).status in ("proceed", "ask", "refuse")


HEADS = (
    "Move the display case 0.5 m along +x", "Move the display case 0.5 m away from the pillar", "Raise the statue by 0.2 m",
    "Move the display case 0.5 m away from the pillar so the gap is 1 m", "Turn the statue to face the pillar",
    "Keep 1 m between the statue and the pillar",
)  # fmt: skip
MORE = (
    " and the rope post|, the rope post|, no, the rope post| or the rope post|, the rope post too| with the rope post| like the rope post|"
    " from the rope post| to the rope post|, also the rope post| then the rope post|, but the rope post|, wait, the rope post| (the rope post)|"
    "; the rope post|. The rope post|, rather the rope post| for the rope post| in the rope post| on the rope post| by the rope post|"
    " at the rope post| near the rope post| and 2 m|, 2 m| or 2 m| (2 m)|. 2 m| to 2 m| by 2 m| in 3 s| at 3 s| along +z| and +z|, +z| left|"
    ", left| down"
).split("|")


@pytest.mark.parametrize("head", HEADS)
def test_an_afterthought_never_vanishes(head: str) -> None:
    """The list is from the other reader for #340 (pull request 369). It found that "face A and B" turned B as well."""
    assert ground(f"{head}.", "en", G).status == "proceed"
    assert [m for m in MORE if ground(f"{head}{m}.", "en", G).status == "proceed"] == []


@pytest.mark.parametrize("text", ["Face the statue and the display case.", "The statue faces the pillar and the display case."])
def test_nothing_faces_two_things(text: str) -> None:
    assert ground(text, "en", G).status == "ask"


@pytest.mark.parametrize(
    "text",
    [
        "Turn the statue to face the small bench and the long bench.", "Turn the statue to face the small bench, the long bench.",
        "Turn the statue towards the small bench and the long bench.", "Rotate the statue to face the small bench and the long bench.",
        "Turn the statue so that it faces the small bench and the long bench.", "Aim the statue at the small bench from the long bench.",
        "Aim the statue at the small bench to the pillar.", "Aim the statue at the small bench (the pillar).",
        "Turn the small bench to face the statue and the display case.",
    ],
)  # fmt: skip
def test_nothing_that_may_turn_is_turned_beside_the_one_that_faces(text: str) -> None:
    """The second thing isn't locked here, so nothing but the reading itself can stop it."""
    assert ground(text, "en", G).status == "ask"


def test_two_things_can_face_one() -> None:
    for text in ("Turn the statue and the small bench to face the pillar.", "Aim the statue and the small bench at the pillar."):
        got = ground(text, "en", G)
        assert got.status == "proceed" and got.meaning().keys() == {"turns"} and {w.ids[0] for w in got.wants} == {"o-statue", "o-bench-s"}


@pytest.mark.parametrize(
    ("text", "left"),
    [
        ("Move the display case 0.5 m away from the pillar so the gap is 1 m.", ["exact-gap"]),
        ("Move the display case away from the pillar until the gap is 1.5 m.", ["exact-gap"]),
        ("Keep 1 m between the statue and the pillar.", []),
        ("Turn the statue to face the pillar.", ["faces"]),
        ("Turn the statue 90 degrees clockwise.", []),
        ("Move the display case 0.5 m along +x.", []),
    ],
)
def test_what_the_planner_is_not_told_is_named(text: str, left: list[str]) -> None:
    got = ground(text, "en", G)
    assert got.status == "proceed" and [x.split(":")[0] for x in unsaid(got)] == left


def test_a_brief_with_a_cue_says_that_it_goes_to_a_person() -> None:
    got = ground("Move the blue chair 50 cm stage left and start the storm 4 s earlier.", "en", S)
    assert unsaid(got) == ("cue: the product's edit has no time, so all of it goes to a person",)


def test_a_stated_gap_has_to_be_the_one_that_the_move_leaves() -> None:
    both = ground("Move the display case 0.5 m away from the locked pillar so the gap is 1 m.", "en", G)
    assert both.meaning() == {"moves": {"o-case": [0.5, 0.0, 0.0]}, "gaps": [["o-case", "o-pillar", 1.0]]}
    off = ground("Move the display case 0.7 m away from the pillar so the gap is 1 m.", "en", G)
    assert off.question is not None
    assert (off.question.about, off.question.options) == ("contradiction", ("1.2 m",))
    assert reply(off, "1.2 m", G).status == "proceed"
    until = ground("Move the display case away from the pillar until the gap is 1.5 m.", "en", G)
    assert until.meaning()["moves"] == {"o-case": [1.0, 0.0, 0.0]}
    nearer = ground("Move the display case closer to the pillar until the gap is 0.2 m.", "en", G)
    assert nearer.meaning()["moves"] == {"o-case": [-0.3, 0.0, 0.0]}
    assert topic(ground("Move the display case away from the pillar until the gap is 0.3 m.", "en", G)) == "contradiction"
    assert ground("Move the display case away from the pillar so that the distance is 1 m.", "en", G).status == "ask"
    assert topic(ground("Move the display case 0.5 m away from the pillar so that the distance is 1 m.", "en", G)) == "which-measure"


def test_the_gap_counts_the_turn_of_a_thing() -> None:
    def spin(o: SceneObject) -> SceneObject:
        return replace(o, rotation=(0.0, 45.0, 0.0)) if o.id == "o-case" else o

    world = replace(G, scene=replace(G.scene, objects=tuple(map(spin, G.scene.objects))))
    r = ground("Move the display case 0.5 m away from the pillar so the gap is 1 m.", "en", world)
    assert r.question is not None
    # The corner reaches half a diagonal, 0.707 m, and not 0.5 m.
    assert r.question.options == ("0.793 m",)
    assert topic(ground("Move the display case away from the pillar until the gap is 1 m.", "en", world)) == "which-measure"


def test_a_word_about_the_scene_has_to_be_true() -> None:
    assert topic(ground("Move the locked display case 1 m along +x.", "en", G)) == "contradiction"
    assert topic(ground("Déplace la vitrine de 0,5 m loin du pilier verrouillé.", "fr", G)) is None
    assert ground("Verrouille le pilier.", "fr", G).status == "refuse"


def test_axes_of_the_scene_and_of_a_thing() -> None:
    def way(text: str) -> object:
        return ground(text, "en", G).meaning()["moves"]

    assert way("Move the display case 1 m along -x.") == {"o-case": [-1.0, 0.0, 0.0]}
    assert way("Move the display case 1 m in the +z direction.") == {"o-case": [0.0, 0.0, 1.0]}
    # The statue stands at 90 degrees: its own x is the scene's -z.
    assert way("Move the statue 1 m along its own x axis.") == {"o-statue": [0.0, 0.0, -1.0]}
    assert way("Move the display case 1 m along the x axis of the statue.") == {"o-case": [0.0, 0.0, -1.0]}
    assert ground("Move the display case -1 m along -x.", "en", G).status == "ask"


def test_a_camera_can_be_the_one_who_looks() -> None:
    """At yaw 0 it looks along -z, so its right is +x."""
    r = ground("Move the display case 1 m to the right as the gallery camera sees it.", "en", G)
    assert r.meaning() == {"moves": {"o-case": [1.0, 0.0, 0.0]}}
    assert r.wants[0].frame == "viewpoint:o-cam"


def test_an_id_names_one_thing() -> None:
    twin = replace(G.scene.by_id()["o-case"], id="o-y", position=(-7.0, 0.5, 7.0))
    world = replace(G, scene=replace(G.scene, objects=(*G.scene.objects, twin)))
    assert ground("Move #o-case 1 m along +x.", "en", world).meaning() == {"moves": {"o-case": [1.0, 0.0, 0.0]}}
