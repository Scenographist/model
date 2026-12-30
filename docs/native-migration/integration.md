# All native branches together

[handoff.md](handoff.md) has the order to merge and what the owner decides.

`scripts/rehearse-stack.mjs` puts the open branches together in a throwaway repository, and says what fits, what conflicts and what fails (#287). It pushes nothing, asks no network, and changes nothing in this repository: no branch, no worktree, no file.

```bash
git fetch origin
```

```bash
node scripts/rehearse-stack.mjs --manifest contracts/testing/native-stack.v1.json --offline --out ../rehearsal
```

It takes about twenty seconds. With `--stages all` it also runs every check, which takes about 25 minutes on four cores. `--stages locks,rust-gpu-debug` runs only those; the names are in the manifest.

**Every check runs code of the branches.** They see no settings, no home folder and no credentials of yours, and the package managers are told to stay offline. That is no sandbox: read a branch before you run it, and never do this where secrets lie around.

## Two ways

- **`--mode merge`** merges each head onto the base, in the order of their dependencies. A conflict is never solved: it names the file, the pull requests that change it and one `git merge-tree` command that shows it. What stands on the refused branch waits, and the rest goes on.
- **`--mode candidate`** takes the commit in which the conflicts were already solved, and checks that it holds every head. Only this one can carry the checks.

## What it refuses

| Code | Cause |
| --- | --- |
| `OBJECT_MISSING` | A commit isn't here. The message has the command that gets it |
| `CYCLE` | Branches that depend on each other |
| `UNRELATED` | A head without a common history with the base |
| `AMBIGUOUS_PATCH` | The same change as two commits in branches that don't depend on each other. If that is meant, `samePatch` in the manifest says so |
| `MANIFEST`, `STAGE`, `USAGE` | The input itself |

A head that moved, a branch behind the one it stands on, and a head that another one already holds are not refused. The receipt names them.

## The receipt

`receipt.json` holds the commits, the tree, the packages found, the lock of every package, and for each check the command, the result, the counts, the time and the digest of its whole output. The output itself is next to it.

```bash
node scripts/rehearse-stack.mjs --verify ../rehearsal/receipt.json --manifest contracts/testing/native-stack.v1.json
```

This works everything out again from the commits. It refuses a receipt with another commit or tree, an old lock, a missing package, a check that was left out or didn't pass, and a software driver under the name of a GPU.

A check is `blocked` when its tool, its product or a package in the local cache is missing. That is never a pass.

## Replay captured on 29 December 2026

[The frozen input](../../contracts/testing/native-stack.live.v1.json) records the current model base, the supported product pin, the separately observed product main, and all 20 open PRs at the time of capture. #260 and #437 are already in the model base. #406 and #478 were merged into the throwaway repository. The remaining 18 open heads are listed with their dispositions. #296 and #324 are integration references. The other 16 excluded heads contain the integration merge `27048b6f085d936270051736f02f682d6096a586`, which is outside the pinned model main. Their owners need to agree on the replacement bases. #356 is already contained by #320, #372 by the #321 line, and #312 by #301. #335, #343 and #300 are in model main.

To compare a saved GitHub listing with the frozen inputs and replay using local objects:

```bash
gh api --paginate 'repos/Scenographist/model/pulls?state=open&per_page=100' | jq -s add > open-pulls.json
node scripts/rehearse-stack.mjs --inventory open-pulls.json --manifest contracts/testing/native-stack.live.v1.json
node scripts/rehearse-stack.mjs --manifest contracts/testing/native-stack.live.v1.json --offline --stages locks,node-packages,node-check,node-doctor --out ../rehearsal
```

The inventory check reports additions, omissions, duplicate rows and changes to either ref. To replay the historical capture after the open list changes, use the exact SHAs in the manifest. The program refuses to refresh a frozen inventory in place.

Both replays produced commit `d89ad39c523dec413502a7307b2c43e3065ac631` and tree `86b1eb2dc1f75070deee47dd6058f62f093cc103`. The first run passed six Cargo metadata checks, two Python lock checks, dependency installation, type and tracked-file checks, and the synthetic doctor with outbound network denied. It took 118.687 seconds, with 34,566,144 bytes of working files through the lock checks and 70,905,856 bytes after Node installation. The second replay checked tree identity in 3.003 seconds. It ran no suite stages. The first receipt is incomplete because the full Rust, Python, protocol, product and software Vulkan suites were unrun on the combined tree. The local receipt SHA-256 values are `2f1d8ca59dcd77322f25f450250c7eb69a4ce2b7a7836fdbb46fa4d1a2a1ac07` and `0b69540175ece2411eb658828f530d78293440bc918ff2c545aae0cb4feea6a1`.

A read-only conflict check in a disposable repository compared #479 at `c690024811f663748c4562ea04e7368044a6bc9b` with model main at `13c412411b4db3b34c678cb6600a85e8e80a36af`. Both runs returned exit 1 with the same output digest, `a1db230c948b964b52aefcb0580116aa543658bbd9c1971575b55842973e238e`. The first path is `.github/workflows/product-tests.yml`, shared by the #260 CI work and the S02 branch's integration ancestry. Further conflicts include both planner fixtures, the skip ledger, the Cargo lock, and scene/service paths. The #287 replay makes no decisions about those files.

```bash
git merge-tree --write-tree --name-only --no-messages 13c412411b4db3b34c678cb6600a85e8e80a36af c690024811f663748c4562ea04e7368044a6bc9b
```

The software Vulkan stage now records a device probe after the suite. A command that exits successfully without the requested device leaves that stage blocked. A software adapter cannot satisfy a hardware stage.

## Keeping it current

```bash
node scripts/rehearse-stack.mjs --refresh --manifest contracts/testing/native-stack.v1.json
```

This one needs a network and `gh`. It writes the newest heads and bases. The dependencies, the packages and the checks are written by people.

## Afterwards

The throwaway repository is removed at the end, also after Ctrl+C. With `--keep` it stays, and the last line has the command that removes it. Nothing else has to be cleaned up.

## Results

28 December 2026. Main is still at `ec6d097e`. The list was frozen at 08:50 UTC, with 97 open pull requests. More come every hour, so what is newer is not in here: [406](https://github.com/Scenographist/model/pull/406), [407](https://github.com/Scenographist/model/pull/407) and [408](https://github.com/Scenographist/model/pull/408).

| Open pull requests | How many | |
| --- | ---: | --- |
| In the manifest, merged one by one | 72 | |
| The solved tree, one on top of the other | 6 | [296](https://github.com/Scenographist/model/pull/296), [297](https://github.com/Scenographist/model/pull/297), [301](https://github.com/Scenographist/model/pull/301), [308](https://github.com/Scenographist/model/pull/308), [319](https://github.com/Scenographist/model/pull/319), [348](https://github.com/Scenographist/model/pull/348) |
| On top of that, tested in a throwaway merge on an older state | 13 | [312](https://github.com/Scenographist/model/pull/312), [320](https://github.com/Scenographist/model/pull/320), [350](https://github.com/Scenographist/model/pull/350), [352](https://github.com/Scenographist/model/pull/352), [356](https://github.com/Scenographist/model/pull/356), [363](https://github.com/Scenographist/model/pull/363), [375](https://github.com/Scenographist/model/pull/375), [379](https://github.com/Scenographist/model/pull/379), [380](https://github.com/Scenographist/model/pull/380), [381](https://github.com/Scenographist/model/pull/381), [382](https://github.com/Scenographist/model/pull/382), [383](https://github.com/Scenographist/model/pull/383). [321](https://github.com/Scenographist/model/pull/321) is inside [375](https://github.com/Scenographist/model/pull/375) |
| The other one of a pair | 4 | [353](https://github.com/Scenographist/model/pull/353), [358](https://github.com/Scenographist/model/pull/358), [369](https://github.com/Scenographist/model/pull/369), [372](https://github.com/Scenographist/model/pull/372), all drafts |
| This one, and the older integration branch | 2 | [311](https://github.com/Scenographist/model/pull/311), [324](https://github.com/Scenographist/model/pull/324) |

### Pairs: only one of each may be merged

Two sessions wrote the same thing at the same time. Together they either conflict or leave two programs for one job. The owner picks. **Three are decided since 28 December:** [359](https://github.com/Scenographist/model/pull/359) for [338](https://github.com/Scenographist/model/issues/338), [364](https://github.com/Scenographist/model/pull/364) for [328](https://github.com/Scenographist/model/issues/328) and [365](https://github.com/Scenographist/model/pull/365) for [340](https://github.com/Scenographist/model/issues/340). The tested tree holds these three.

| Issue | Pull requests | In the tested tree | What speaks for it |
| --- | --- | --- | --- |
| [326](https://github.com/Scenographist/model/issues/326) Geometry that is kept | [353](https://github.com/Scenographist/model/pull/353), [356](https://github.com/Scenographist/model/pull/356) | [356](https://github.com/Scenographist/model/pull/356) | It also keeps scenes, and compares boxes with a fair index of TypeScript |
| [341](https://github.com/Scenographist/model/issues/341) Layouts | [372](https://github.com/Scenographist/model/pull/372), [375](https://github.com/Scenographist/model/pull/375) | [375](https://github.com/Scenographist/model/pull/375) | It was held against a complete reference of 1,650 small scenes, the other against 120 |

### Merged one after the other

Of the 72, 56 fit. Nine conflict, and seven stand on one of those and wait. No conflict is about what the code does: all are lists, records or the table of commands.

| Pull request | File | Whose | How it is solved |
| --- | --- | --- | --- |
| [318](https://github.com/Scenographist/model/pull/318), [346](https://github.com/Scenographist/model/pull/346), [347](https://github.com/Scenographist/model/pull/347) | `contracts/testing/skips.v1.json` | Session 01 for [318](https://github.com/Scenographist/model/pull/318), Session 06 for the others | Keep the entries of both |
| [267](https://github.com/Scenographist/model/pull/267) | `scripts/product-tests.ts` | Session 04, and Session 02 for the Rust line | Keep the lines of both |
| [256](https://github.com/Scenographist/model/pull/256), [270](https://github.com/Scenographist/model/pull/270), [283](https://github.com/Scenographist/model/pull/283) | `native/Cargo.lock` | Session 05, and Session 02 for the Rust line | Keep one line for each crate, and let Cargo write the lock |
| [285](https://github.com/Scenographist/model/pull/285) | `docs/closure-packets.md` | Session 05 | Take the file of [210](https://github.com/Scenographist/model/pull/210), and let `scripts/issue-record.ts write` make it again |
| [359](https://github.com/Scenographist/model/pull/359) | `ml/src/scenographist_ml/cli.py` | Session 01 | Keep the commands of both |

What stands on a refused one waits for it: [366](https://github.com/Scenographist/model/pull/366), [376](https://github.com/Scenographist/model/pull/376) for [285](https://github.com/Scenographist/model/pull/285), and [360](https://github.com/Scenographist/model/pull/360), [361](https://github.com/Scenographist/model/pull/361), [367](https://github.com/Scenographist/model/pull/367), [374](https://github.com/Scenographist/model/pull/374), [378](https://github.com/Scenographist/model/pull/378) for [359](https://github.com/Scenographist/model/pull/359).

### What Git does not see

Branches that merge without a conflict can still break each other. New since yesterday:

- [365](https://github.com/Scenographist/model/pull/365) and [394](https://github.com/Scenographist/model/pull/394) need the recorded answers of the solver in its newest form, like [300](https://github.com/Scenographist/model/pull/300). They are on [296](https://github.com/Scenographist/model/pull/296).
- [363](https://github.com/Scenographist/model/pull/363) renames a constant that a test of [367](https://github.com/Scenographist/model/pull/367) reads. Whichever comes second has to follow. Both owners know.
- [300](https://github.com/Scenographist/model/pull/300) needs new recorded answers after the Rust line, because the solver counts its effort in another way.
- [283](https://github.com/Scenographist/model/pull/283) brought the questions about the rules of an author, and [317](https://github.com/Scenographist/model/pull/317) the lists of what is computed. Together they called such a rule a guess. Session 02 found it. It is repaired on [296](https://github.com/Scenographist/model/pull/296), with a test in both languages' lists.
- The new tests of [385](https://github.com/Scenographist/model/pull/385) read a file at once, and [297](https://github.com/Scenographist/model/pull/297) made that reading wait for the one protocol. Repaired on [297](https://github.com/Scenographist/model/pull/297).

Still true from 27 December, and repaired on [296](https://github.com/Scenographist/model/pull/296), [297](https://github.com/Scenographist/model/pull/297), [301](https://github.com/Scenographist/model/pull/301):

- The words for four questions about a scene are missing where [283](https://github.com/Scenographist/model/pull/283) meets [299](https://github.com/Scenographist/model/pull/299), [317](https://github.com/Scenographist/model/pull/317). The check of types fails.
- The module map did not know the folder `src/storage` of [314](https://github.com/Scenographist/model/pull/314), and `src/service` imported a type of `src/scene`, which the map forbids.
- The list of sources and the list of dependencies were old after several branches had added to them.
- Tests that need the product or the native programs were not on the list of skipped tests.

### The checks on the solved tree

At [348](https://github.com/Scenographist/model/pull/348) `7fcedd91`, tree `4d0d59b7`, on 28 December, with the three choices of the owner in it. **31 of 32 checks pass. One fails, so the whole run counts as failed:** `cffi`, which comes with `cryptography`, names the licence `MIT-0`. The owner declined it, so the check is right to stop there. See [406](https://github.com/Scenographist/model/pull/406).

| Check | Passed | Failed | Skipped |
| --- | ---: | ---: | ---: |
| TypeScript, without the product | 3,825 | 0 | 202 |
| TypeScript with the product at the pin | 4,341 | 0 | 43 |
| Rust, debug and optimised, five workspaces | 473 | 0 | 2 |
| of these, shaders on a software driver | 32 | 0 | 0 |
| Rust side of the protocol | 13 | 0 | 0 |
| Python | 1,841 | 0 | 7 |

There are 86 fewer Python tests than in the run before, because the reader of [369](https://github.com/Scenographist/model/pull/369) and the sessions of [358](https://github.com/Scenographist/model/pull/358) left with theirs, and [365](https://github.com/Scenographist/model/pull/365) and [364](https://github.com/Scenographist/model/pull/364) brought their own.

Of the first two runs, the second also failed at a new check of [260](https://github.com/Scenographist/model/pull/260): two builds of the search index differed, because a library writes the path of its folder into itself. Both builds now happen in the same folder, one after the other, and 13 programs come out the same.

Also passed: format, linter and types of Python, its side of the protocol, `npm run check`, `doctor`, the licences of Rust and the shaders, and all seven locks. The seventh skipped Python test gives the readings of briefs to the real solver, and it passes in a run of its own. Each skipped test is on the list in `contracts/testing/skips.v1.json` with its reason.

**Missed by this run, found by GitHub.** The replay of one whole request was not among the checks, and at `7fcedd91` it failed. Since #342 the planner declines a request for a cue by itself, with the code `cue-needs-a-person`, and the replay expects `CUE_NEEDS_A_PERSON`. No preview was shown, only the code was another. [348](https://github.com/Scenographist/model/pull/348) `7aaa351e` repairs it. The replay is the 33rd check now, `design-request`. At `7aaa351e` it was run in the folder of a rehearsal, after the packages and the Rust programs were built there anew, and it passes. The other 32 were not run again: only this one file of a test program changed.

**A correction.** Until this run the program counted every Rust test twice, because the line of Cargo also fits the pattern for Python. The "930" of 27 December were 465. No check had a wrong result by that. It is repaired, with a test.

**Not run here:** everything that needs a GPU, a Mac or weights, the receiving applications, and Blender.

### With the rest on top

The branches above [348](https://github.com/Scenographist/model/pull/348) were merged onto `97adef34` in a throwaway tree: [312](https://github.com/Scenographist/model/pull/312), [320](https://github.com/Scenographist/model/pull/320), [350](https://github.com/Scenographist/model/pull/350), [352](https://github.com/Scenographist/model/pull/352), [356](https://github.com/Scenographist/model/pull/356), [363](https://github.com/Scenographist/model/pull/363), [375](https://github.com/Scenographist/model/pull/375), [379](https://github.com/Scenographist/model/pull/379) to [383](https://github.com/Scenographist/model/pull/383), with [349](https://github.com/Scenographist/model/pull/349) at its newest state. Nothing of that tree is pushed.

**Conflicts:** `TESTED_BY` in `scripts/native-mutants.py` between [320](https://github.com/Scenographist/model/pull/320) and [380](https://github.com/Scenographist/model/pull/380), [381](https://github.com/Scenographist/model/pull/381), and the list of skipped tests for [356](https://github.com/Scenographist/model/pull/356). Keep the lines of both. The recorded answers of the planner are made again with `SCENO_RECORD=1`.

**What failed first, without any conflict:**

| Between | What happened | Repair |
| --- | --- | --- |
| [312](https://github.com/Scenographist/model/pull/312) and [363](https://github.com/Scenographist/model/pull/363) | Every ranking now brings a receipt, and the made-up bad ranker in `tests/native/fixtures/hostile_ranker.py` sends one that doesn't fit | Its receipt has to name `BUILD` and the digest of its lie. Three lines, with whichever comes second. Sessions 02 and 03 have them |
| [349](https://github.com/Scenographist/model/pull/349) and [352](https://github.com/Scenographist/model/pull/352) | A cue now goes to a person under another name, and the judge got a question instead | Done in [352](https://github.com/Scenographist/model/pull/352). It reads both forms |
| [383](https://github.com/Scenographist/model/pull/383) alone | `journey.worker.ts` imports `cloudflare:test`, which the boundary of the connector forbids | Done by its author at `59c0d3d6`: an exception with its reason |

**With these repairs:** 4,453 TypeScript tests with the product at the pin pass, 0 fail, 31 are skipped. Rust: 228 and 0. Every Python test passes, and so do its linter and types. One whole request passes at product main `26f1d46e` with the same edit as below, warm 66 ms in the middle. The request through the database of the product passes 25 of 26 cases at its main and 26 of 26 with its repair.

### The day before

On 27 December the same checks passed at `d1db6c74`, tree `8dd64238`, with 50 pull requests: 3,706 tests without the product, and 4,219 with it.
