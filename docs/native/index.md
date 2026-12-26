# Native symbol index (#228)

`native/crates/sceno-index` lists declarations and relations of Python, SQL, Rust, WGSL, GLSL, C, C++ and configuration files. `src/index/native.ts` starts it and asks it. TypeScript and JavaScript stay with the TypeScript compiler ([symbol-index.md](../symbol-index.md)): it binds names, and a structural parser can't.

Nothing uses it by default yet. `mergeRecords` gives one retrieval corpus from both sides.

## Why these languages only

Measured at the pin on this container (4 CPUs, Xeon 2.1 GHz):

| Part of the TypeScript index | Time |
| --- | ---: |
| Product graph, built again for each step | 3.3 s |
| Inventory | 7.2 s |
| Open | 2.9 s |
| First reference question, which starts the compiler | 3.4 s |
| A second one | 15 ms |

Most of the time goes to building the product's own graph three times, not to parsing. Another language wouldn't change that. The index was weak elsewhere: Python 79.8% and SQL 20.0% of the second reference list, columns included, and no references for either.

## Parsers

| Language | Parser | Files of the pin with an error |
| --- | --- | ---: |
| Python, Rust, WGSL, TOML, YAML | tree-sitter grammars, exact versions | 0 of 94 |
| JSON | tree-sitter-json | 1 of 453, a test file that is broken on purpose |
| SQL | `sqlite3-parser`, SQLite's own grammar | 0 of 49. The tree-sitter grammar failed on 16. |
| GLSL, C, C++ | tree-sitter grammars | the pin has none |

## Measured

Coverage against the second reference list (`tests/index/second-reference`), which uses Python's `ast` and SQLite itself:

| | Pin `0c376906` | Product main `fc301ba1` |
| --- | ---: | ---: |
| Python, same name and line | 942 of 942 | 1,269 of 1,269 |
| SQL with columns, same name and line | 807 of 809 | 858 of 860 |
| SQL, right name on another line | 2 | 2 |
| Listed here only | 0 | 0 |
| Locators that don't read back from Git | 0 of 12,283 | 0 of 13,500 |

- The two other lines are tables that a migration renames. The list names the line of the rename, the index the line of `CREATE TABLE`.
- I tuned the SQL rules on the pin. `fc301ba1` was read once after that. It showed two names too many, caught errors (`except E as x`), which I then removed. So its zero is no longer unseen; the recall was the same before.
- **Calls:** `jedi` 0.19.2 went to the definition of all 4,056 call sites in Python that name something the file binds. Of 2,153 that the index resolved, it gave the same place for 2,150. The other three are lines with two calls of one name, where my script compared the wrong one. It resolved one that the index left unknown: a name that another file only passes on.
- No list exists for Rust, shaders, C++ or configuration. Only written examples cover those.

| Speed and memory | Pin |
| --- | ---: |
| Cold: 596 files, 4.1 MB, policy asked per file | 0.47 s |
| The same commit again, nothing parsed | 32 ms |
| Lookup, p50 and p95 | 0.05 and 0.11 ms |
| References, p50 and p95 | 0.04 and 0.06 ms |
| Peak memory of the process | 34 MB |

The TypeScript index takes 10 s and 373 MB, but it reads 13,400 TypeScript declarations as well, so the two don't compare. Reading from Git isn't in these times.

## How it works

- **No reach.** The process has no arguments, no environment and no path to open. It gets the bytes of files that `allowed` admitted, and checks each one against its Git ID.
- **Incremental.** An extract belongs to project, blob and language. A new commit sends only blobs that aren't known.
- **Scopes.** A question names scope, project, principal, commit and epoch, and all must match. Names are resolved inside the scope, so a target in a denied file reads `unknown`, like one that doesn't exist. Counts cover allowed files only.
- **Revocation.** A higher epoch deletes every extract and scope of the project. `NativeIndex` reads the epoch again after each answer and throws away one made under old rights.
- **Identity.** The ID comes from path, language, kind, name and order among equals. It stays the same when lines move. `digest` tells whether the text changed.
- **SQL** files in a `migrations` folder run in order. So a declaration knows whether a later file drops it, or what it is called now.
- **States:** `complete`, `partial`, `too-large`, `not-utf8`, `timed-out`, `failed`. What the grammar couldn't read is never guessed, and `languages[…].notComplete` gives the file and the lines.
- **Configuration** gives keys two levels deep, never values.

## Threat boundary

The files are untrusted. The caller is trusted with the rights: no principal talks to the process. A file over 1 MiB isn't parsed, a parse ends after 2 s, nesting stops at 100 levels, and a panic in a parser becomes `failed`. The grammars are C code and could crash the process. Then every request refuses with `native-stopped`; nothing falls back in silence. There is no sandbox around it yet: that is for the supervisor of #222.

## Limits

- References are what the syntax itself names, and never complete. Calls through a variable, `self` or an object aren't bound; `unboundCalls` counts them.
- Rust calls and macros aren't followed, only `mod` and `use`. The preprocessor of C and GLSL doesn't run: both branches of an `#if` are listed.
- A view's tables aren't related. A statement that SQLite can't read ends its file.
- Shader text inside TypeScript strings isn't read.
- The framing is one JSON object per line. #222 replaces it.
- L1 stays blocked: nobody but agents has reviewed the reference lists.

## Run

```bash
cargo test --locked --manifest-path native/Cargo.toml -p sceno-index
```

```bash
cargo build --locked --release --manifest-path native/Cargo.toml -p sceno-index
```

```bash
node bin/run-tests.mjs tests/index/native.test.ts
```

```bash
node bin/run.mjs scripts/measure-native-index.ts ../scenographist --against list.json --compiler
```

`list.json` comes from `tests/index/second-reference/enumerate.py`.

## Roll back

Remove `src/index/native.ts`, its test and script, and the crate. Nothing else imports them.
