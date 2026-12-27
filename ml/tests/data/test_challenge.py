from collections import Counter
from dataclasses import replace

import pytest

from scenographist_ml.data import challenge
from scenographist_ml.data.challenge import KINDS, ROOMS, SEED, Posed, _room, challenges, copies, manifest
from scenographist_ml.data.features import CANDIDATE_FEATURES, SCENE_FEATURES, candidate_features, scene_features, wish_misses
from scenographist_ml.data.files import frozen
from scenographist_ml.data.generate import Dice
from scenographist_ml.data.scene import SUPPORTED_OPS
from scenographist_ml.data.schema import judge, read_sample
from scenographist_ml.errors import Refusal


def test_every_room_is_what_its_builder_says() -> None:
    # `_room` refuses a room when the hard rules disagree with its builder. Rooms beyond the committed ones hold too.
    assert Counter(c.sample.task_family for c in challenges()) == dict.fromkeys(KINDS, ROOMS)
    for kind in KINDS:
        for n in range(ROOMS, ROOMS + 8):
            _room(kind, n)


def test_no_room_is_in_or_near_the_main_set() -> None:
    samples, _, _ = frozen()
    assert not {c.sample.family for c in challenges()} & {s.family for s in samples}
    assert copies(samples) == []
    assert copies([challenges()[0].sample]) == [(challenges()[0].sample.id,) * 2]


def test_the_samples_read_like_all_others_and_say_nothing_about_the_answer() -> None:
    m = manifest()
    assert m["use"] == "evaluation-only" and m["professional"] is False
    for c in challenges():
        raw = c.sample.to_json()
        assert read_sample(raw).task == c.sample.task
        text = str(raw)
        assert not any(k in text for k in (*KINDS, "decline", "'right'", "'answer'"))


def test_the_right_edit_has_no_place_of_its_own() -> None:
    places = Counter(i for c in challenges() for i, o in enumerate(c.sample.task.candidates) if o.id in c.right)
    assert len(places) >= 4 and max(places.values()) < 0.5 * places.total()


def test_a_builder_that_is_wrong_is_found(monkeypatch: pytest.MonkeyPatch) -> None:
    def swapped(d: Dice) -> Posed:
        p = challenge.obstructed_entrance(d)
        return replace(p, right=p.breaks[:1], breaks=p.right)

    monkeypatch.setattr(challenge, "KINDS", {"swapped": swapped})
    with pytest.raises(Refusal, match=r"^CHALLENGE_BROKEN:"):
        _room("swapped", 0)


def test_features_know_sight_waits_lights_and_locks() -> None:
    by_kind = {c.sample.task_family: c for c in reversed(challenges())}

    def rows(kind: str) -> tuple[dict[str, float], dict[bool, list[dict[str, float]]]]:
        c = by_kind[kind]
        out: dict[bool, list[dict[str, float]]] = {True: [], False: []}
        for o in c.sample.task.candidates:
            out[judge(c.sample.task, o).feasible].append(dict(zip(CANDIDATE_FEATURES, candidate_features(c.sample.task, o), strict=True)))
        return dict(zip(SCENE_FEATURES, scene_features(c.sample.task), strict=True)), out

    room, seen = rows("two-in-the-way")
    assert room["sightRules"] == room["cameras"] == 1 and room["lockedShare"] == 0.5
    assert all(r["tightestSightMetres"] > 0 for r in seen[True]) and all(r["tightestSightMetres"] == 0 for r in seen[False])
    room, seen = rows("cues-in-a-chain")
    assert room["cueRules"] == 2 and all(r["tightestCueSeconds"] >= 0 for r in seen[True])
    assert any(r["tightestCueSeconds"] < 0 for r in seen[False])
    room, seen = rows("turned-parent")
    assert room["lights"] == 2 and room["childShare"] == 0.25 and all(r["lightsTouched"] == 1 for r in seen[True])
    # Two lamps wanted near two things: the mean is one number for all three places, the worst miss is not.
    c = by_kind["lights-at-odds"]
    right = [o for o in c.sample.task.candidates if o.id in c.right]
    assert len({round(sum(wish_misses(c.sample.task, o)), 6) for o in right}) == 1
    assert len({round(max(wish_misses(c.sample.task, o)), 6) for o in right}) == 2
    assert len(CANDIDATE_FEATURES) == 16 + len(SUPPORTED_OPS) + 1 + 5


def test_the_seed_makes_the_rooms() -> None:
    assert _room("a-centimetre", 0) == challenges()[list(KINDS).index("a-centimetre") * ROOMS] and SEED != frozen()[2]["seed"]
