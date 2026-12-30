# Public engineering repair development fixtures

The manifest contains 12 seeded defects and two healthy controls. Each public case includes a reported symptom, a pre-fix program digest, a single allowed path, an independent invariant and a scripted reference repair. Unit and frame, rendering, exact cue timing, model/service data shape, stale retrieval and memory each have two seeded cases. The TypeScript, Rust and Python paths describe synthetic programs executed by the closed Python fixture interpreter.

`Case.brief()` provides the symptom, allowed path and pre-fix program. The scorer keeps expected outputs and executes the original and proposed behavior itself. Its reported outcomes separate diagnosis, reproduction, repair, regression and agreement with the reviewer. Missing vectors, unrelated paths, unchanged behavior and a repair that only works for the reported input all fail their applicable checks. A stale snapshot, known leak, unavailable fixture or conflicting reviewer is barred from scoring. The development fixture always bars held-out qualification. Refusals, timeouts, abstentions, questions and rejected reports appear in the attempt record. Unobserved wall time, peak memory and tokens remain unknown.

```sh
cd ml
uv run --locked ruff check .
uv run --locked ruff format --check .
uv run --locked mypy
uv run --locked pytest tests/engineering/repairs
```

All 12 pre-fix snapshots reproduce. The 12 reference repairs satisfy both the symptom and the independent invariant. All 12 no-op controls fail the repair, all 12 missing-assertion and all 12 all-skipped controls lack required observations, and all 12 out-of-scope changes are refused. Both healthy controls stay healthy and reject the misleading report. A separate public fixture fixes the symptom while breaking a healthy behavior, which the scorer distinguishes from regression-free repair.

The scripted reference has access to public answers. It is a fixture check. A grounded model comparison needs the actual #17 disposable broker, frozen #440 impacted tests, externally sealed cases, equal resource budgets and an independent reviewer. Real cross-language execution still needs the actual toolchains on held-out tasks. The separate pinned-product integration for #245 exercises the Rust and TypeScript workflow on one synthetic repair, and #15 exercises revoked-memory exclusion in the actual reader. Neither substitutes for the #36 50-task gate or #37 stage evidence. Revert this draft to remove the offline scorer and development manifest.
