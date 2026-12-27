# Tests against the product

CI has no product clone and no sandbox, so `npm test` skips everything that needs one. At `48bf4a5` that is 116 tests and 31 whole groups of tests. One command runs them all:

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
| `SCENO_PLAYWRIGHT` | Optional: the folder of an installed Playwright | Four browser tests are skipped |
| `SCENO_RECEIVERS` | Optional: see [receiver-qualification.md](receiver-qualification.md) | One test of the receiving applications is skipped |
| `SCENO_BPY_PYTHON` | Optional: a Python with Blender, see [gpu/render.md](gpu/render.md) | The drawn tests are skipped. The script takes their names from `contracts/testing/skips.v1.json` |

Ubuntu 24.04 stops ordinary users from making the namespaces that Bubblewrap needs. The workflow allows it on its own throwaway machine with `sysctl kernel.apparmor_restrict_unprivileged_userns=0`. On a computer that you keep, an AppArmor profile for `bwrap` is the better way.

No test runs outside a sandbox because Bubblewrap is missing, and no skip condition was changed.

## Observed

Product pin `0c3769060f444938eb1e9a7a3e7d8a85b444665f`, Node 22, Bubblewrap 0.9.0, 26 December 2026. The tree is `main` at `84933b5` with the branch that brought this command.

| Run | Tests | Pass | Fail | Skipped |
| --- | ---: | ---: | ---: | ---: |
| As CI runs it | 2,690 | 2,592 | 0 | 98, and 30 groups |
| `product-tests.ts`, with everything above | 3,019 | 3,018 | 0 | 1 |

The one skip is the test for a host **without** Bubblewrap, which runs in CI.

At `48bf4a5` there are four more: three geometry operations that the pinned product does not offer, and the run of the receiving applications. The script lists each with its reason.

`tests/orchestration/workflow.test.ts` takes 57 seconds by itself. With the product and a busy computer it passes the 60 seconds that `npm test` allows for a file, and then fails as a file although no test in it fails. This command allows 4 minutes. The file should be split (#16).

## Each skip

`contracts/testing/skips.v1.json` lists every file with skipped tests: which tests and groups, the reason each gives, what it needs, its issue, whether it was run with everything present, and what to do. One command checks the list against a real run:

```bash
node bin/run.mjs scripts/skips.ts
```

It runs the suite as CI does. It fails when a test is skipped that the list does not have, when the list names one that is no longer skipped, when a reason changed, and when the number that the reporter counts differs from the number that was collected. `--write` renews the names after you add a test; a new file still needs its reason, issue and remedy written by hand.

All skips are legitimate: they compare with the real product or need a real sandbox, and say so. No skip condition was changed.

## The newest product

The pin stays where it is, and this changes no lock. As a trial, the suite of `main` (`84933b5`) ran in a throwaway tree with the pin and the lock moved to `76a14e65c0aca12ba7b2442164470bca20e9521a`, the newest commit on 26 December 2026: 3,010 tests, 2,956 pass, **52 fail**, 1 skipped, 1 cut off. The one cut off is `assistant/integration.test.ts`: it reached the 60 seconds per file on a busy computer, and passes when it has more time. `product drift` reports 362 files added, 483 changed, 8 removed, and 11 declarations gone or moved. This repository uses none of those 11.

| Cause | Failing tests | What a move of the pin needs |
| --- | ---: | --- |
| The browser tests of the product run in three shards. `tests/ci/helpers.ts` makes evidence for two, and `src/ci/bundle.ts` rightly refuses that | 36 | Make the evidence for the number that the product names (#18, #19) |
| Records made at the old pin, which must be read again by design: the commissioning contracts, the number of tracked files, the lock on the scene fixtures (3 tests), the geometry evidence (3 tests) | 8 | Read, regenerate and review each (#42, #3, #21, #23) |
| The product's page on qualification levels says something else about symbol coverage | 1 | Read the new text, then update the recorded state (#36) |
| The product's gap finder now needs `calculators.mjs` and the files behind it, and the test copies only the files it lists | 1 | List the new files (#39) |
| The product's specialists have a new tool, `calculate` | 1 | Decide whether tasks may use it, then add it to `TOOLS` (#7) |
| `scenographist.render-sim-oracle/1` is now accepted. The test expects a refusal | 1 | Read the new record type (#31) |
| New scene registrations | 1 | Regenerate `contracts/scene-compatibility.json` (#8) |
| The code that an answer quotes sits on other lines | 1 | Check the answer against the new code (#14) |

That is 50. The other two are the groups around the file count and the scene contract, which fail with them.

Also, `npm run check` fails: `src/evaluation/commissioning/preflight.ts` compares the pin with the commit whose contracts were read, and TypeScript sees that the two can never be equal. It is a guard that worked.

An earlier trial, at `c6376331`, found 49 failures. The causes are the same, except the page on levels and two more geometry records.

## Rollback

Revert the commit. It removes the script, its test, the workflow and this page.
