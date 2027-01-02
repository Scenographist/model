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

## Completion and visibility

The bounded reader's sightline and occlusion statements now survive into the obligation contract. The gate uses the existing straight-line check against solid scene bounds. It abstains for nested occluders whose world transforms the check cannot resolve. Complete object protections compare all stored fields and reject changes to an ancestor frame that would move the protected object. A visibility-only request can return `satisfied` with the measured scene digest if the frozen scene meets the requirement, hard constraints and any exact cue objective. A missing measurement, authorization change, or unresolved hard constraint prevents that result. The decision digest describes a verified scene or hypothetical after-scene. Product still owns applying the proposal and any manual cue handoff.

The paired development replay uses 12 original written gallery and stage cases. It compares the deterministic reader with the same reader supplied with unique matches from the typed `scene.find` tool over a synthetic authorized alias catalog. Both arms use the obligation gate. Independently authored expected positions, yaw, protection and cue ticks are compared with the replayed scene and exact handoff. The unavailable asset, ambiguous lookup, condition, contradiction, missing amount and locked object all have expected stop reasons. The fixture contains no external research or learned artifact.

| Arm | Correct outcomes | Valid edits or handoffs | Correct stops | Steps per valid outcome | Tool calls | Model tokens |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| Deterministic | 11/12 | 5/5 | 6/6 | 1.6 | 0 | 0 |
| Scene lookup assisted | 12/12 | 6/6 | 6/6 | 1.5 | 2 | 0 |

A separate two-room fixture verifies the complete edit for 50 cm and 250 mm moves, and withholds it when the second room is too narrow.

One synthetic alias lookup avoided an extra question. The ambiguous lookup still required clarification. These cases measure the bounded adapters on public fixtures. General retrieval performance and foundation-model quality require separate evidence. Runtime and learned-ranker authority remain unreviewed, so both model-backed arms are blocked.

```bash
cd ml
PYTHONPATH=src uv run --locked python -m tests.planner.measure_brief_plans
```

This replay is based on Model `a45a6c4cb31b1f1bc0378f46db27598a70ca2650` and uses the existing Product contract pin `0c3769060f444938eb1e9a7a3e7d8a85b444665f`. It evaluates in-process proposals and has no Product write path. Revert this isolated change to restore the previous opt-in adapter.
