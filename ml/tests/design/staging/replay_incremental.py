"""Reproduce the staging comparison with the separately reviewed #554 code available."""

from dataclasses import replace
from importlib import import_module

from scenographist_ml.canonical import Json, canonical, digest_of, parse_json
from scenographist_ml.design.staging.handoff import Brief, prepare

from .test_handoff import brief, current, grant, retimed, score


def main() -> None:
    incremental = import_module("scenographist_ml.evaluation.cue_incremental")
    fast = incremental.Incremental()
    witnesses: list[Json] = []
    original = brief()
    cases: list[tuple[int, Brief, int, int, str, str]] = []
    for revision, other_tick, collision, start, verdict, state in (
        (7, 24_000, False, 12, "nothing", "manual"),
        (8, 24_001, False, 12, "nothing", "failed"),
        (9, 24_000, True, 12, "nothing", "failed"),
        (10, 26_000, False, 13, "manual", "manual"),
        (11, 24_000, False, 12, "nothing", "manual"),
    ):
        score_scene = score(camera_tick=other_tick, collision=collision)
        schedule = (replace(original.cues[0], end=start), replace(original.cues[1], start=start))
        cases.append((revision, replace(original, cues=schedule, score=score_scene), 0, start, verdict, state))
    cases.extend(
        (
            (12, retimed(second_start=13), 1, 13, "manual", "manual"),
            (13, retimed(second_start=14), 1, 14, "manual", "failed"),
        )
    )
    for revision, originally_authored, standby_start, start, verdict, state in cases:
        route = originally_authored.route_question
        if route is not None:
            geometry = route["scene"]
            assert isinstance(geometry, dict)
            route = {**route, "revision": revision, "scene": {**geometry, "revision": revision}}
        draft = replace(originally_authored, score={**originally_authored.score, "revision": revision}, route_question=route)
        admitted = replace(grant(draft), revision=revision)
        report = prepare(draft, admitted, current(admitted))
        source = parse_json(canonical(draft.score))
        receipt = incremental.Scope(admitted.project, admitted.scene, revision, digest_of(source), admitted.grant_sha256, admitted.policy_sha256)
        request = {
            "schema": "sceno.model.cue-request/v1",
            "base": {"projectId": receipt.project, "sceneId": receipt.scene, "revision": receipt.revision, "sha256": receipt.scene_sha256},
            "cues": [
                {"cue": "reveal", "at": {"value": start, "unit": "frame", "rate": [24, 1]}},
                {"cue": "standby", "at": {"value": standby_start, "unit": "frame", "rate": [24, 1]}},
            ],
        }
        got = fast.evaluate(source, request, None, None, scope=receipt, current=lambda: receipt)  # noqa: B023 - synchronous verification
        assert got.report == report.timing and report.timing["verdict"] == verdict and report.state == state, witnesses
        witnesses.append({"revision": revision, "state": report.state, "timingSha256": got.report["sha256"], "path": got.mode})
    print(canonical(witnesses))


if __name__ == "__main__":
    main()
