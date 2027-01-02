# Symbol index (#9)

`src/index/` answers questions about declarations at the pin: lookup, references, callers, uses, tests and impact. It adapts the product's `repo-graph/v1` and `engineering-graph/v1` and produces no graph of its own.

```bash
npm run --silent cli -- symbols callers handleExportMessage --product ../scenographist
```

- **Locator:** `{ commit, path, blob, startLine, endLine }`. `resolveSpan` reads it back and refuses another commit, a changed blob or lines that don't exist. `verifyQuote` also checks the text.
- **Ambiguity:** a name in several files returns the candidates. The index never picks one.
- **References:** bound by the TypeScript checker, so a shadowing name isn't a caller, and aliases, re-exports, namespaces and `await import()` are followed. Whatever can't be bound is in `unresolved`, and `complete` is then false.
- **Tests:** a static file link, a test that names the symbol and an executed line are three separate things. Execution counts only after the product's verifier accepts a report for the same commit.
- **Another revision:** `recheck` returns `current`, `moved`, `renamed`, `changed`, `ambiguous` or `removed`.

## Coverage

`tests/index/enumerate-reference.py` lists module-level names with tree-sitter, and SQL objects by running the migrations in SQLite. It shares no code with the index. Both sides must agree on name and line.

| Language | Reference | Found at the pin | Found with product PR 873's builder |
| --- | ---: | ---: | ---: |
| TypeScript | 8,399 | 99.4% | 100% |
| TSX | 1,633 | 100% | 100% |
| JavaScript | 2,522 | 99.4% | 100% |
| Python | 956 | **77.1%** | 100% |
| SQL | 171 | **86.5%** | 100% |
| All | 13,681 | 97.8% | 100% |

**L1 is blocked.** Python and SQL are below 90%, and nobody else has reviewed the reference. `gateCoverage` checks every language, so the overall figure can't hide a weak one.

A reference row's declared language must agree with the tracked filename. This keeps declarations in the measured language stratum. The gate rejects non-finite floors and values outside 90–100%.

The gaps are upstream: names bound inside `if`, `for`, `with` and `try` in Python, destructured names in TypeScript, and triggers and renamed tables in SQL. [Product PR 873](https://github.com/Scenographist/scenographist/pull/873) fixes them. It isn't in the pin, and this repository doesn't work around it.

How independent is this? The tools are third-party, but the same author wrote the enumerator and the index, after reading PR 873. The definition of "module level" is therefore not blind. Left out: 12 files that the tree-sitter grammar can't parse, 13 SQL files outside `migrations/`, 63 files outside the graph's roots, and class members.

### Callers

For 273 exported functions with a unique name (every eighth of 2,181), a text search found 1,297 candidate call lines. The index bound 1,288 of them. I read the other nine: strings, or other functions and methods with the same name. This sample can't show calls that text search misses too.

### Reproduce

Needs Python with `tree-sitter` 0.25.2, `tree-sitter-typescript` 0.23.2 and `tree-sitter-python` 0.25.0.

```bash
python3 tests/index/enumerate-reference.py --repo ../scenographist --commit 0c3769060f444938eb1e9a7a3e7d8a85b444665f > reference.json
```

```bash
node bin/run.mjs scripts/measure-index.ts ../scenographist reference.json
```

Reference digest: `d4d15b729bf93de93bc50f97eb1813dca88b95de366eaceedd8558ebeaefa1a1`. The file isn't committed.

## The pin and the latest product

Product PR 873 was merged on 2026-12-25 (`de9c8fb443edabf386632455b8d18275ade38685`). The pin has not moved: that is a decision of its own. Measured on a throwaway checkout, with the reference made again for the newer commit:

| | Pin `0c376906`, its own builder | Pin, builder of `c6376331` | `c6376331571a555799a2dfd069d705c2d3f6816a`, its own builder |
| --- | ---: | ---: | ---: |
| TypeScript | 99.4% of 8,399 | 100% | 100% of 9,248 |
| TSX | 100% of 1,633 | 100% | 100% of 1,755 |
| JavaScript | 99.4% of 2,522 | 100% | 100% of 2,737 |
| Python | 77.1% of 956 | 100% | 100% of 1,181 |
| SQL | 86.5% of 171 | 100% | 100% of 174 |
| Declarations missed | 306 of 13,681 | 0 | 0 of 15,095 |
| Listed by the index only | 0 | 1 | 1 |

So the index needs no change for the newer product, and moving the pin would close the Python and SQL gap. The reference still has no independent reviewer, so L1 stays blocked with either.

Not measured or not read at `c6376331`:

- 13 files where the tree-sitter grammar reports an error (12 at the pin). The index reads them; the reference leaves them out.
- 13 SQL files outside `migrations/`, and 64 files outside the roots of the product graph (63 at the pin).
- 1,027 of 2,882 files have no declarations: configuration, workflows, documents, images, and also 3 Rust, 3 GDScript and 17 shell files. They are listed with path and digest, without symbols, so code search cannot find them.

### On 28 December 2026

Product main `f8e349a0097ef0b040d1be85a26746d940ea5aac` with its own builder. Both lists were made again for it:

| | First list | Second list |
| --- | ---: | ---: |
| TypeScript | 12,340 of 12,340 | 12,735 of 12,766 |
| TSX | 2,217 of 2,217 | 2,292 of 2,292 |
| JavaScript | 3,458 of 3,458 | 3,475 of 3,475 |
| Python | 1,381 of 1,381 | 1,570 of 1,571, one on another line |
| SQL without columns | 206 of 206 | all |
| SQL with columns | not counted | 261 of 879 |

- All 21,443 locators read back from Git. What the second list has and the index doesn't: 618 table columns and 31 names in `.d.ts` files.
- 8,314 import links (5,621 at the pin), and none points to a file that isn't there. 15 imports are computed (6 at the pin) and stay listed as unknown.
- The pin is unchanged, and so is its result: Python and SQL are below 90% there.

## Files without declarations

`src/index/documents.ts` cuts documents at headings, workflows at jobs, and settings at tables and keys. Each section has the same locator as a declaration. Nothing in such a file is between two sections, so nothing is passed over in silence.

| | Pin `0c376906` | `f8e349a0` |
| --- | ---: | ---: |
| Files without a declaration | 1,113 of 2,681 | 1,300 of 3,520 |
| Of these, readable by section | 388 | 525 |
| Left: images, fixtures, tests | 634 | 672 |
| Left: other | 91 | 103 |

The other files are HTML, CSS, CSV, licence texts and lock files, a few type declarations, and Rust and shaders ([256](https://github.com/Scenographist/model/pull/256) reads those two). Sections over 32 KiB are left out and named, 14 at the pin, all of them stored measurements, inventories or registers.

`missingReferences` lists what a document names and the commit doesn't hold: files, `path#name`, line numbers and npm scripts. It leaves out what the root `.gitignore` excludes. Of 1,254 names at the pin (1,636 at `f8e349a0`) **one is missing at both**: `docs/dashboard-and-queue.md` names `worker/test/fixtures/review-tables.ts`, a file that neither commit holds. That is a reason to look, not a verdict: a person has to say whether the document is wrong before [memory](engineering-memory.md) may hold it as such. The check sees names in backticks only, and never whether a sentence is true.

## A second list, by a separate author

`tests/index/second-reference/enumerate.py` lists declarations with `@babel/parser`, Python's `ast` and SQLite. A separate agent wrote it, and didn't read the index, the first list or the product's graph builder. It covers every tracked script (1,692 at the pin, 1,845 at the candidate), and no file failed to parse. It has a wider idea of a declaration: columns inside `CREATE TABLE`, and `.d.ts` files.

| Listed by the index | Pin `0c376906` | Candidate `c6376331` |
| --- | ---: | ---: |
| TypeScript | 98.8% of 8,773 | 99.8% of 9,635 |
| TSX | 100% of 1,673 | 100% of 1,817 |
| JavaScript | 99.3% of 2,537 | 100% of 2,752 |
| Python | **79.8%** of 942 | 100% of 1,162 |
| SQL without columns | **68.3%** of 199 | 100% of 203 |
| SQL with columns | **20.0%** of 809 | **28.0%** of 819 |
| All without columns | 97.3% of 14,124 | 99.9% of 15,569 |
| All | 93.5% of 14,734 | 96.2% of 16,185 |

- **"15,095 of 15,095" holds only for the first list's definition.** This list also finds 20 names in `.d.ts` files and 590 columns that the index leaves out at the candidate. The index lists a column only where a migration adds one.
- Every one of the 14,494 locators at the pin (16,382 at the candidate) reads back from Git and shows its name. No key is given twice. 1,270 names (1,505) are declared in more than one file, and a lookup returns them all.
- The index lists 18 rows more at the pin and 59 at the candidate: SQL objects that a later migration drops, Python names that are bound again, and `declare global`.
- Its author also checked it, on 80 random entries. That is a second opinion by an agent. It isn't the human review that the gate asks for.

**L1 stays blocked at the pin** whichever list counts: Python and SQL are below 90%. At the candidate it depends on whether table columns are supported symbols. That is for the owner to decide before the pin moves.

```bash
node bin/run.mjs scripts/compare-index.ts ../scenographist list.json
```

`manifest.json` beside the script holds the counts and digests per commit.

## Product pull requests at this pin

- **873** (head `9a4fab2f8406d14603d5ef882549d05b4211728c`, merged since): same graph contract, more declarations. The index works with either builder; symbol ids of existing declarations don't change.
- **968** (head `4e8ee4471e2e58c37272a0eacb09d3e81d6fc78c`): leaves both graph modules as they are.

Neither is in the pin.

## Limits

- References are resolved for TypeScript and JavaScript only. Python and SQL say `unsupported-language`. The [native index](native/index.md) (#228) lists both in full and resolves what their syntax names.
- No library types are loaded, so a member call on an untyped receiver is listed as unresolved.
- Six computed imports in the product could reach any module, so an exported symbol's callers are never reported as complete.
- Building the index takes about 9 seconds and 800 MB. Nothing is cached between runs.

## Rollback

Revert the commit.

## Source history

`sceno-model source-history <file> [--depth N]` compares one literal file path along the pinned Product commit's first-parent ancestry. For every change it reports the commit, parent, and exact before and after Git blob IDs and modes. The depth counts commit comparisons and defaults to 16, with a maximum of 64. Shallow history and a capped comparison window yield an incomplete result. A move ends history at the old path. Use the symbol revision comparison to check whether the same declaration is at a different path in the next revision.
