# Product compatibility: the pin against newer revisions

Run on 26 December 2026. **The pin did not move.** The last section says what a move needs. [A newer comparison](native-migration/product-parity.md) has today's product main.

| | Commit | Files |
| --- | --- | --- |
| Pin | `0c3769060f444938eb1e9a7a3e7d8a85b444665f` | 2,681 |
| Candidate | `6d209544e2947fe2b3e80f5a2bac23f5bc0fc7a7` | 3,035, and 1,145 commits later |

## What was run

The whole suite of this repository at `84933b5`, through the product test program of [pull request 159](https://github.com/Scenographist/model/pull/159) at `0b90304`, on Linux with Node 22.24.0 and Bubblewrap 0.9.0. Both checkouts were clean and had their locked packages. For the candidate, a throwaway copy named it in the lock and wherever else the pin is written. That copy was never committed.

| Product | Tests | Passed | Failed | Skipped |
| --- | --- | --- | --- | --- |
| Pin | 3,014 | 3,010 | 0 | 4 |
| Candidate | 3,010 | 2,953 | 53 | 4 |

51 tests fail for a reason of their own. The other two are the tests around them.

The four skips, the same on both:

| Skipped test | Reason |
| --- | --- |
| `refuses on this host when its sandbox is missing` | The host has the sandbox, so there is nothing to refuse |
| `a software-rasterized viewport repeats, …` | `SCENO_PLAYWRIGHT` is not set |
| `the golden film scenes fill the frame as worked out by hand, and repeat` | The same |
| `the renderer draws the hand-worked numbers` | The same |

The last three were then run with `SCENO_PLAYWRIGHT` set, and pass on both revisions. The program of pull request 159 does not list the last two yet, so its run at the pin ends with exit code 1.

## The 51 failures, by class

| Class | Tests | Which |
| --- | --- | --- |
| Actual API incompatibility | 2 | A new agent tool, and a changed rule |
| Schema incompatibility | 3 | Curriculum, scene registrations, a storage migration |
| Changed test fixtures | 36 | One cause: a third browser shard |
| Changed expected values | 10 | Counts, line numbers, a sentence, and evidence that names the commit |
| Changed test helper | 0 | One, and it hides the curriculum failure above |
| Missing runtime dependency | 0 | |
| Missing isolation | 0 | |
| Actual regression | 0 | None found |

| Test file | Tests | What changed | What a new pin needs |
| --- | --- | --- | --- |
| `tests/evaluation/contracts/product-parity.test.ts` | 1 | **API.** `specialists.mjs` has a new agent tool, `calculate`, bound to a list of functions | Decide whether tasks here may use it. Then the tool list |
| `tests/production/simulation/product.test.ts` | 1 | **API.** `domain-envelopes.md` now accepts `scenographist.render-sim-oracle/1` after a replay. It refused it before | Decide whether `src/production/simulation` offers it. Then the test |
| `tests/research/gaps/gaps.test.ts` | 1 | **Schema.** `curriculum/v1` needs `mastery.minLowerBound`. A v0 curriculum gets a report with problems and no rows, so no gap is found. The test first fails in its helper, which leaves out folders below `scripts/intelligence` | The helper's pattern, and a v1 curriculum in the test. Whoever calls `fromCurriculum` must also look at the problems of the report, because an empty list looks like no gap |
| `tests/scene/contract/contract.test.ts` | 1 | **Schema.** A new registration, `lens-av-comparison`, and another schema for `lens-experience` | Review, then a new report |
| `tests/cloudflare/inventory/state-map/schema.test.ts` | 1 | **Schema.** A third migration with the Durable Object `WithdrawalLog` | Review, then expected values |
| `tests/ci/bundle.test.ts` | 35 | **Fixtures.** Browser tests run in three parts, not two. A plan with two is refused, as it should be | A third part in `tests/ci/helpers.ts`. One count then changes from 3 to 4 |
| `tests/review/outbox.test.ts` | 1 | **Fixtures.** The same | The same |
| `tests/cloudflare/inventory/worker-map/config.test.ts` | 1 | The binding `WITHDRAWAL_LOG` | Expected values, with the migration above |
| `tests/scene/fixtures/fixtures.test.ts`, `regressions.test.ts` | 3 | Each case names the product commit, so every locked digest changes | Successor versions, reviewed by a person. The lock forbids edits |
| `tests/spatial/geometry/product.test.ts`, `topology.test.ts` | 3 | The stored evidence names the old commit | Produce it again |
| `tests/evaluation/readiness/readiness.test.ts` | 1 | The sentence about `L1.symbols` in `qualification-levels.md` | Read the new document. Then the recorded state |
| `tests/assistant/assistant.test.ts` | 1 | Lines in `SceneGraph.ts` moved | Expected values |
| `tests/product/inventory.test.ts` | 1 | The number of files | Expected value |

With the helper, the curriculum and the third part changed in the throwaway copy, `gaps.test.ts` passes, and only the count is left in `bundle.test.ts`. These causes therefore hide nothing else.

## Changes that no test fails for

- **`admission.mjs`** can now hold its ledger against a checkpoint outside its directory, so an older copy that is put back is refused. It also locks the ledger while it writes. All admission tests here pass on both. Without a checkpoint, a restored copy makes a revoked approval count again, so a reader here should ask for one.
- **`generation-sync.mjs`** refuses a store that was put back to earlier bytes.
- **`model-admission.mjs`** is new, with a document `model-admission/v1`. Its only purpose is `qualification`, it needs the owner's approval of its digest, and the product says that no model has been approved. It is not a subject of admission/v1, so `authorizes` stays `false` here.
- **`domain-receipt/v2`** is accepted beside v1. Decide whether readers here accept it.
- **`shared/scene.ts`**: batches may carry a command id, and repeated violations are merged. `shared/export` changed too. Read [receiver-profiles.md](receiver-profiles.md) against both.

## The geometry defect

The mesh oracle is `1.1.0` on both revisions, and gives the same 7 wrong verdicts and 30 other differences on the cases in `src/spatial/geometry/topology-cases.ts`. Product pull request 1053 at `d6977f68e95876e2fe05a869aeb227af1ee2f12a` has oracle `2.0.0`, with **0 and 0**. It is not in product main (`76a14e65`). So a move to the candidate would not fix [issue 61](https://github.com/Scenographist/model/issues/61).

## Proposal for moving the pin

Nothing here is decided. Every step stops at a person.

1. The product merges pull request 1053. The new pin is a commit of product main that contains it, not the candidate above.
2. Repeat this comparison at that commit. A cause that is not in the table stops the move.
3. People decide: the tool `calculate`, the simulation rule, `domain-receipt/v2`, and the checkpoint for the admission ledger. Somebody reviews the scene registrations and the storage migration.
4. One pull request changes the lock, `src/product/pin.ts`, `src/memory/product.ts`, `src/evaluation/commissioning/preflight.ts`, `contracts/scene-compatibility.json`, `contracts/cloudflare/inventory/graph/preview.json` and the rows above. Both geometry evidence files are produced again and then expect 0 wrong verdicts. `docs/evidence/render-receipt.json` (pull request 191) names the pin too, so it is made again. A pin after `7068ed70` also changes `tests/production/simulation/product.test.ts`, because the product then accepts `domain-receipt/v2`. The scene cases get successor versions.
5. It is merged only with no failure, every skip listed by name, and a review by somebody else than its author.

To go back, revert that pull request. Until it is merged, a checkout of any other commit is refused as `revision-mismatch`.

## To repeat it

```bash
SCENO_PRODUCT_PATH=/path/to/scenographist SCENO_PRODUCT_MODULES=/path/to/scenographist npm test
```

```bash
SCENO_PRODUCT_PATH=/path/to/scenographist node bin/run.mjs src/spatial/geometry/topology-evidence.ts d6977f68e95876e2fe05a869aeb227af1ee2f12a
```

The checkout has to be clean, at the revision that the lock names, with its locked packages. See [the traceability page](foundation-traceability.md#tests-that-ci-skips).
