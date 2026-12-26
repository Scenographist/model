# The product pin against today's product

Issue #214. Run on 26 December 2026. **The pin did not move.** This page follows [the earlier comparison](../product-compatibility.md) with a newer candidate, and adds what native compute needs to know.

| | Commit | Files |
| --- | --- | --- |
| This repository | `42bf2e533b61aeea62765c919a43f06a724b6461`, with [pull request 249](https://github.com/Scenographist/model/pull/249) | |
| Pin | `0c3769060f444938eb1e9a7a3e7d8a85b444665f` | 2,681 |
| Candidate, product main on that day | `fc301ba131ee00d04d3dac59795a188d61896a15` | 3,238, and 3,594 commits later |

## Result

| Product | Tests | Passed | Failed | Skipped |
| --- | --- | --- | --- | --- |
| Pin | 3,597 | 3,592 | 0 | 5 |
| Candidate | 3,597 | 3,531 | 60 | 6 |

Without pull request 249, one test fails at the pin: `tests/assistant/integration.test.ts`, about a prompt that is too long.

**Skipped on both:** the sandbox is there, so the test for a missing one has nothing to do; `SCENO_RECEIVERS` is not set; and the product has no `mesh.unionVolume`, `mesh.intersectionVolume` or `polygon.offsetArea`. **Skipped on the candidate only:** the golden scenes drawn wrong on purpose. The stored receipt names the pin, so there is nothing to compare with.

## The 60 failures

| Class | Tests |
| --- | --- |
| The product accepts or needs something new | 6 |
| Test fixtures here are older than the product | 36 |
| Stored evidence names the commit | 12 |
| Expected values moved | 4 |
| Tests that only contain other failing tests | 2 |
| The product got worse | 0 found |

| Test file | Tests | What changed | What a new pin needs |
| --- | --- | --- | --- |
| `tests/evaluation/contracts/product-parity.test.ts` | 1 | **New.** Agent tool `calculate` | A person decides whether tasks here may use it |
| `tests/production/simulation/product.test.ts` | 1 | **New.** The product accepts simulation payloads that it refused before | A person decides whether this repository offers them |
| `tests/research/gaps/gaps.test.ts` | 1 | **New.** A curriculum needs `mastery.minLowerBound`. The test stops earlier, in a helper that does not copy subfolders | The helper, then a v1 curriculum |
| `tests/scene/contract/contract.test.ts` | 1 | **New.** Registration `lens-av-comparison`, and another schema for `lens-experience` | Review, then a new report |
| `tests/cloudflare/changes/dev-release/product-conformance.test.ts` | 1 | **New.** Health codes `SMOKE_SCHEMA` and `SMOKE_PAGE_HEADERS`. A receipt with one of them is refused here | Two names in `HEALTH_CODES` |
| `tests/multimodal/route.test.ts` | 1 | **New.** The route now loads `cloudflare:workers`, which our loader refuses | A stand-in for that one module in the test |
| `tests/ci/bundle.test.ts`, `tests/review/outbox.test.ts` | 36 | **Fixtures.** Browser tests run in three parts, not two | A third part in `tests/ci/helpers.ts`. One count goes from 3 to 4 |
| `tests/scene/fixtures/` (3 files) | 6 | **Evidence.** Every locked digest includes the product commit | Successor versions, reviewed by a person. The lock forbids edits |
| `tests/spatial/geometry/` (2 files) | 4 | **Evidence** | Produce it again |
| `tests/evaluation/regression/regression.test.ts` | 1 | **Evidence** | Produce it again |
| The same file | 1 | **Moved.** The rule for storage keys is now `ownsKey` in `worker/lib/storage-keys.ts`. The five answers are the same | The pattern that finds the rule |
| `tests/production/render/receipts.test.ts` | 1 | **Evidence** | Produce it again |
| `tests/evaluation/readiness/readiness.test.ts` | 1 | **Moved.** The sentence about `L1.symbols` | Read the new document, then the recorded state |
| `tests/assistant/assistant.test.ts` | 1 | **Moved.** Lines in `SceneGraph.ts` | New lines |
| `tests/product/inventory.test.ts` | 1 | **Moved.** 3,238 files, not 2,681 | The number |

**No second failure is hidden behind these.** In the throwaway copy the third part, the two health codes, the stand-in module and the key rule were changed. Then all of those tests pass, apart from the count and the digest that the table names. The curriculum was not tried again; the earlier comparison did that, with the same result.

## The contracts that native compute depends on

| Contract | On the candidate | Same on both sides? |
| --- | --- | --- |
| Model service, `contracts/model-service/contract.v1.json`, SHA-256 `d4818c9e…f10b01` | All tests here pass | **No.** The product has no copy of it and no client for it. Only this repository tests it. The product issues #1169 to #1171 have to add both |
| Scene operations, `shared/scene.ts` | Reports of registrations and one lens schema differ. Edits, refusals and questions about scenes pass | After a review of the new registration |
| Runtime admission, `admission/v1` | All tests here pass | Yes. The product's ledger can now be held against a checkpoint outside it. Without one, a restored older copy makes a revoked approval count again |
| `model-admission/v1`, new in the product | Not read here. It names weights, runtime program and libraries by SHA-256, and has one purpose, `qualification` | Not yet. #219 should read this document and not invent a second one |
| `scenographist.ranker-artifact/v1`, in `shared/ranker/` on both | Not read here. It binds weights to code, data and vocabulary, and checks each proposal against the scene | Not yet. #243 has to write this manifest |
| Jobs of the native agent, `native/agent/` | 39 files changed there. `src/production/compute` is a contract of its own and does not read them | Not compared. #225 and #244 need that comparison before a real worker |

`polygon-clipping` is no longer a package of the product. A test program that reads the pin's locked packages cannot run the candidate; the throwaway copy had the candidate's own lock.

## Repeated faces, issue 61

Checked by running the product's oracle on the 30 cases with answers counted by hand, and on 3,000 random meshes.

| Product | Oracle | Wrong verdicts | Other differences |
| --- | --- | --- | --- |
| Pin | 1.1.0 | 7 | 30 |
| Candidate | 2.0.0 | **0** | **0** |

So a move to a commit like the candidate repairs [issue 61](https://github.com/Scenographist/model/issues/61). Of the 100 geometry cases, the same 90 pass and 10 have no such operation. One answer to a question without an answer changed: the shared area of a square and a polygon that crosses itself is now 0, and was 0.5. Neither is right, because such a polygon has no inside. The product should refuse it.

## Moving the pin

Nothing here is decided. A move is a pull request of its own.

1. A person decides on `calculate`, the simulation payloads and the checkpoint of the admission ledger, and reviews the scene registrations.
2. Take the product's main of that day, and repeat this comparison. A cause that is not in the table stops the move.
3. One pull request changes the lock and the other files that name the pin, the rows above, and the stored evidence. The scene cases get successor versions.
4. It is merged with no failure, every skip named, and a review by somebody else than its author.

**To go back,** revert that pull request. Until it is merged, any other product commit is refused as `revision-mismatch`.

## To repeat it

At the pin, about 5 minutes:

```bash
node bin/run.mjs scripts/product-tests.ts /path/to/scenographist
```

The oracle alone, at any commit that the clone has:

```bash
SCENO_PRODUCT_PATH=/path/to/scenographist node bin/run.mjs src/spatial/geometry/topology-evidence.ts fc301ba131ee00d04d3dac59795a188d61896a15
```

For the candidate, make a throwaway worktree. Put the candidate's commit and files into `contracts/product-lock.json`, and the commit wherever `git grep 0c3769060f44` finds it in `src` and `contracts`. Never commit that copy.

## Limits

One run on one Linux machine with Node 22.24.0. It shows where the tests notice a difference, not that nothing else changed. No product code was changed, and no service was called.
