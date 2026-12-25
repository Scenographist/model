# Product compatibility: the pin against product main

A trial on 25 December 2026. **The pin did not move**, and this does not propose to move it yet.

| | Commit |
| --- | --- |
| Pin | `0c3769060f444938eb1e9a7a3e7d8a85b444665f`, 2,681 files |
| Product main | `c6376331571a555799a2dfd069d705c2d3f6816a`, 2,882 files, 776 commits later |

Product pull requests 873 (symbol coverage) and 936 (admission) are both in product main.

## What was run

The whole suite of this repository at `ff63b10`, on Linux with Bubblewrap, against clean checkouts with their locked packages. For the second run a throwaway copy named product main in the lock and in every place that holds the pin. Nothing of that copy was committed.

| Product | Passed | Failed | Skipped |
| --- | --- | --- | --- |
| Pin | 2,526 | 0 | 3 |
| Product main | 2,484 | 46 | 3 |

The three skipped tests do not need the product. The count for the pin comes from two runs: 2,513 in the first, and the five test files that lacked packages in the second.

## What stayed the same

`admission.mjs`, `authority.mjs` and `generation-sync.mjs` have the same bytes. All admission tests pass on both. So admission/v1 still has no subject for a checkpoint.

Of the nine locked interfaces, `scene-history.ts`, `engineering-graph.ts`, `registrations.ts` and `units.ts` did not change. `package-lock.json`, `repo-graph.ts`, `scene.ts`, `SceneGraph.ts` and `wrangler.toml` did.

## What fails, by cause

None of the causes is in `src/`.

| Test file | Cause | What a new pin needs |
| --- | --- | --- |
| `tests/research/gaps/gaps.test.ts` | The product has a new file, `calculators.mjs`. It imports from folders below it, and the test helper takes only the top folder | A wider pattern in `tests/research/product-modules.ts` |
| `tests/ci/bundle.test.ts`, `tests/review/outbox.test.ts` | The product runs its browser tests in three parts, not two. The test plan has two and is refused, as it should be | Test data |
| `tests/cloudflare/inventory/worker-map/config.test.ts`, `state-map/schema.test.ts` | A new Durable Object, `WITHDRAWAL_LOG`, and one more migration | Review, then expected values |
| `tests/scene/contract/contract.test.ts` | New comparison lens and changed schema digests in the scene registrations | Review, then a new report |
| `tests/spatial/geometry/product.test.ts` | The stored evidence names the old pin | Produce it again |
| `tests/production/simulation/product.test.ts` | The product changed a rule, not only a sentence: `docs/intelligence/domain-envelopes.md` now accepts `scenographist.render-sim-oracle/1` after a replay, and refused it before | Decide whether `src/production/simulation` should offer it. Then the test |
| `tests/assistant/assistant.test.ts` | Four line numbers in `SceneGraph.ts` moved | Expected values |
| `tests/product/inventory.test.ts` | 2,882 files, not 2,681 | Expected value |

The exporters in `shared/export` and four lines of `shared/scene.ts` changed too, and no test fails for it. The profiles in [receiver-profiles.md](receiver-profiles.md) have to be read against them.

Also new in the product and read by no test here: `domain-receipt/v2` beside v1, and a schema for collections. The product's validator now accepts a v2 receipt. Before the pin moves, somebody has to decide whether readers here accept v2.

## Moving the pin

One pull request has to change the lock, `src/product/pin.ts` and the other places that hold the commit, together with the rows above. A person has to review the scene and storage changes. Until then a checkout of product main is refused as `revision-mismatch`.

To repeat it, make a clean checkout of the product at the commit and see [the traceability page](foundation-traceability.md#tests-that-ci-skips).
