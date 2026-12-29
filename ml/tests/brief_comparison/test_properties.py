"""What must not change the answer, and what must change it in one way only. All draws are seeded."""

from dataclasses import replace
from random import Random

import pytest

from scenographist_ml.brief_comparison.evaluate import cases
from scenographist_ml.brief_comparison.geometry import gap
from scenographist_ml.brief_comparison.ground import answer, ground
from scenographist_ml.brief_comparison.intent import Brief, Grounded, Viewer, revision
from scenographist_ml.brief_comparison.words import lexicon

from .helpers import ASKED, brief, close, counted_gap, one, thing, way

SAME = [
    ("gallery", [
        ("en", ASKED), ("en", "Shift the display case half a metre away from the pillar, so that the gap is 100 cm."),
        ("en", "Please move the case 50 cm further from the locked pillar until the gap is 1 m."),
        ("fr", "Déplace la vitrine de 0,5 m loin du pilier verrouillé pour que l'écart soit de 1 m."),
        ("de", "Schiebe die Vitrine 0,5 m von der gesperrten Säule weg, sodass der Abstand 1 m beträgt."),
    ]),
    ("stage", [
        ("en", "Move the red chair 0.5 m stage left."), ("en", "Move the red chair half a metre to house right."),
        ("fr", "Déplace la chaise rouge de 0,5 m côté cour."), ("en", "Move the red chair 500 mm along +x."),
    ]),
    ("stage", [
        ("en", "Start the storm 10 s after dusk."), ("fr", "Lance l'orage 10 s après le crépuscule."),
        ("de", "Starte den Sturm 10 s nach der Dämmerung."),
        ("en", "Start the storm at 1:10."),
    ]),
]  # fmt: skip


@pytest.mark.parametrize(("scene", "ways"), SAME)
def test_other_words_same_result(scene: str, ways: list[tuple[str, str]]) -> None:
    found = [one(text, scene, locale) for locale, text in ways]
    assert len({(i.op, i.tick) for i in found}) == 1
    assert len({str(i.post) for i in found}) == 1


@pytest.mark.parametrize("text", [ASKED, "Move the case 0.4 m away from the bench.", "Move the bench 0.3 m closer to the case."])
def test_mirroring_the_scene_mirrors_x_alone(text: str) -> None:
    x, y, z = way(one(text), "gallery")
    assert close(way(one(text, "gallery-mirror"), "gallery-mirror"), (-x, y, z))


@pytest.mark.parametrize(("text", "same"), [("Move the red chair 0.5 m stage left.", True), ("Move the red chair 0.5 m along -z.", True)])
def test_mirroring_does_not_touch_directions_of_the_house(text: str, same: bool) -> None:
    assert (way(one(text, "stage"), "stage") == way(one(text, "stage-mirror"), "stage-mirror")) is same


def test_the_own_left_of_a_turned_person_follows_the_mirror() -> None:
    # The dancer looks along +x, and along -x in the mirror. Their left is -z, and then +z.
    text = "Move the red chair 0.5 m to the left as the dancer sees it."
    assert way(one(text, "stage"), "stage") == (0, 0, -0.5) and way(one(text, "stage-mirror"), "stage-mirror") == (0, 0, 0.5)


def test_walking_around_turns_left_and_nothing_else() -> None:
    ways = [way(one("Move the bench 0.4 m to the left.", viewer=Viewer(heading=h)), "gallery") for h in (0, 90, 180, 270)]
    assert ways == [(-0.4, 0, 0), (0, 0, 0.4), (0.4, 0, 0), (0, 0, -0.4)]
    fixed = {way(one("Move the bench 0.4 m along -x.", viewer=Viewer(heading=h)), "gallery") for h in (0, 90, 180, 270)}
    assert fixed == {(-0.4, 0, 0)}


@pytest.mark.parametrize("amount", ["0.4572 m", "457.2 mm", "45.72 cm", "1 ft 6 in", "18 inches", "1.5 ft", "half a yard"])
def test_other_units_same_place(amount: str) -> None:
    i = one(f"Move the bench {amount} along -x.")
    assert way(i, "gallery") == (-0.4572, 0, 0) and i.quantity and str(i.quantity.value) == "1143/2500"


def _bare(g: Grounded) -> object:
    """Without the digests, which belong to the order of the objects as well."""
    q = g.question
    return g.decision, g.code, g.message, g.intents, g.missing, q and (q.code, q.slot, q.text, sorted(o.value for o in q.options))


def test_the_order_of_the_objects_changes_nothing() -> None:
    r = Random(340)  # noqa: S311
    for c in r.sample(cases("dev"), 60):
        b = c.brief
        objects = list(b.scene.objects)
        r.shuffle(objects)
        scene = replace(b.scene, objects=tuple(objects))
        stale = b.asked_at != revision(b.scene)
        other: Brief = replace(b, scene=scene, asked_at=b.asked_at if stale else revision(scene))
        if b.previous is not None:
            continue
        assert _bare(ground(b)) == _bare(ground(other)), c.id


def test_gaps_agree_with_a_count_of_many_points() -> None:
    r = Random(1)  # noqa: S311
    apart = 0
    for _ in range(60):
        b = thing(brief(), "case-1", position=(r.uniform(-4, 1), 0.55, r.uniform(-2, 2)), rotation=(0.0, r.uniform(-180, 180), 0.0))
        b = thing(b, "pillar-1", rotation=(0.0, r.uniform(-180, 180), 0.0))
        by = b.scene.by_id()
        found = gap(by["pillar-1"], by["case-1"])
        if found.line is not None and found.metres > 0.05:
            apart += 1
            assert abs(found.metres - counted_gap(by["pillar-1"], by["case-1"])) < 1e-3
    assert apart > 30


def test_no_answer_leads_back_to_the_same_question() -> None:
    def walk(b: Brief, g: Grounded, seen: frozenset[tuple[str, str]]) -> None:
        if g.question is None:
            return
        key = g.question.code, g.question.slot
        assert key not in seen, (b.text, key)
        for o in g.question.options:
            walk(b, answer(b, g.question, o.value), seen | {key})

    for c in cases("dev"):
        walk(c.brief, ground(c.brief), frozenset())


def test_words_at_random_never_fall_over() -> None:
    """Foreign words and lost words end in a decision, and never in an error."""
    r = Random(7)  # noqa: S311
    dev = cases("dev")
    for _ in range(600):
        b = r.choice(dev).brief
        words = b.text.split() or ["move"]
        if r.random() < 0.5:
            words.insert(r.randrange(len(words) + 1), r.choice(sorted(lexicon(b.locale).meaning)))
        else:
            del words[r.randrange(len(words))]
        g = ground(replace(b, text=" ".join(words)))
        assert (g.decision == "PROCEED") == bool(g.intents) and (g.decision == "ASK") == (g.question is not None)
