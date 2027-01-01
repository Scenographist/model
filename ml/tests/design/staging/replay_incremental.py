"""Reproduce the staging comparison with the separately reviewed #554 code available."""

from dataclasses import replace
from importlib import import_module

from scenographist_ml.canonical import canonical, digest_of, parse_json
from scenographist_ml.design.staging.handoff import prepare

from .test_handoff import brief, current, grant, score


def main() -> None:
    incremental = import_module("scenographist_ml.evaluation.cue_incremental")
    fast = incremental.Incremental()
    witnesses = []
    cases = (
        (7, 24_000, False, 12, "nothing"),
        (8, 24_001, False, 12, "nothing"),
        (9, 24_000, True, 12, "nothing"),
        (10, 26_000, False, 13, "manual"),
        (11, 24_000, False, 12, "nothing"),
    )
    for revision, other_tick, collision, start, verdict in cases:
        draft = brief()
        scene = {**score(camera_tick=other_tick, collision=collision), "revision": revision}
        draft = replace(draft, cues=(replace(draft.cues[0], end=start), replace(draft.cues[1], start=start)), score=scene)
        admitted = replace(grant(draft), revision=revision)
        report = prepare(draft, admitted, current(admitted))
        source = parse_json(canonical(draft.score))
        receipt = incremental.Scope(
            admitted.project, admitted.scene, revision, digest_of(source), admitted.grant_sha256, admitted.policy_sha256
        )
        request = {
            "schema": "sceno.model.cue-request/v1",
            "base": {"projectId": receipt.project, "sceneId": receipt.scene, "revision": receipt.revision, "sha256": receipt.scene_sha256},
            "cues": [
                {"cue": "reveal", "at": {"value": start, "unit": "frame", "rate": [24, 1]}},
                {"cue": "standby", "at": {"value": 0, "unit": "frame", "rate": [24, 1]}},
            ],
        }
        got = fast.evaluate(source, request, None, None, scope=receipt, current=lambda: receipt)  # noqa: B023 - synchronous verification
        assert got.report == report.timing and report.timing["verdict"] == verdict, witnesses
        witnesses.append({"revision": revision, "state": report.state, "timingSha256": got.report["sha256"], "path": got.mode})
    print(canonical(witnesses))


if __name__ == "__main__":
    main()
