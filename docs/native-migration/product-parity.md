# The product pin against today's product

Issue #214. Run from 26 to 28 December 2026. **The pin did not move.** This page follows [the earlier comparison](../product-compatibility.md) with newer candidates, and adds what native compute needs to know.

| | Commit | Files |
| --- | --- | --- |
| This repository | `42bf2e533b61aeea62765c919a43f06a724b6461`, with [pull request 249](https://github.com/Scenographist/model/pull/249) | |
| Pin | `0c3769060f444938eb1e9a7a3e7d8a85b444665f` | 2,681 |
| First candidate, product main on 26 December | `fc301ba131ee00d04d3dac59795a188d61896a15` | 3,238 |
| **Second candidate**, product main on 27 December | `fe546ba4c7b54997eaa2a36fd10c1221aa62cb59` | 3,328, and 57 commits after the first |
| **Third candidate**, product main later on 27 December | `5fd3f6a52d572dc95ced89c4f6498ffb51f16b26` | 6 commits after the second. No file changed that this repository locks |
| **Fourth candidate**, product main at 20:08 UTC on 27 December | `f1f05eeeefe6e62fdb201136a8da9a8713a181af` | 3,356. No file changed that this repository locks |
| **Fifth candidate**, product main at the start of 28 December | `5cdf6cce46ac7e08556ed784ea062e3fcc579c99` | 3,403. Has the client of the model service. No file changed that this repository locks |
| Product main 20 minutes later | `2825de33d1200c0917f35a40f1b0e3ce670b8d1f` | Seven files of the web client changed, and nothing that this repository reads |
| **Product pull request 1478**, its merge into an older main | `16464167a3b8aa0bd4f669b3c0299cf7b7e5fe6e` | Merged since, as `cce8c410` |

## Result

| Product | Tests | Passed | Failed | Skipped |
| --- | --- | --- | --- | --- |
| Pin | 3,597 | 3,592 | 0 | 5 |
| First candidate | 3,597 | 3,531 | 60 | 6 |
| Second candidate | 3,597 | 3,531 | 60 | 6 |
| Second candidate, with the repairs below | 3,597 | 3,568 | **23** | 6 |
| Pin, with the same repairs | 3,597 | 3,592 | 0 | 5 |

The first run at the second candidate also counted two failures of the throwaway copy: a linked folder of packages, and a test that takes 35 seconds alone and passed one minute beside other work. Neither came back.

Without pull request 249, one test fails at the pin: `tests/assistant/integration.test.ts`, about a prompt that is too long.

**Skipped on both:** the sandbox is there, so the test for a missing one has nothing to do; `SCENO_RECEIVERS` is not set; and the product has no `mesh.unionVolume`, `mesh.intersectionVolume` or `polygon.offsetArea`. **Skipped on a candidate only:** the golden scenes drawn wrong on purpose. The stored receipt names the pin, so there is nothing to compare with.

### Third candidate and pull request 1478

Run with all open work of this repository merged in a throwaway copy, so there are more tests than above.

| Product | Tests | Passed | Failed | Skipped |
| --- | --- | --- | --- | --- |
| Third candidate | 4,108 | 4,015 | 24 | 67, mostly because this copy had no built Rust programs |
| Pull request 1478 | 4,096 | 4,003 | 24 | 67 |

Both fail the same 24:

- 21 are in the list of the 23 below. The other two of the 23 are counted with the tests they contain.
- `the Python side reads the same context` is new and belongs to **drift**. The stored case holds a digest of the scene's graph, and that names the product commit.
- `tests/index/product.test.ts` and `tests/execution/engineering.test.ts` ran out of their 60 seconds beside other work. Alone they pass at the third candidate, in 46 and 50 seconds. That is close to the limit, so a slower machine may fail them.

So these two gave no new cause, and the four decisions of a person below are still open.

### Fourth candidate

4,250 tests: 4,122 passed, 27 failed and 101 were skipped. Of the 27, 24 are known: the 23 below and the Python context above. The two that ran out of time passed. Three are new:

- **Changed behaviour:** sound from the side. A source 3 m to the right and 4 m ahead was at 0.6 between middle and right, and is now at 0.41. The product now spreads the angle evenly, as browsers do, and moved its own reference with it. `tests/production/simulation/product.test.ts` holds the old value, which is right for the pin. **A new pin needs the new value, and somebody has to know that old mixes sound a little different.**
- **Repaired here for both commits:** `tests/multimodal/route.test.ts`. The route now cleans its error log with a module that also belongs to a program which writes files. The test lets it load, with a file system that refuses every call. It passes at the pin and at this candidate.
- **Drift:** `tests/research/sources.test.ts` stores the commit. Written again, it passes.

The whole suite was not repeated after the repair, only these files. One signed design request went through all processes at this commit as well, see [pull request 348](https://github.com/Scenographist/model/pull/348).

### Fifth candidate, with the product's client

The code of [pull request 348](https://github.com/Scenographist/model/pull/348) in a throwaway copy, with the Rust programs, Python, a browser and the packages of the product: 4,317 tests, 4,263 passed, 32 failed, 22 skipped. Seven of the 32 were no difference of the product, and are gone:

- Two failed because the lock of the copy named the new commit and the old tree. With a right lock they pass.
- One test of the replay took it for granted that it runs at the pin. Repaired in 348.
- Four in `tests/service/product-client.test.ts` could not load the client, because it now reaches the module that also belongs to a program which writes files. Repaired in [pull request 301](https://github.com/Scenographist/model/pull/301) as in the route test: it loads, with a file system that refuses every call.

**The other 25 are the ones of the fourth candidate**: the 23 below, the Python context, and sound from the side. No new cause, no defect of the product, and the pin stays where it is.

| Class | Failed tests |
| --- | ---: |
| Model regression | 0 |
| Changed behaviour of the product: how sound from the side is spread | 1 |
| Changed contract: the interfaces and schemas in the table below | 5 |
| Old fixture or evidence that names the old commit | 17 |
| Tests that only contain other failing tests | 2 |
| Missing dependency, unsupported capability, limit of the machine | 0 |

The 22 skipped tests need Blender, a receiving application or a host without a sandbox, or one of three operations that the product lacks. The golden scenes were not compared, because their receipt names the pin.

The files that failed ran again after the repairs, not the whole suite.

## Repaired here, for the pin and the candidate

These changes pass at both commits, so they need no new pin. No check became weaker.

| Tests | What was wrong | Repair |
| --- | --- | --- |
| 36, in `tests/ci/` and `tests/review/` | Our fixtures had two browser parts. The product has three now | As many parts as the product's workflow names |
| `tests/multimodal/route.test.ts` | The route loads `cloudflare:workers`, which exists only on the platform, and `hono/cookie` | A stand-in for the first, for this test only. The second joins its list of packages |
| The same test, a second cause behind the first | **New behaviour of the receiver** since the first candidate: a file whose check was withdrawn counts as gone. Our stand-in for the database said yes to every question | It answers that question too, and the test now covers a withdrawn file |
| `tests/research/gaps/gaps.test.ts` | Our helper left out subfolders. It fails later now, see below | It copies them |

## The 23 that are left

| Class | Tests |
| --- | --- |
| Changed interface: an agent tool, health codes, simulation payloads | 3 |
| Changed schema: scene registrations, curriculum | 2 |
| Legitimate drift: stored evidence and expected places name the old commit | 16 |
| Tests that only contain other failing tests | 2 |
| Regression of the product, missing dependency, unsupported capability | 0 found |

| Test file | Tests | What changed | What a new pin needs |
| --- | --- | --- | --- |
| `tests/evaluation/contracts/product-parity.test.ts` | 1 | **Interface.** Agent tool `calculate` | A person decides whether tasks here may use it |
| `tests/production/simulation/product.test.ts` | 1 | **Interface.** The product accepts simulation payloads that it refused before | A person decides whether this repository offers them |
| `tests/cloudflare/changes/dev-release/product-conformance.test.ts` | 1 | **Interface.** Health codes `SMOKE_SCHEMA` and `SMOKE_PAGE_HEADERS`. A receipt with one of them is refused here | Two names in `HEALTH_CODES` |
| `tests/scene/contract/contract.test.ts` | 1 | **Schema.** Registration `lens-av-comparison`, another schema for `lens-experience`, and since the first candidate four kinds of equipment: `led_screen`, `loudspeaker`, `projection_surface`, `projector` | Review, then a new report |
| `tests/research/gaps/gaps.test.ts` | 1 | **Schema.** A curriculum needs `mastery.minLowerBound` | A v1 curriculum |
| `tests/scene/fixtures/` (3 files) | 6 | **Drift.** Every locked digest includes the product commit | Successor versions, reviewed by a person. The lock forbids edits |
| `tests/spatial/geometry/` (2 files) | 4 | **Drift** | Produce the evidence again |
| `tests/evaluation/regression/regression.test.ts` | 2 | **Drift.** Stored evidence. And the rule for storage keys is now `ownsKey` in `worker/lib/storage-keys.ts`, with the same five answers | Produce it again, and the pattern that finds the rule |
| `tests/production/render/receipts.test.ts` | 1 | **Drift** | Produce it again |
| `tests/evaluation/readiness/readiness.test.ts` | 1 | **Drift.** The sentence about `L1.symbols` | Read the new document, then the recorded state |
| `tests/assistant/assistant.test.ts` | 1 | **Drift.** Lines in `SceneGraph.ts` | New lines |
| `tests/product/inventory.test.ts` | 1 | **Drift.** The number of files | The number |

A cause can hide another one, as in the route above. So each repair for a new pin needs the whole run again.

## The contracts that native compute depends on

At the second candidate:

| Contract | Result | Same on both sides? |
| --- | --- | --- |
| Model service, `contracts/model-service/contract.v1.json`, SHA-256 `d4818c9e…f10b01` | All tests here pass | **Yes, on the product's main since `cce8c410`.** The contract and its shared cases are byte for byte the same, blobs `a41471fa` and `9e0480b0`. **The pin has neither** |
| Scene operations, `shared/scene.ts` and `shared/ranker/spec.ts` | Edits, refusals and questions about scenes pass. The vocabulary is `scene-ops/2026-12-11`, as at the pin | After a review of the new registrations |
| Runtime admission, `admission/v1` | All tests here pass | Yes. The product's ledger can now be held against a checkpoint outside it. Without one, a restored older copy makes a revoked approval count again |
| `model-admission/v1`, new in the product | The same document at both candidates. `src/admission/product-admission.ts` of [pull request 250](https://github.com/Scenographist/model/pull/250) reads it | Only for the purpose `qualification`. The pin does not have it |
| `scenographist.ranker-artifact/v1`, in `shared/ranker/` | The product's own check accepts the manifest that [pull request 274](https://github.com/Scenographist/model/pull/274) writes, at the pin and at the candidate, and refuses one with a field too many | Yes, in form. There are no trained weights |
| Jobs of the native agent, `native/agent/` | `gpu/worker` of [pull request 282](https://github.com/Scenographist/model/pull/282) passes 10 of 10 tests inside the candidate's own agent, on software Vulkan | **Not at the pin**, which has no `native/cloud/bundle.ts`. The worker needs a new pin |

### The product's client against the service here

`tests/service/product-client.test.ts` of [pull request 301](https://github.com/Scenographist/model/pull/301) takes the client from the product's Git objects and lets it talk to the service over a local connection. At `16464167` and at `5cdf6cce` all four tests pass:

- a command is accepted, also after the model has looked something up in the frozen scene;
- the table of a brief is accepted, and one with a wrong or an extra value is refused;
- the client refuses an altered or unsigned answer, and a script's answer when it wants a real model. The service refuses another key and another model;
- a caller who stops waiting ends the run in the service.

The model is a script in all of them. At the pin these tests are skipped, because there is no client.

**On the product's main since 28 December.** Pull request 1478 is merged. At `819c4703d422b7403d7ebbd7f6d95b8b66765702` the contract and its shared cases are the same bytes as here (`d4818c9e…f10b01`, `e9e29a21…0ef918`), and six of six tests pass. The same holds at `f8e349a0`, where the client also loads the `uuid` package. At `819c4703` it could not be loaded at first, because the product's error log now shares a module with a program that writes files. It gets a file system that refuses every call, and uses none of it. Two tests are new:

- each answer names the digest of the exact request, the model, the profile and every context item. The tokens are counted again on this side and agree, and the same bytes sent twice run once;
- when the permission ends during the run, the signed answer says so and holds no proposal, the product shows none, and the next request does not run.

**Before the product connects this client,** seen in its code at that commit:

| What | Why it matters |
| --- | --- |
| `firstPartyCommandModel` and `firstPartyBreakdownModel` make a new request id for each call | The service returns the first result only for the same id and bytes. A job that is tried again would run again. The caller has to keep the id and the request with its job |
| They return the proposal and drop `usage`, the evidence and the request digest | The product's own ledger can settle a job with them, or show what answered, only if it gets them |
| `accepts` has to be `model`, and every answer here says `fixture` | That is the switch that keeps it off. It stays until a real model is approved |

**Do both sides also read the contract alike?** Each wrote its own reader, and equal files do not show that. `tests/service/product-contract.test.ts` alters the shared request and reply in one place at a time and gives each message to both readers. Of 1,278 messages both refuse the same 1,194 and accept the same 84, with the same code. One code can differ: the service refuses text that it cannot read exactly, such as 1e308, before it looks at the contract, and the product says that it breaks the contract.

The product's own 58 tests of the client pass at `5cdf6cce`.

Its command rail ran as well, in [pull request 348](https://github.com/Scenographist/model/pull/348): one sentence becomes the edit that was worked out by hand, and 14 bad cases show nothing. The rail sends a listing without groups, parents and the digest of the document. So whoever answers it has to read the whole scene from the product, and check that it is the listed one.

`polygon-clipping` is no longer a package of the product. A test program that reads the pin's locked packages cannot run the candidate; the throwaway copy had the candidate's own lock.

## Repeated faces, issue 61

Checked by running the product's oracle on the 30 cases with answers counted by hand, and on 3,000 random meshes.

| Product | Oracle | Wrong verdicts | Other differences |
| --- | --- | --- | --- |
| Pin | 1.1.0 | 7 | 30 |
| Both candidates | 2.0.0 | **0** | **0** |

So a move to a commit like the candidate repairs [issue 61](https://github.com/Scenographist/model/issues/61). Of the 100 geometry cases, the same 90 pass and 10 have no such operation. One answer to a question without an answer changed: the shared area of a square and a polygon that crosses itself is now 0, and was 0.5. Neither is right, because such a polygon has no inside. The product should refuse it.

## Moving the pin

Nothing here is decided. A move is a pull request of its own.

1. A person decides on `calculate`, the simulation payloads and the checkpoint of the admission ledger, and reviews the scene registrations. **None of this has happened, so there is no pull request for a move.**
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
SCENO_PRODUCT_PATH=/path/to/scenographist node bin/run.mjs src/spatial/geometry/topology-evidence.ts fe546ba4c7b54997eaa2a36fd10c1221aa62cb59
```

For the candidate, make a throwaway worktree. Put the candidate's commit and files into `contracts/product-lock.json`, and the commit wherever `git grep 0c3769060f44` finds it in `src` and `contracts`. Never commit that copy.

## Service baseline on 29 December 2026

Model main was `13c412411b4db3b34c678cb6600a85e8e80a36af`. Read the contract, cases, Worker client, reader and npm lock directly from Git objects at these revisions.

| Product revision | Git tree | Service files | SDK client and reader tests | Wrong verdicts / other differences in 30 hand-counted meshes |
| --- | --- | --- | --- | --- |
| Supported `0c3769060f444938eb1e9a7a3e7d8a85b444665f` | `c8154ccce78866b6906a9ec16cd3b7375866b28e` | `unsupported-legacy` | 0 executed, 7 skipped because the product client is absent | 7 / 30 (oracle 1.1.0) |
| Previous audit `387a40d6ded21b23fd6d1111a639e3ce314e9f80` | `d2568b205962c2c9c4340f3007119d67b1d4fb8c` | Matching contract and cases | 7 passed | 0 / 0 (oracle 2.0.0) |
| Current candidate `28ebcd458898b29541e7664aa067c63a6173ecb6` | `5bb8d01ee31333ff646e5b73469c4a96b8274059` | Matching contract and cases | 7 passed | 0 / 0 (oracle 2.0.0) |

Both candidates have model contract blob `a41471fac9789bbf49fd0e37116635753f8200f2` (SHA-256 `d4818c9eaa0986478a6f3352371a2a8abb039e6f96c5478d848c1fc9eff10b01`) and cases blob `9e0480b00f8b3d57016b8ee167d9ffdc7d994672` (SHA-256 `e9e29a215c25cc921fa80cb5a3098c24db4a963042ef4ae5f826de292d0ef918`). The Worker client, contract reader and npm lock also have identical blobs across the two candidates. The geometry result uses fixture SHA-256 `792e1c2051394f4cf11abfec0ecbf69f2b5993b0d312b59240e2f777e503533f`.

```bash
node bin/run.mjs scripts/model-service-parity.ts --clone /path/to/local/product.git \
  --candidate 387a40d6ded21b23fd6d1111a639e3ce314e9f80 \
  --candidate 28ebcd458898b29541e7664aa067c63a6173ecb6
```

The probe verifies the supported lock, records full blob IDs and digests, and fails if a candidate has a missing or changed contract, missing client or missing reader. The seven client tests in `tests/service/product-client.test.ts` and `tests/service/product-contract.test.ts` ran on #419 at `b43a2086012c6d17ddfd6708c719fbdfc6a9cb4a`, using each candidate's own pin and lock in a disposable copy. The local service used scripted model responses. A separate run of the pinned compatibility regression and product reader and drift checks passed 11 tests. These results cover service compatibility and the repeated-face fix. The broader compatibility matrix, changed-interface decisions and independent review remain gates for a separate pin update.

## Limits

Runs on one Linux machine with Node 22.24.0, one for each row. It shows where the tests notice a difference, not that nothing else changed. No product code was changed, and no service was called.
