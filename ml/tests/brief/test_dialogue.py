from collections.abc import Mapping
from dataclasses import replace
from typing import Any, cast

import pytest

from scenographist_ml.brief.dialogue import resolve
from scenographist_ml.brief.request import request
from scenographist_ml.context.product_session import Scope

from .dialogue_replay import FIXTURES, MODES, Case, cases, exact, fixture

CASES = cases()


@pytest.mark.parametrize("case", CASES, ids=lambda c: c.name)
def test_authorized_dialogue_and_ablation(case: Case) -> None:
    for mode in MODES:
        got = case.run(mode)
        if mode in {"full", "compressed"}:
            assert exact(case, got), got
        else:
            assert got.status != "proceed", got
        if got.status == "proceed":
            assert got.reading is not None and got.binding == case.binding
            assert got.reading.world == case.binding.world
            assert got.steps[-1].turn == case.last
            for step in got.steps:
                assert step.sha256 == case.links[step.turn].sha256
                for edit in step.edits:
                    a, b = edit.source
                    assert 0 <= a < b <= len(case.original[step.turn])
            # This is the existing proposal-side handoff. Product still owns admission and state changes.
            planned = request(got.reading, case.world, case.binding.scope.project, "a" * 64, 1)
            assert planned.task.scene == case.world.scene


def tagged(tag: str) -> Mapping[str, Any]:
    return cast(Mapping[str, Any], next(row for row in FIXTURES["families"] if row["id"] == tag))


def test_required_ancestor_dropped_to_fit_budget_is_refused() -> None:
    case = fixture("gallery", tagged("equivalent"))
    got = case.run("compressed", 0)
    assert got.status == "refuse" and got.reason == "SESSION_BUDGET"


def test_refuse_when_mandatory_ledger_and_current_question_do_not_fit() -> None:
    case = fixture("gallery", tagged("equivalent"))
    case.projection.manifest["budget"]["maxInputTokens"] = 1
    got = case.run("compressed")
    assert got.status == "refuse" and got.reason == "SESSION_BUDGET"


def test_actor_lease_changed_while_reading() -> None:
    case = fixture("gallery", tagged("equivalent"))
    calls = iter((case.binding, replace(case.binding, actor="someone-else")))
    got = resolve(case.projection, case.links, case.world, lambda: next(calls), case.permitted.intersection, history=400)
    assert got.status == "refuse" and got.reason == "STALE_BINDING" and got.reading is None


def test_withdrawal_between_compaction_and_final_release() -> None:
    case = fixture("stage", tagged("citeable"))
    calls = iter((case.permitted, case.permitted, case.permitted, frozenset()))
    got = resolve(case.projection, case.links, case.world, lambda: case.binding, lambda _: next(calls), history=400)
    assert got.status == "refuse" and got.reason == "ACCESS_WITHDRAWN" and got.steps == ()


def test_deleted_and_recreated_object_id_cannot_answer_old_question() -> None:
    case = fixture("film", tagged("clarify-object"))
    deleted = replace(case.world.scene, objects=tuple(o for o in case.world.scene.objects if o.id != "right"))
    assert "right" not in deleted.by_id()
    recreated = replace(deleted, revision=deleted.revision + 2, objects=case.world.scene.objects)
    world = replace(case.world, scene=recreated)
    binding = replace(case.binding, world=world.digest())
    links = {**case.links, case.last: replace(case.links[case.last], binding=binding)}
    got = replace(case, world=world, binding=binding, links=links).run("compressed")
    assert got.status == "refuse" and got.reason == "STALE_BINDING"


def test_unknown_question_digest_refuses_to_fill_slot() -> None:
    case = fixture("film", tagged("clarify-object"))
    links = {**case.links, case.last: replace(case.links[case.last], question="0" * 64)}
    got = replace(case, links=links).run("compressed")
    assert got.status == "ask" and got.reason == "UNRESOLVED_SLOT"
    assert got.reading and got.reading.question and got.reading.question.about == "which-object"


def test_protected_constraint_is_still_checked_if_world_allows_edit() -> None:
    case = fixture("gallery", tagged("compound"))
    binding = replace(case.binding, protected=frozenset({"right"}))
    links = {turn: replace(link, binding=binding) for turn, link in case.links.items()}
    got = replace(case, binding=binding, links=links).run("compressed")
    assert got.status == "refuse" and got.reason == "PROTECTED"


@pytest.mark.parametrize("changed", [Scope("project-1", "foreign", 0), Scope("foreign", "session-1", 0), Scope("project-1", "session-1", 8)])
def test_foreign_session_project_or_generation_link(changed: Scope) -> None:
    case = fixture("gallery", tagged("equivalent"))
    previous, link = next(iter(case.links.items()))
    links = {**case.links, previous: replace(link, binding=replace(link.binding, scope=changed))}
    got = replace(case, links=links).run("compressed")
    assert got.status == "refuse" and got.reason == "STALE_BINDING"
