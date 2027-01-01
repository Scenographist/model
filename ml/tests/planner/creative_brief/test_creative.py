from dataclasses import replace
from pathlib import Path
from typing import Any, cast

import pytest

from scenographist_ml.brief.cases import load, worlds
from scenographist_ml.brief.check import FOLDER
from scenographist_ml.brief.world import World
from scenographist_ml.canonical import parse_json
from scenographist_ml.data.scene import SceneObject, apply_ops
from scenographist_ml.errors import Refusal
from scenographist_ml.planner.creative_brief import Alternative, Scope, clarify, draft, propose

OWNED = Path(__file__).parents[4] / "contracts/experience/planner/creative_brief"
CASES = cast(dict[str, Any], parse_json((OWNED / "development.v1.json").read_bytes()))["cases"]
WORLDS = worlds(load(FOLDER / "worlds.v1.json"))


def geometry(venue: str) -> World:
    if venue == "stage show":
        return WORLDS["stage"]
    base = WORLDS["gallery"]
    white = SceneObject("white-wall", None, "white wall", "set", "", "wall", {}, (8, 1, 7), (2, 0.2, 2), (0, 0, 0), material="white", locked=True)
    base = replace(base, scene=replace(base.scene, objects=(*base.scene.objects, white)))
    if venue == "empty room":
        return replace(base, scene=replace(base.scene, objects=()), may_change={}, names={})
    if venue == "film set":
        return replace(base, scene=replace(base.scene, discipline="film"))
    return base


def scope(world: World) -> Scope:
    return Scope("project", "designer", world.digest(), frozenset({"photo-note"}), 5)


@pytest.mark.parametrize("row", CASES, ids=lambda r: r["id"])
def test_authored_venues(row: dict[str, Any]) -> None:
    world = geometry(row["venue"])
    bound = scope(world)
    authored = draft(row["id"], row["text"], row["locale"], bound)
    result = propose(authored, world, lambda: bound, lambda *_: True)
    assert result.status == row["status"], result
    assert result.clauses == authored.clauses
    assert all(authored.text[a:b] == c.text for c in result.clauses for a, b in (c.span,))
    if result.status == "preview":
        (preview,) = result.previews
        clone = apply_ops(world.scene, preview.candidate.ops)
        assert clone.digest() == preview.after and apply_ops(clone, preview.inverse) == world.scene
    else:
        assert not result.previews
        assert result.focus in {c.id for c in authored.clauses}


def test_alternatives_and_focused_answers_keep_other_occurrences() -> None:
    w = geometry("gallery retrofit")
    bound = scope(w)
    first = draft("creative", "Affect: a quiet alternative\nMove the case 1 m left.", "en", bound)
    before = propose(first, w, lambda: bound, lambda *_: True)
    assert before.status == "ask" and before.focus == first.clauses[-1].id
    after = clarify(first, first.digest(), first.clauses[-1].id, "Move the case 1 m along +x.", bound)
    assert after.clauses[0] == first.clauses[0] and after.clauses[1].id == first.clauses[1].id
    with pytest.raises(Refusal, match="STALE_DRAFT"):
        clarify(after, first.digest(), after.clauses[1].id, "Move the case 1 m along -x.", bound)
    both = propose(after, w, lambda: bound, lambda *_: True, (Alternative("south", after.clauses[1].id, "Move the case 50 cm along +z."),))
    assert both.status == "preview" and len({p.candidate.id for p in both.previews}) == 2
    for p in both.previews:
        assert p.before == w.scene.digest() and apply_ops(apply_ops(w.scene, p.candidate.ops), p.inverse) == w.scene


def test_stale_rights_and_budget_each_stop_the_preview() -> None:
    w = geometry("gallery retrofit")
    bound = scope(w)
    d = draft("creative", "Move the case 1 m along +x.", "en", bound)
    revised = replace(w, scene=replace(w.scene, revision=w.scene.revision + 1))
    assert propose(d, revised, lambda: bound, lambda *_: True).reason == "STALE_DRAFT"
    assert propose(d, w, lambda: replace(bound, operation_limit=1), lambda *_: True).reason == "STALE_DRAFT"
    assert propose(d, w, lambda: bound, lambda *_: False).reason == "RIGHTS_CHANGED"


def test_an_unavailable_alternative_keeps_the_whole_draft() -> None:
    w = geometry("gallery retrofit")
    bound = scope(w)
    d = draft("creative", "Move the case 1 m along +x.", "en", bound)
    result = propose(d, w, lambda: bound, lambda *_: True, (Alternative("short film", d.clauses[0].id, "Make a video."),))
    assert result.status == "manual" and not result.previews and result.clauses == d.clauses


def test_no_other_object_to_protect_preserves_the_single_move() -> None:
    gallery = geometry("gallery retrofit")
    case = gallery.scene.by_id()["o-case"]
    w = replace(gallery, scene=replace(gallery.scene, objects=(case,)), names={}, viewpoints=(), may_change={case.id: gallery.may_change[case.id]},
                timing=replace(gallery.timing, cues={}))  # fmt: skip
    bound = scope(w)
    authored = draft("one-object", "Move the display case 1 m along +x. Change nothing else.", "en", bound)
    got = propose(authored, w, lambda: bound, lambda *_: True)
    assert got.status == "preview"
    assert len(got.previews[0].candidate.ops) == 1
