# Tests against the product

CI has no product clone and no sandbox, so `npm test` skips everything that needs one. At `ff63b10` that is 40 tests and 24 groups of tests. One command runs them all:

```bash
node bin/run.mjs scripts/product-tests.ts ../scenographist
```

The argument is a clone or an address that holds the pinned commit. The script makes its own checkout in `.scratch/`, installs the packages of the pinned lockfile without their scripts, and runs the whole suite. It writes nothing to the clone. It fails when a test fails, and also when a test is skipped without a reason listed in the script. To run some files only, name them after the clone.

The workflow **Product tests** does the same on GitHub. It starts by hand, and by itself when a pull request moves the pin or changes the script. It is an addition: the normal check is unchanged.

## What it needs

| Setting | Value | Without it |
| --- | --- | --- |
| `SCENO_PRODUCT_PATH` | A clone with the commit in `src/product/pin.ts` | Most of the list below is skipped |
| `SCENO_PRODUCT_MODULES` | A folder whose `node_modules` was installed from the pinned lockfile | The tests marked "packages" **fail** as soon as the clone is set |
| Bubblewrap | `bwrap --unshare-all --ro-bind / / true` must succeed | The sandbox tests fail. The script stops before it starts |
| `CLOUDFLARE_ALL_BRANCHES` | `1` | One test about completeness is skipped |
| `SCENO_PLAYWRIGHT` | Optional: the folder of an installed Playwright | One viewport test is skipped |

Ubuntu 24.04 stops ordinary users from making the namespaces that Bubblewrap needs. The workflow allows it on its own throwaway machine with `sysctl kernel.apparmor_restrict_unprivileged_userns=0`. On a computer that you keep, an AppArmor profile for `bwrap` is the better way.

No test runs outside a sandbox because Bubblewrap is missing, and no skip condition was changed.

## Observed

Product pin `0c3769060f444938eb1e9a7a3e7d8a85b444665f`, Node 22, Bubblewrap 0.9.0, 25 December 2026.

| Run | Tests | Pass | Fail | Skipped |
| --- | ---: | ---: | ---: | ---: |
| `main` at `ff63b10`, as CI runs it | 2,263 | 2,223 | 0 | 40 |
| PR 151 at `ee74c6b`, as CI runs it | 2,416 | 2,367 | 0 | 49 |
| PR 151 at `ee74c6b`, with everything above | 2,692 | 2,690 | 1 | 1 |

The first run on GitHub (25 December, `146b25f`) cloned the product and ran the sandbox. It failed because three slow files passed the runner's 60 seconds per file, and because one skip waits for pull request 151. This command now allows 4 minutes per file. `npm test` and the normal check keep 60 seconds.

The one failure was a wrong path to Playwright. With the right one that test passes. The one skip is the test for a host **without** Bubblewrap, which runs in CI.

## Each skip on `main`

All are legitimate: they compare with the real product or need a real sandbox, and say so. The action is the same for all: run them with the command above when their part or the pin changes. Groups count as one name here and hold more tests.

| File in `tests/` | Skipped | Needs | Issue |
| --- | --- | --- | --- |
| `admission/admission` | decisions; generations; cached results; enables no loading and no indexing, even when it is signed | clone | #6 |
| `assistant/assistant` | answers over a synthetic repository; the public suite at the pin | clone | #14 |
| `assistant/integration` | the public suite through the authorised engine and the bounded gateway | clone | #14 |
| `ci/bundle` | offline CI bundle; nothing incomplete looks green; the run itself; deliveries; side records | clone | #18 |
| `ci/ci24` | CI24 | clone | #18 |
| `cloudflare/changes/dev-release/product-conformance` | receipts, evidence and the release pair agree with the product at the pin | clone | #96 |
| `cloudflare/changes/recovery/outside` | a rollback receipt is the one the product writes | clone | #99 |
| `cloudflare/changes/state-changes/history` | the rules are the product's own | clone | #97 |
| `cloudflare/inventory/state-map/schema` | the migrations of the pinned product | clone | #87 |
| `cloudflare/inventory/worker-map/config` | the pinned product | clone | #86 |
| `cloudflare/verification/conformance/siblings` | in a tree with every branch, no part is left out | `CLOUDFLARE_ALL_BRANCHES=1` | #102 |
| `evaluation/adaptation/decision` | the pinned product still denies training as a constant | clone | #40 |
| `execution/engineering` | without isolation; refused before anything runs | clone | #17 |
| `execution/engineering` | in the sandbox; the writer | clone, Bubblewrap | #17 |
| `index/index` | synthetic index | clone | #9 |
| `index/product` | index of the locked revision | clone | #9 |
| `memory/product` | against the real product modules at the pin: sign, install, read, recall, revoke | clone | #15 |
| `orchestration/qualify` | uses only the tools and domains the product knows; qualification; projections | clone | #16 |
| `orchestration/supervisor` | leases; worktrees and tools; hand-in; state and authority | clone | #16 |
| `policy/quarantine` | product modules | clone | #5 |
| `policy/quarantine` | quarantine in the strict sandbox | clone, Bubblewrap | #5 |
| `product/inventory` | synthetic repository; the locked product revision | clone | #3 |
| `production/cad/product` | pinned product CAD and BIM output | clone, packages | #3 |
| `production/journey/product` | pinned product second revision | clone, packages | #3 |
| `production/receivers/product` | pinned product files and stored receiver runs | clone, packages | #3 |
| `production/simulation/product` | pinned product oracles and listener | clone, packages | #3 |
| `research/gaps/gaps` | the pinned product gap finder feeds the queue | clone | #39 |
| `review/outbox` | outbox | clone | #19 |
| `review/outbox` | the whole path | clone, Bubblewrap | #19 |
| `scene/contract/contract` | scene contract at the locked revision | clone | #8 |
| `scene/graph/graph` | all fourteen areas carry facts when the records exist; a scene without those records reports what is missing in every area it lacks; every fact resolves to the record and revision it was read from; rebuilding, in any input order, gives the same bytes and changes no input; two edits are compared by id: rename, move, removal, dangling cue and stale verdict; validity intervals close on change, removal and return; identical labels stay two objects, and equal ids in two tenants never meet; a parent cycle is refused by the product's validator, a take cycle here; a sensor without calibration and a reading without a time stay unresolved; a wrong unit is refused; a revoked export keeps its place and loses its content; an approval stops counting when its link is revoked or expires, or a later decision replaces it; ambiguous, forged and unknown inputs are refused; a stored setting nobody interprets is kept as unsupported, by digest | clone | #20 |
| `scene/proposals/proposals` | draft edits on a frozen scene; effects on a full exhibition: fixtures, rules, overlaps and the records that point here | clone | #22 |
| `scene/query/integration` | the blocked doorway of the three-room exhibition | clone, `src/scene/fixtures` (not on `main`; PR 151) | #25 |
| `scene/query/query` | questions about one revision; what a reader may not see never shows; a blocked doorway names the opening, the cause and the place; a draft goes with an answer only while both are current; answers and citations are scored apart | clone | #25 |
| `spatial/alternatives/product` | pinned product alternatives | clone, packages | #35 |
| `spatial/geometry/product` | pinned product geometry | clone, packages | #23 |

## The newest product

The pin stays where it is. As a trial, the suite of PR 151 ran with the pin and the lock moved to `c6376331571a555799a2dfd069d705c2d3f6816a` in a throwaway tree: 2,692 tests, 2,642 pass, **49 fail**, 1 skipped. `product drift` reports 205 files added, 348 changed, 4 removed, and 5 declarations gone or moved, none of which this repository uses.

| Cause | Failing tests | What a move of the pin needs |
| --- | ---: | --- |
| The browser tests of the product run in three shards. `tests/ci/helpers.ts` makes evidence for two, and `src/ci/bundle.ts` rightly refuses that | 36 | Make the evidence for the number that the product names (#18) |
| Things that must be read again after a move, by design: the commissioning contracts, the count of tracked files, the lock on the scene fixtures (3 tests), the recorded geometry evidence | 6 | Read, regenerate and review each (#42, #3, #21, #23) |
| The product's gap finder now needs `calculators.mjs` and the files behind it, and the test copies only the files it lists | 1 | List the new files (#39) |
| The product's specialists have a new tool, `calculate` | 1 | Decide whether tasks may use it, then add it to `TOOLS` (#7) |
| `scenographist.render-sim-oracle/1` is now accepted, as two `v2` records. The test expects a refusal | 1 | Read the new record type (#31) |
| A new scene setting `lens-av-comparison` | 1 | Regenerate `contracts/scene-compatibility.json` (#8) |
| The stale-batch check sits on other lines. The answer quotes one more line | 1 | Check the answer against the new code (#14) |

That is 47. The other two are the groups around the file count and the scene contract, which fail with them.

Also, `npm run check` fails: `src/evaluation/commissioning/preflight.ts` compares the pin with the commit whose contracts were read, and TypeScript sees that the two can never be equal. It is a guard that worked.

## Rollback

Revert the commit. It removes the script, its test, the workflow and this page.
