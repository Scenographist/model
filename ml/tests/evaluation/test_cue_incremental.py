"""Differential replay of local revisions, with independent temporal and scope assertions."""

from copy import deepcopy
from dataclasses import replace
from random import Random
from typing import Any

import pytest

from scenographist_ml.canonical import Json, digest_of, sha256_hex
from scenographist_ml.errors import Refusal
from scenographist_ml.evaluation import cue_incremental as incremental
from scenographist_ml.evaluation.cue_cases import build, dense, load
from scenographist_ml.evaluation.cue_proposals import REQUEST, check
from scenographist_ml.evaluation.cue_time import CLOCKS

GRANT = sha256_hex("synthetic read receipt")
POLICY = sha256_hex("synthetic approved offline replay policy")


def scope(scene: dict[str, Any]) -> incremental.Scope:
    return incremental.Scope(str(scene["project"]), str(scene["scene"]), int(scene["revision"]), digest_of(scene), GRANT, POLICY)


def request(scene: dict[str, Any], *wishes: dict[str, Any]) -> dict[str, Any]:
    s = scope(scene)
    return {
        "schema": REQUEST, "base": {"projectId": s.project, "sceneId": s.scene, "revision": s.revision, "sha256": s.scene_sha256},
        "cues": list(wishes),
    }  # fmt: skip


def compare(
    replay: incremental.Incremental,
    scene: dict[str, Any],
    q: dict[str, Any],
    proposal: Any = None,
    capability: Json = None,
) -> incremental.Evaluation:
    expected = check(scene, q, proposal, capability)
    receipt = scope(scene)
    fast = replay.evaluate(scene, q, proposal, capability, scope=receipt, current=lambda: receipt)
    assert fast.report == expected
    return fast


def shift(i: str, offset: int, per: int) -> dict[str, Any]:
    return {"cue": i, "by": {"value": offset, "unit": "tick", "ticksPerSecond": per}}


def test_published_reports_preserve_all_fields_on_both_clocks() -> None:
    base, cases, capability = load()
    for version in CLOCKS:
        replay = incremental.Incremental()
        for case in cases:
            if version in case.get("clocks", [1, 2]):
                scene, q, proposal = build(case, base, version)
                compare(replay, scene, q, proposal, capability)


@pytest.mark.parametrize("version", [1, 2])
def test_sixty_seeded_sequences_per_clock(version: int) -> None:
    per = CLOCKS[version]
    for seed in range(60):
        rng = Random(seed)  # noqa: S311 - fixed synthetic test seed
        scene, _ = dense(26, version)
        replay = incremental.Incremental()
        compare(replay, scene, request(scene))
        before = deepcopy(scene)
        for turn in range(5):
            scene["revision"] += 1
            cues = scene["score"]["cues"]
            idx = rng.randrange(1, len(cues) - 1)
            item = cues[idx]
            if turn == 0:
                item["trigger"]["at"] += rng.choice([-1, 1, 60])
            elif turn == 1:
                item["trigger"]["at"] = cues[idx - 1]["trigger"]["at"]
                item["order"] = -1
            elif turn == 2:
                item["changes"][0]["points"][0]["at"] += per // 2
            elif turn == 3:
                # The cue has no directly indexed rule but can change the old or the new neighbor's overlap.
                cues.insert(idx, {**deepcopy(item), "id": "inserted"})
            else:
                cues[:] = [cue for cue in cues if cue["id"] != "inserted"]
            q = request(scene, shift(item["id"], rng.choice([1, per // 10, 60]), per))
            outcome = compare(replay, scene, q)
            assert not outcome.report["automaticEditMayContinue"]
        rolled_back = compare(replay, before, request(before, shift("c0008", 1, per)))
        assert rolled_back.mode == "revision-reversed"


def arrival() -> tuple[dict[str, Any], str]:
    base, cases, _ = load()
    scene, _, _ = build(cases[0], base, 2)
    visitor = next(c["id"] for c in scene["score"]["cues"] if c["trigger"]["type"] == "zone-entry")
    return scene, visitor


def test_zone_binding_geometry_and_clocks_invalidate() -> None:
    scene, visitor = arrival()
    replay = incremental.Incremental()
    compare(replay, scene, request(scene))
    zone = next(c["trigger"]["zoneId"] for c in scene["score"]["cues"] if c["id"] == visitor)
    first = next(a for a in scene["anchors"] if a["zone"] == zone)
    scene["anchors"].insert(0, {**first, "id": "later-arrival", "at": first["at"] + 48_000})
    scene["revision"] += 1
    compare(replay, scene, request(scene, shift(visitor, 1, 48_000)))
    scene["anchors"].pop(0)
    scene["revision"] += 1
    compare(replay, scene, request(scene, shift(visitor, 1, 48_000)))
    scene["objects"][0]["position"][0] += 1
    scene["revision"] += 1
    compare(replay, scene, request(scene, shift(visitor, 1, 48_000)))
    scene["score"]["frameRate"] = {"num": 30_000, "den": 1001}
    scene["revision"] += 1
    assert compare(replay, scene, request(scene)).mode == "scope-changed"


def test_deliberately_missing_invalidation_fails_differential(monkeypatch: pytest.MonkeyPatch) -> None:
    replay = incremental.Incremental()
    scene, _ = dense(20, 2)
    compare(replay, scene, request(scene))
    monkeypatch.setattr(incremental._Rules, "dirty", lambda *_: set())
    q = request(scene, shift("c0001", 1, 48_000))
    # The independent tenth-of-a-second interval has 4,800 ticks. The shift makes that limit fail by exactly one.
    reference: dict[str, Any] = check(scene, q, None)
    assert any(f["code"] == "RULE_BROKEN" and f["detail"]["outsideTicks"] == "1" for f in reference["findings"])
    with pytest.raises(AssertionError):
        compare(replay, scene, q)


def test_refuses_untrusted_delta_expiry_and_cancellation() -> None:
    scene, q = dense(100, 2)
    s = scope(scene)
    replay = incremental.Incremental()
    with pytest.raises(Refusal, match="STALE_CUE_SCOPE"):
        replay.evaluate(scene, q, None, None, scope=s, current=lambda: None)
    wrong = replace(s, scene_sha256="f" * 64)
    with pytest.raises(Refusal, match="STALE_CUE_SCOPE"):
        replay.evaluate(scene, q, None, None, scope=wrong, current=lambda: wrong)
    live = iter((s, None))
    with pytest.raises(Refusal, match="STALE_CUE_SCOPE"):
        replay.evaluate(scene, q, None, None, scope=s, current=lambda: next(live))
    stopped = iter((False, False, True))
    with pytest.raises(Refusal, match="CUE_CHECK_CANCELLED"):
        replay.evaluate(scene, q, None, None, scope=s, current=lambda: s, cancelled=lambda: next(stopped))
    assert compare(replay, scene, q).mode == "cold"


def test_rules_order_and_public_output_are_owned() -> None:
    scene, _ = dense(30, 2)
    replay = incremental.Incremental()
    compare(replay, scene, request(scene))
    q = request(scene, shift("c0001", 1, 48_000))
    answer = compare(replay, scene, q)
    answer.report["rules"].clear()  # type: ignore[union-attr]
    compare(replay, scene, q)
    scene["rules"][0]["to"]["edge"] = "end"
    refreshed = compare(replay, scene, request(scene))
    assert refreshed.mode == "rules-changed"
    scene["rules"][0]["to"]["extension"] = True
    assert compare(replay, scene, request(scene)).mode == "unindexed"


def test_incremental_canonical_bytes_match_with_unicode_and_numeric_types() -> None:
    scene, _ = dense(12, 2)
    point = scene["score"]["cues"][0]["changes"][0]["points"][0]
    point["extra"] = {"\ue000": [-0.0, False, 0, 1.24e-9, "🎵"], "🎵": [0.0, True, 1, 1e17]}
    fragments: dict[str, str] = {}
    assert incremental._scene_digest(scene, {}, fragments) == digest_of(scene)
    scene["revision"] += 1
    point["extra"]["\ue000"][1] = 0
    assert incremental._scene_digest(scene, fragments, {}) == digest_of(scene)
    scene["rules"][0]["why"] = {1: "not a JSON object key"}
    with pytest.raises(AttributeError):
        incremental._scene_digest(scene, fragments, {})


def test_dense_request_uses_full_replay_and_leaves_prior_snapshot_intact() -> None:
    scene, q = dense(70, 2, every=1)
    replay = incremental.Incremental()
    compare(replay, scene, request(scene))
    dense_result = compare(replay, scene, q)
    assert dense_result.mode == "dense"
    assert dense_result.before_rules == dense_result.after_rules == 69
    assert compare(replay, scene, request(scene, shift("c0008", 1, 48_000))).mode == "sparse"


def test_revision_with_a_boolean_sample_does_not_reuse_an_integer_rule() -> None:
    scene, _ = dense(20, 2)
    scene["rules"][0]["from"].update(sample=1, rate=48_000)
    replay = incremental.Incremental()
    assert compare(replay, scene, request(scene)).report["verdict"] != "refused"
    scene["revision"] += 1
    scene["rules"][0]["from"]["sample"] = True
    assert compare(replay, scene, request(scene)).report["verdict"] == "refused"
