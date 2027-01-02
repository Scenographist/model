# Advisory architecture options

Use a scoped, revision-bound [impact packet](../architecture-impact/README.md) to compare anonymous options before preparing a patch. Name the incumbent and include at least two alternatives. Each requirement, assumption, stop condition, compatibility entry and migration step references a bound edge. Contract, call and IPC edges establish interfaces. Every migration step names a bound test edge. Measurements need a witnessed test, value, unit and confirmation from the independent evidence reader for the revision pair. A witness that only names a test cannot confirm a numeric result. Absent costs, latencies and resource observations remain unknown. An effort estimate is an optional range of engineer-hours with a witnessed assumption. It stays separate from measured cost and runtime.

The comparison requires tenant isolation, exact time and reversibility. Every known consumer needs a compatibility entry. An incompatible consumer needs a paired step bound to that consumer. Each cutover must depend on every paired step. Plans list dependencies, tests, a stop condition and an undo operation with its precondition. After a partial failure, pass the recorded completed prefix to `rollback` to see the candidate undo sequence. Pass the same prefix and the independent observation reader to `assess_rollback` to get only the verified portion. A false or unavailable precondition stops the sequence before that step and records the reason. The API returns advisory options. It cannot grant permissions or execute a migration.

## Replay

```sh
cd ml
uv run --locked ruff check .
uv run --locked ruff format --check .
uv run --locked mypy
uv run --locked pytest tests/engineering/architecture
```

The development fixtures replay visual inputs, native geometry reuse, cue edits, Product API compatibility, SQL migrations, native worker lifecycle and infrastructure binding twice, with one mixed-reader failure per case. The failure rolls back the paired reader, then removes the isolated feature. The cutoff is the reader parity test before switching. The cases also exercise conflicting requirements, invalid dependency cycles, unwitnessed APIs and self-review.

The cost-only single-pass control picked option B in every anonymized fixture. B omitted tenant isolation each time. The comparison rejected B and preferred the deterministic incumbent, A, in every case. The paired failure fixtures returned the expected rollback. These constructed disagreements exercise the checks. Blind decision quality, unnecessary dependencies, human review time and total tool cost need an independent evaluator and common budgets. No provider, hardware, migration or actual cost is qualified.

The replay uses synthetic witnesses with stable model and product revision labels. The actual #440 Git-object replay at the supported product pin still reports blocked coordinate, renderer and clock boundaries. Add owner-witnessed edges before using the comparison for an actual product proposal. Revert this draft to remove the comparison and its public fixtures.
