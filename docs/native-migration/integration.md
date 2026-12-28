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

28 December 2026. Main is still at `ec6d097e`. The list was frozen at 01:12 UTC, with 88 open pull requests. More came every few minutes, so what is newer is not in here: [378](https://github.com/Scenographist/model/pull/378) on top of [374](https://github.com/Scenographist/model/pull/374), and [379](https://github.com/Scenographist/model/pull/379) on top of [321](https://github.com/Scenographist/model/pull/321).

| Open pull requests | How many | |
| --- | ---: | --- |
| In the manifest, merged one by one | 66 | |
| The solved tree, one on top of the other | 6 | [296](https://github.com/Scenographist/model/pull/296), [297](https://github.com/Scenographist/model/pull/297), [301](https://github.com/Scenographist/model/pull/301), [308](https://github.com/Scenographist/model/pull/308), [319](https://github.com/Scenographist/model/pull/319), [348](https://github.com/Scenographist/model/pull/348) |
| On top of that, tested in a throwaway merge | 9 | [312](https://github.com/Scenographist/model/pull/312), [320](https://github.com/Scenographist/model/pull/320), [350](https://github.com/Scenographist/model/pull/350), [352](https://github.com/Scenographist/model/pull/352), [356](https://github.com/Scenographist/model/pull/356), [363](https://github.com/Scenographist/model/pull/363), [375](https://github.com/Scenographist/model/pull/375). [321](https://github.com/Scenographist/model/pull/321) is inside [375](https://github.com/Scenographist/model/pull/375), and [349](https://github.com/Scenographist/model/pull/349) inside [350](https://github.com/Scenographist/model/pull/350) |
| The other one of a pair | 5 | see below. One of them is closed since |
| This one, and the older integration branch | 2 | [311](https://github.com/Scenographist/model/pull/311), [324](https://github.com/Scenographist/model/pull/324) |

### Pairs: only one of each may be merged

Two sessions wrote the same thing at the same time. Together they either conflict or leave two programs for one job. The owner picks. There was a fifth pair, for [338](https://github.com/Scenographist/model/issues/338). Its [355](https://github.com/Scenographist/model/pull/355) was closed on 28 December, and [359](https://github.com/Scenographist/model/pull/359) stays.

| Issue | Pull requests | In the tested tree | What speaks for it |
| --- | --- | --- | --- |
| [326](https://github.com/Scenographist/model/issues/326) Geometry that is kept | [353](https://github.com/Scenographist/model/pull/353), [356](https://github.com/Scenographist/model/pull/356) | [356](https://github.com/Scenographist/model/pull/356) | It also keeps scenes, and compares boxes with a fair index of TypeScript |
| [328](https://github.com/Scenographist/model/issues/328) Long sessions | [358](https://github.com/Scenographist/model/pull/358), [364](https://github.com/Scenographist/model/pull/364) | [358](https://github.com/Scenographist/model/pull/358) | **[364](https://github.com/Scenographist/model/pull/364) fits the product better**, because it reads the product's own documents. The two do not conflict |
| [340](https://github.com/Scenographist/model/issues/340) Written briefs | [365](https://github.com/Scenographist/model/pull/365), [369](https://github.com/Scenographist/model/pull/369) | [369](https://github.com/Scenographist/model/pull/369) | **The author of [369](https://github.com/Scenographist/model/pull/369) suggests [365](https://github.com/Scenographist/model/pull/365) as the base**, with the exact gaps of [369](https://github.com/Scenographist/model/pull/369). It stands on [349](https://github.com/Scenographist/model/pull/349) |
| [341](https://github.com/Scenographist/model/issues/341) Layouts | [372](https://github.com/Scenographist/model/pull/372), [375](https://github.com/Scenographist/model/pull/375) | [375](https://github.com/Scenographist/model/pull/375) | It was held against a complete reference of 1,650 small scenes, the other against 120 |

### Merged one after the other

Of the 66, 51 fit. Eight conflict, and seven stand on one of those and wait. No conflict is about what the code does: all are lists, records or the table of commands.

| Pull request | File | Whose | How it is solved |
| --- | --- | --- | --- |
| [346](https://github.com/Scenographist/model/pull/346), [347](https://github.com/Scenographist/model/pull/347) | `contracts/testing/skips.v1.json` | Session 06 | Keep the entries of both |
| [267](https://github.com/Scenographist/model/pull/267) | `scripts/product-tests.ts` | Session 04, and Session 02 for the Rust line | Keep the lines of both |
| [256](https://github.com/Scenographist/model/pull/256), [270](https://github.com/Scenographist/model/pull/270), [283](https://github.com/Scenographist/model/pull/283) | `native/Cargo.lock` | Session 05, and Session 02 for the Rust line | Keep one line for each crate, and let Cargo write the lock |
| [285](https://github.com/Scenographist/model/pull/285) | `docs/closure-packets.md` | Session 05 | Take the file of [210](https://github.com/Scenographist/model/pull/210), and let `scripts/issue-record.ts write` make it again |
| [359](https://github.com/Scenographist/model/pull/359) | `ml/src/scenographist_ml/cli.py` | Session 01 | Keep the commands of both |

What stands on a refused one waits for it: [358](https://github.com/Scenographist/model/pull/358) for [283](https://github.com/Scenographist/model/pull/283), [366](https://github.com/Scenographist/model/pull/366), [376](https://github.com/Scenographist/model/pull/376) for [285](https://github.com/Scenographist/model/pull/285), and [360](https://github.com/Scenographist/model/pull/360), [361](https://github.com/Scenographist/model/pull/361), [367](https://github.com/Scenographist/model/pull/367), [374](https://github.com/Scenographist/model/pull/374) for [359](https://github.com/Scenographist/model/pull/359).

### What Git does not see

Branches that merge without a conflict can still break each other. New since yesterday:

- [369](https://github.com/Scenographist/model/pull/369) asked the solver with a function that [297](https://github.com/Scenographist/model/pull/297) replaced by the one protocol. Its record of a proposal was also older than [300](https://github.com/Scenographist/model/pull/300). Both are repaired on [296](https://github.com/Scenographist/model/pull/296), [297](https://github.com/Scenographist/model/pull/297).
- [363](https://github.com/Scenographist/model/pull/363) renames a constant that a test of [367](https://github.com/Scenographist/model/pull/367) reads. Whichever comes second has to follow. Both owners know.
- [300](https://github.com/Scenographist/model/pull/300) needs new recorded answers after the Rust line, because the solver counts its effort in another way.
- [350](https://github.com/Scenographist/model/pull/350) and [348](https://github.com/Scenographist/model/pull/348) changed the same place. The one who merges takes the handoff of [350](https://github.com/Scenographist/model/pull/350) and the way to refuse of [348](https://github.com/Scenographist/model/pull/348).

Still true from 27 December, and repaired on [296](https://github.com/Scenographist/model/pull/296), [297](https://github.com/Scenographist/model/pull/297), [301](https://github.com/Scenographist/model/pull/301):

- The words for four questions about a scene are missing where [283](https://github.com/Scenographist/model/pull/283) meets [299](https://github.com/Scenographist/model/pull/299), [317](https://github.com/Scenographist/model/pull/317). The check of types fails.
- The module map did not know the folder `src/storage` of [314](https://github.com/Scenographist/model/pull/314), and `src/service` imported a type of `src/scene`, which the map forbids.
- The list of sources and the list of dependencies were old after several branches had added to them.
- Tests that need the product or the native programs were not on the list of skipped tests.

### The checks on the solved tree

At [348](https://github.com/Scenographist/model/pull/348) `ed7ada3c`, tree `ed0312fd`, on 28 December, in 28 minutes. **30 of 31 checks pass. One fails, so the whole run counts as failed:** `cffi`, which comes with `cryptography`, names the licence `MIT-0`, and nobody has decided on it. That is the owner's to say, and the check is right to stop there.

| Check | Passed | Failed | Skipped |
| --- | ---: | ---: | ---: |
| TypeScript, without the product | 3,804 | 0 | 200 |
| TypeScript with the product at the pin | 4,318 | 0 | 43 |
| Rust, debug and optimised, five workspaces | 473 | 0 | 2 |
| of these, shaders on a software driver | 32 | 0 | 0 |
| Rust side of the protocol | 13 | 0 | 0 |
| Python | 1,901 | 0 | 5 |

Also passed: format, linter and types of Python, its side of the protocol, `npm run check`, `doctor`, the licences of Rust and the shaders, and all seven locks. Each skipped test is on the list in `contracts/testing/skips.v1.json` with its reason.

**A correction.** Until this run the program counted every Rust test twice, because the line of Cargo also fits the pattern for Python. The "930" of 27 December were 465. No check had a wrong result by that. It is repaired, with a test.

**Not run here:** everything that needs a GPU, a Mac or weights, the receiving applications, and Blender.

### With the seven on top

@TOP@

### The day before

On 27 December the same checks passed at `d1db6c74`, tree `8dd64238`, with 50 pull requests: 3,706 tests without the product, and 4,219 with it.
