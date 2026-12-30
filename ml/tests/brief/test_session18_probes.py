"""Public development probes and independent assertions on the incumbent reader."""

import json
from dataclasses import replace
from fractions import Fraction
from typing import Any

import pytest

from scenographist_ml.brief import check
from scenographist_ml.brief.cases import load, worlds
from scenographist_ml.brief.reader import ground, reply
from scenographist_ml.brief.request import request
from scenographist_ml.errors import Refusal

PROBES = load(check.FOLDER / "session18-probes.v1.json")
WORLDS = worlds(load(check.FOLDER / "worlds.v1.json"))
GALLERY = WORLDS["gallery"]


@pytest.mark.parametrize("row", PROBES["publishedRoutes"], ids=lambda row: row["id"])
def test_published_routes(row: dict[str, Any]) -> None:
    assert ground(row["text"], "en", GALLERY).status == row["status"]


def test_new_probes_keep_unsupported_and_ambiguous_intent_out_of_planner() -> None:
    scored = [check.score(row, WORLDS[row["world"]]) for row in PROBES["cases"]]
    report = check.summary(scored)
    assert report["wrongGo"] == []
    assert all(r.right for r in scored if r.case["expect"]["status"] == "proceed")
    assert report["parts"] == {"entity": "5/5", "frame": "5/5", "quantity": "5/5", "relation": "1/1", "cue": "2/2"}
    for result in scored:
        reading = result.reading
        assert reading.text == result.case["text"]
        assert reading.world == WORLDS[result.case["world"]].digest()
        for want in reading.wants:
            assert all(want.span[0] <= a < b <= want.span[1] and reading.text[a:b].strip() for a, b in want.said)


def test_rotating_entrance_reverses_local_right_and_keeps_world_z() -> None:
    entrance, camera = GALLERY.viewpoints
    mirrored = replace(GALLERY, viewpoints=(replace(entrance, looks=(0, 0, -1)), camera))
    words = "Move the case 1 m right as seen from the entrance. Move the case 50 cm along +z."
    heads = [ground(words, "en", w) for w in (GALLERY, mirrored)]
    assert [r.meaning() for r in heads] == [{"moves": {"o-case": [-1, 0, 0.5]}}, {"moves": {"o-case": [1, 0, 0.5]}}]
    assert [r.wants[1].by for r in heads] == [(Fraction(0), Fraction(0), Fraction(1, 2))] * 2
    asked = ground("Move the case 1 m left.", "en", GALLERY)
    assert asked.question and asked.question.about == "whose-side"
    with pytest.raises(Refusal, match="STALE_REVISION"):
        reply(asked, asked.question.options[0], mirrored)


def test_nothing_else_to_protect_passes_to_planner() -> None:
    case = GALLERY.scene.by_id()["o-case"]
    world = replace(
        GALLERY,
        scene=replace(GALLERY.scene, objects=(case,)),
        timing=replace(GALLERY.timing, cues={}),
        names={},
        may_change={"o-case": GALLERY.may_change["o-case"]},
    )
    reading = ground("Move the display case 1 m along +x. Change nothing else.", "en", world)
    assert reading.status == "proceed"
    assert [(w.kind, w.ids) for w in reading.wants] == [("move", ("o-case",)), ("protect", ())]
    planned = request(reading, world, "project-1", "0" * 64, 1)
    (candidate,) = planned.task.candidates
    (op,) = candidate.ops
    assert (op.target, op.value) == ("o-case", (case.position[0] + 1, *case.position[1:]))


if __name__ == "__main__":
    results = [check.score(row, WORLDS[row["world"]]) for row in PROBES["cases"]]
    print(json.dumps(check.summary(results), indent=2))
