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

27 December 2026, 52 pull requests on main at `42bf2e53`.

**Merged one after the other** (twice, both times tree `957bd35d`): 43 fit. One was already inside another. Eight conflict, and all of them in lists or records that several branches add to:

| Pull request | File | How it is solved |
| --- | --- | --- |
| [279](https://github.com/Scenographist/model/pull/279) | `contracts/testing/skips.v1.json` | Keep the entries of both |
| [256](https://github.com/Scenographist/model/pull/256), [270](https://github.com/Scenographist/model/pull/270), [285](https://github.com/Scenographist/model/pull/285) | `native/Cargo.toml` and `Cargo.lock` | Keep one line for each crate, and let Cargo write the lock |
| [277](https://github.com/Scenographist/model/pull/277) | `ml/pyproject.toml`, the CUDA one, and `uv.lock` | Keep the groups of both, and let uv write the locks |
| [283](https://github.com/Scenographist/model/pull/283) | `scripts/product-tests.ts` | Keep one line for each test |
| [267](https://github.com/Scenographist/model/pull/267), [303](https://github.com/Scenographist/model/pull/303) | `docs/closure-packets.md` | Take the file of [210](https://github.com/Scenographist/model/pull/210). It holds what both add, and a program writes it |

**The solved tree** is [296](https://github.com/Scenographist/model/pull/296), with [297](https://github.com/Scenographist/model/pull/297), [301](https://github.com/Scenographist/model/pull/301) and [308](https://github.com/Scenographist/model/pull/308) on top.

**The checks on the solved tree** all pass, at `d50a2cfa` in 25 minutes. `--verify` accepts the receipt.

| Check | Passed | Failed | Skipped |
| --- | ---: | ---: | ---: |
| TypeScript, without the product | 3,608 | 0 | 173 |
| TypeScript with the product at the pin | 4,113 | 0 | 25 |
| Rust, debug and optimised, five workspaces | 890 | 0 | 2 |
| of these, shaders on a software driver | 56 | 0 | 0 |
| Rust side of the protocol | 13 | 0 | 0 |

Also passed: Python with its format, types and about 770 tests, its side of the protocol, `npm run check`, `doctor`, and all seven locks.

By hand on the same tree, because they need more than the rehearsal gives them: 17 tests with a browser, 3 with Python and the product together, and 17 of the job program with product main. All pass. The two job programs came out byte for byte as on the machine of their author.

**Not run:** 14 tests of the offline renderer (Blender is not here), the receiving applications, and everything that needs a GPU, a Mac or weights.

