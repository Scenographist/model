# Brief grounding development replay

Run against Model base `e0468a31979646708df6bd526796991e26bd75fd`. The incumbent is the merged #365 and #394 reader. The #369 implementation has its own comparison corpus. The supported Product pin is `0c3769060f444938eb1e9a7a3e7d8a85b444665f`, where `shared/intent-eval/score.ts` has Git blob `c123181d3cbd9d4bc9c7abf758e58b74a69e5df1`.

## Results

| Replay | Exact | Proceed / ask / refuse evidence |
| --- | ---: | --- |
| Incumbent, three existing suites | 223/262 | Zero false proceeds. Entity, frame and quantity each 78/93, relation 29/37, cue 24/27. |
| Published gallery routes | 12/12 | Two proceed, six ask, four refuse. The two distances produce the same move. |
| Authored English and French development probes | 15/23 | Seven proceed as intended and zero false proceeds. Entity, frame and quantity each 5/5, relation 1/1, cue 2/2. |
| #369 comparison-only development corpus | 197/197 | Zero false proceeds on that implementation's own corpus. |

For the 262 existing cases the native planner proposed 72, held 24 complete cue requests for a person and abstained on another 28. No proposed or held edit produced a different scene from its recorded label. The native solver built from the refreshed base had SHA-256 `65aab8747e1dffbe979d296c36b998593b1a55bc9f2826525fdba12edb2853f2`.

The 23 authored probes took 1.04 ms p50 and 1.64 ms p95 with a maximum serialized reading of 578 bytes and process peak RSS of 26.0 MiB. The 262-case replay took 0.90 and 1.09 ms with a maximum of 678 bytes. These are shared Linux x86-64 timings on Python 3.13.5. The comparison reader ran at 11.57 and 19.07 ms with a maximum of 1,435 bytes on its different development corpus.

The new authored labels ask for clarification on open design requests. Six examples asked about a different field and two refused. The failures include the brief for a French floor plan, 12-second fades, the meaning of 5D, color grade and VR/AR. The mixed outcomes are recorded as disagreements. The unsupported proposals never reach planning. Separately, a 12-second start for a known cue is supported by the reader and still requires the existing whole-brief human handoff.

The tests also cover foreign and locked objects, repeated names and a stale viewpoint. Reversing the entrance reverses the relative x component while leaving the world-z movement unchanged. A protection over an empty set used to raise `IndexError` in the planner adapter. The reader can now pass a valid move with this protection, including a scene that only contains the object being moved.

## Reproduce

From `ml/`:

```sh
uv run --locked python -m tests.brief.test_session18_probes
uv run --locked pytest tests/brief/test_session18_probes.py
uv run --locked python -m scenographist_ml.brief.check --solver ../native/target/release/sceno-native
uv run --locked python -m scenographist_ml.brief_comparison.evaluate --set dev
```

The 12 published probes reproduce public routes from #340. The English and French labels are authored synthetic development annotations. Independent language qualification and Product proposal integration remain open under #447 and #387.
