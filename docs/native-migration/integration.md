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

## Keeping it current

```bash
node scripts/rehearse-stack.mjs --refresh --manifest contracts/testing/native-stack.v1.json
```

This one needs a network and `gh`. It writes the newest heads and bases. The dependencies, the packages and the checks are written by people.

## Afterwards

The throwaway repository is removed at the end, also after Ctrl+C. With `--keep` it stays, and the last line has the command that removes it. Nothing else has to be cleaned up.

## Results

27 December 2026, 50 pull requests on main at `ec6d097e`. The owner merged [251](https://github.com/Scenographist/model/pull/251), [253](https://github.com/Scenographist/model/pull/253), [254](https://github.com/Scenographist/model/pull/254), [261](https://github.com/Scenographist/model/pull/261), [282](https://github.com/Scenographist/model/pull/282) that evening.

**Merged one after the other:** 44 fit, and six conflict. In the morning it was eight, on an older main. All six are in lists or records that several branches add to:

| Pull request | File | How it is solved |
| --- | --- | --- |
| [346](https://github.com/Scenographist/model/pull/346), [347](https://github.com/Scenographist/model/pull/347) | `contracts/testing/skips.v1.json` | Keep the entries of both |
| [256](https://github.com/Scenographist/model/pull/256), [270](https://github.com/Scenographist/model/pull/270), [283](https://github.com/Scenographist/model/pull/283) | `native/Cargo.lock` | Keep one line for each crate, and let Cargo write the lock |
| [285](https://github.com/Scenographist/model/pull/285) | `docs/closure-packets.md` | Take the file of [210](https://github.com/Scenographist/model/pull/210), and let `scripts/issue-record.ts write` make it again |

**What Git does not see.** Branches that merge without a conflict can still break each other. Nine such places came up today, and [296](https://github.com/Scenographist/model/pull/296) or [301](https://github.com/Scenographist/model/pull/301) repairs each:

- The words for four questions about a scene are missing where [283](https://github.com/Scenographist/model/pull/283) meets [299](https://github.com/Scenographist/model/pull/299) and [317](https://github.com/Scenographist/model/pull/317). The check of types fails.
- The module map of [253](https://github.com/Scenographist/model/pull/253) did not know the folder `src/storage` of [314](https://github.com/Scenographist/model/pull/314).
- The list of sources was old after three branches had added pages.
- `src/service` imported a type of `src/scene`, which the module map forbids. Now it names the few facts that it reads.
- The linter took a cancellation id in [343](https://github.com/Scenographist/model/pull/343) for a password. Only the check of Python found it, and its owner knows.
- The crates that [346](https://github.com/Scenographist/model/pull/346) brings along were missing in the list of dependencies.
- [297](https://github.com/Scenographist/model/pull/297) moved the solver to the new protocol, and its Python side followed in [301](https://github.com/Scenographist/model/pull/301) only. Alone it broke the planner. GitHub found that, because the rehearsal tests the top commit only. The change is in 297 now.
- The recorded answers of the solver lacked a field that it writes since the Rust line went in.
- Eleven tests that need the product or the native programs were not on the list of skipped tests.

**The solved tree** is [296](https://github.com/Scenographist/model/pull/296), with [297](https://github.com/Scenographist/model/pull/297), [301](https://github.com/Scenographist/model/pull/301) and [308](https://github.com/Scenographist/model/pull/308) on top.

**The checks on the solved tree** all pass, at `678073b2`, tree `4df913cd`, in 26 minutes.

| Check | Passed | Failed | Skipped |
| --- | ---: | ---: | ---: |
| TypeScript, without the product | 3,705 | 0 | 198 |
| TypeScript with the product at the pin | 4,218 | 0 | 42 |
| Rust, debug and optimised, five workspaces | 930 | 0 | 2 |
| of these, shaders on a software driver | 56 | 0 | 0 |
| Rust side of the protocol | 13 | 0 | 0 |
| Python | 1,154 | 0 | 4 |

Also passed: format and types of Python, its side of the protocol, `npm run check`, `doctor`, and all seven locks. `--verify` accepts the receipt.

[267](https://github.com/Scenographist/model/pull/267) got a new head after this run. The next one has to take it in.

**Each of the lower two alone.** After those repairs [296](https://github.com/Scenographist/model/pull/296) and [297](https://github.com/Scenographist/model/pull/297) ran the whole suite with the product and their own programs. 297: 4,242 passed, 0 failed, 21 skipped. 296: 4,241 passed and one failed on an outdated program of this machine; with a new build that file passes. The top commit is `e9f10e0b` now, with the same tree as before.

**With four more on top.** [312](https://github.com/Scenographist/model/pull/312), [319](https://github.com/Scenographist/model/pull/319), [320](https://github.com/Scenographist/model/pull/320) and [321](https://github.com/Scenographist/model/pull/321) stand on [301](https://github.com/Scenographist/model/pull/301) and [308](https://github.com/Scenographist/model/pull/308). All four together, at tree `e5f5945c`, gave 4,299 passed, 0 failed and 25 skipped with the product, a browser and Python. That was before the last merges. That tree is on no branch. [324](https://github.com/Scenographist/model/pull/324) shows a part of it and is not for merging either.

**One request through all of it.** [348](https://github.com/Scenographist/model/pull/348) stands on [319](https://github.com/Scenographist/model/pull/319) and [347](https://github.com/Scenographist/model/pull/347). It sends one signed request through the real processes twice, interrupts it six times, and tries twenty ways in which nothing may be shown. All of it passed, see `docs/native-migration/design-replay.md` there.

With [321](https://github.com/Scenographist/model/pull/321) the solver proves that a wish is impossible, where it only had found nothing before. The expected word in `tests/integration/edit-chain.test.ts` changes with it.

**Not run here:** everything that needs a GPU, a Mac or weights, the receiving applications, and Blender. Session 04 ran the Blender files on the earlier tree `b83059fb`: 38 passed, 1 skipped.
