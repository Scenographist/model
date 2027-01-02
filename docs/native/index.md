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
| SQL, on the line that `renamedAt` gives | 2 | 2 |
| Listed here only | 0 | 0 |
| Locators that don't read back from Git | 0 of 12,283 | 0 of 13,500 |

- The last two are tables that a migration renames. The list names the line of the rename, the index the line of `CREATE TABLE`, which is where the columns stand. `renamedAt` now gives the other line.
- I tuned the SQL rules on the pin. `fc301ba1` was read once after that. It showed two names too many, caught errors (`except E as x`), which I then removed. So its zero is no longer unseen; the recall was the same before.
- **Calls** at `fc301ba1`: Python's `ast` sees 11,712. The index lists 4,351 and counts the other 7,361 as unbound, so none is lost. It resolves 2,425 (2,300 before), and `jedi` 0.19.2 gives the same place for all. At the pin: 9,141 seen, 3,406 listed, 1,917 resolved (1,814 before), all the same.
- No list exists for Rust, shaders, C++ or configuration. Only written examples cover those.

Relations, each compared with a reference that shares no code with the index: Python's `sqlite3` runs the migrations and gives its catalogue, SQLite's authorizer says what a query touches, Babel reads the TypeScript, `jedi` the Python. "Same of reference":

| | Pin | `fc301ba1` |
| --- | ---: | ---: |
| Column to its table | 601 of 601 | 636 of 636 |
| Index to table, to column | 69 of 69, 118 of 118 | 76 of 76, 130 of 130 |
| Foreign key to table, to column | 86 of 86, 95 of 95 | 87 of 87, 96 of 96 |
| Trigger to table; what views and triggers use | 51 of 51, 19 of 19 | 53 of 53, 22 of 22 |
| Tables of queries in strings that SQLite can compile | 1,207 of 1,213 | 1,482 of 1,488 |
| Tables of queries with computed parts, against a pattern | 100 of 105 | 211 of 216 |
| Paths that begin at the file itself | 188 of 188 | 244 of 244 |
| Test file to the Python declaration it names | 32 of 32 | 40 of 40 |

- Nothing was listed that the reference doesn't have. Of the six queries that differ, three name a table that two databases have and say `ambiguous`; the other three name a view, and SQLite looks through it.
- I corrected both sides while I compared them, at both commits. So these are no unseen numbers.
- 40 strings at the pin (75 later) begin as a query and aren't fully read, mostly because the table is computed. They are listed as `query`, `unknown`, and counted in `unreadQueries`.
- The product has no class with a base in its own repository. Inheritance was therefore checked on published packages, by importing them and looking up what each resolved name holds. In `jinja2`, `pypdf`, `fsspec`, `packaging` and `pathspec` no resolved call or base went elsewhere. In `pluggy` two classes give another `__module__` than the file that declares them, which is right here. In `pygments` 35 of about 7,300 hold a wrapper that a metaclass puts around the declared method. That script isn't in this repository.

| Speed and memory | Pin |
| --- | ---: |
| Cold: 596 files, 4.1 MB, policy asked per file | 0.49 to 0.53 s |
| The same commit again, nothing parsed | 30 to 32 ms |
| Pin to `fc301ba1`, 101 files sent | 0.29 s |
| Lookup, p50 and p95 | 0.05 and 0.14 ms |
| References, p50 and p95 | 0.04 and 0.09 ms |
| Peak memory of the process | 35 MB |
| Cold with `scripts`: 1,573 more files, 14.4 MB | 2.4 s, 37 MB |

The build before this one took 0.42 to 0.44 s cold and 34 MB, measured in turns with it. So the new relations cost about 16% of a cold start. The machine was shared.

The TypeScript index takes 10 s and 373 MB, but it reads 13,400 TypeScript declarations as well, so the two don't compare. Reading from Git isn't in these times.

The raw results, with the digest of the program that gave them: [`measured.v1.json`](measured.v1.json).

The benchmark uses the adapter's tracked file selection, including C/C++, shader and stub extensions. Its bytes and throughput use the files actually read. `oversizeFiles` records the inputs that the index marks too large. With `--compiler`, lookup timings use the same probe names on both paths. The two indexes cover different declarations, and the compiler receipt records exact and ambiguous results separately.

## How it works

- **No reach.** The process has no arguments, no environment and no path to open. It gets the bytes of files that `allowed` admitted, and checks each one against its Git ID.
- **Incremental.** An extract belongs to project, blob and language. A new commit sends only blobs that aren't known.
- **Scopes.** A question names scope, project, principal, commit and epoch, and all must match. Names are resolved inside the scope, so a target in a denied file reads `unknown`, like one that doesn't exist. Counts cover allowed files only.
- **Revocation.** A higher epoch deletes every extract and scope of the project. `NativeIndex` rechecks the epoch and admitted files around queries and checks source authorization before resolving citations. A detected withdrawal closes the scope. Open a new scope with current rights to resume.
- **Identity.** The ID comes from path, language, kind, name and order among equals. It stays the same when lines move. `digest` tells whether the text changed.
- **SQL** files in a `migrations` folder run in order. So a declaration knows whether a later file drops it, or what it is called now. If one file of the folder can't be read to its end, `dropped` is null for all that no other file drops: nobody knows what the unreadable part removes.
- **Relations.** SQL: `column-of`, `references`, `index-on`, `trigger-on`, `reads`, `writes`, `alters`, `renames`, `drops`. Python: `import`, `import-all`, `call`, `inherits`. Strings: `reads`, `writes`, `query`, `path`, `starts`. Each says `resolved`, `ambiguous` or `unknown`.
- **Queries in strings.** A computed part is a hole. SQLite's grammar reads the text around it, and a table whose name touches a hole isn't given. A table resolves only when one of that name is left after all SQL files, its run could be read to the end, and the file itself creates none of that name.
- **TypeScript and JavaScript** add queries and paths only with `{ scripts: true }`. TypeScript's own parser finds the strings and the native side reads them. No declaration comes from there.
- **Paths** resolve only to a file that exists at the commit and may be read. One from where the program runs resolves only when the root and the file's folder don't both have it. A file that names itself is left out.
- **`self.m()`, `cls.m()` and `x = C(); x.m()`** resolve when the class or its single line of bases has the method, no subclass overrides it, and nothing in the file assigns an attribute of that name. Otherwise they stay unbound or say `ambiguous`.
- **`tests(id)`** gives the test files that name a declaration, and apart from them those that import its whole file. It reads text: it doesn't say that a test ran. For TypeScript, `SymbolIndex.tests` answers.
- **`callGraph(name, { commit, direction, path, depth })`** follows Python call relations by symbol ID. Use the full expected commit and supply `path` when a name occurs in several files. The traversal records module-level callers and visible unresolved callees without following them. Each site has a Git commit, path, blob and line, which `quote` resolves. Sites with identical endpoints, status and source line share a citation. The default is one hop, with a ceiling of ten hops, 128 expanded declarations and 512 sites. Hitting a site, expansion or native page limit can make the result `truncated`. Every result is partial because dynamic calls may be unavailable.
- **States:** `complete`, `partial`, `too-large`, `not-utf8`, `timed-out`, `failed`. What the grammar couldn't read is never guessed, and `languages[…].notComplete` gives the file and the lines.
- **Configuration** gives keys two levels deep, never values. A pair with an error in it, or without a plain key, is left out.
- **A Python name bound in two ways**, such as `try: import a as x` and `except ImportError: import b as x`, is bound to neither. In a package, `import json` isn't the `json.py` beside it.

## Threat boundary

The files are untrusted. The caller is trusted with the rights: no principal talks to the process. A file over 1 MiB isn't parsed, a parse ends after 2 s, names stop at 1,000 bytes each and 8 MiB in a file, hashing at 64 MiB, nesting stops at 100 levels, and a panic in a parser becomes `failed`. The grammars are C code and could crash the process. Then every request refuses with `native-stopped`; nothing falls back in silence. It holds 64 open scopes. One more closes the oldest of the project with the most, so a caller that never closes doesn't lock out others. There is no sandbox around it yet: that is for the supervisor of #222.

## Limits

- References are what the syntax itself names, and never complete. A call on a parameter isn't bound, even with an annotation, because Python doesn't enforce it. Nor is one on an attribute or a returned object; `unboundCalls` counts them.
- Rust calls and macros aren't followed, only `mod` and `use`. The preprocessor of C and GLSL doesn't run: both branches of an `#if` are listed.
- One run of migrations looks through at most 50 million names for its drops and renames. Beyond that nothing of it is resolved. A script that is too deep or holds too many strings is `partial`.
- A table that only an unreadable SQL file creates isn't known, so a query can resolve to one of the same name in another folder.
- A statement that SQLite can't read ends its file.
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
node bin/run.mjs scripts/measure-native-index.ts ../scenographist --against list.json --compiler --calls
```

`--calls` measures three-hop caller and callee queries and verifies the returned citations with Git. The local operator can use `sceno-model symbols native-callers` and `sceno-model symbols native-callees` against the pinned Product revision. For TypeScript, continue to use `sceno-model symbols callers`, `uses` and `impact`.

`list.json` comes from `tests/index/second-reference/enumerate.py`.

```bash
python tests/index/second-reference/calls.py ../scenographist fc301ba131ee00d04d3dac59795a188d61896a15 native/target/release/sceno-index
```

That one needs `jedi` 0.19.2, which is no dependency of this repository.

```bash
node bin/run.mjs scripts/measure-native-index.ts ../scenographist --commit fc301ba131ee00d04d3dac59795a188d61896a15 --before 0c3769060f444938eb1e9a7a3e7d8a85b444665f --links links.json
```

```bash
BABEL_PARSER=/path/to/@babel/parser python tests/index/second-reference/links.py ../scenographist fc301ba131ee00d04d3dac59795a188d61896a15 links.json
```

## Roll back

Remove `src/index/native.ts` and `script-texts.ts`, its test and script, and the crate. Nothing else imports them.
