# Verify authored obligations on the after-scene

Issue #387. The opt-in planner adapter binds obligations to the frozen project, scene revision, document, brief, timing and permission epoch. Each obligation carries its source span, target and applicable frame and units. A custom tolerance requires a source. The ranker receives only alternatives whose after-scene satisfies the obligations. A final check replays the operation bytes and verifies the live revision before exposing a proposal. Cues remain a whole-brief manual handoff.

The incumbent reading bridge preserves exact world-axis positions, clock times, supported protected fields, exact gaps and facing a scene object. The fixture verifier also handles absolute lower-edge height, relative height, centre distance, horizontal edge gap, yaw and a common parent frame. A missing slot asks a focused question. A world-space requirement on a nested object, a viewpoint aim outside the scene-object representation, a missing tolerance source or unrepresented physics stays open for manual handling. Product validation and authority still apply.

Model base `e0468a31979646708df6bd526796991e26bd75fd`. Product pin `0c3769060f444938eb1e9a7a3e7d8a85b444665f`. Tests use synthetic objectives and alternatives. Twenty-four authored minimal pairs cover exact axes and unit conversion, lower-edge and relative heights, centre distance, edge gap, and protected material. The "wrong height" test first offers a locally feasible height under the old path and then withholds it. A native cue check retains the whole mixed handoff.

The separately recorded #352 arm from merge `466c4e0c` was replayed against the existing independent judge. The historic forest lantern candidate leaves its lower edge at zero and is rejected by the new requirement. The correct gallery move and whole storm handoff remain correct. Three authored prompts still need more information or a richer adapter. This compares the original recorded choices and adds explicit authored checks; it is not raw-language qualification of nine prompts. The three measured checked paths took about 1.3 ms median and 2.6 ms at p95 with about 19 MiB process peak RSS.

```sh
cd ml && uv run --locked pytest tests/planner/test_obligations.py
```

To replay the public historical choices, extract `docs/ml/evidence/outcome-arms.json` and `contracts/evaluation/scene-outcomes/typed.v1.json` from the exact #352 merge with `git show`. Pass them to `uv run --locked python -m tests.planner.obligation_replay --receipt <receipt> --typed <typed-fixture>` from `ml/`.

Revert the isolated module and its tests to disable this opt-in path. Production admission and independent language and planner review remain separate.
