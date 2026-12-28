# Third-party crates

Each crate that is locked in `Cargo.lock`, with its licence as its own manifest states it (`cargo metadata`). `tests/native/interface.test.ts` fails when a locked crate is missing here. All come from crates.io, and `Cargo.lock` holds the SHA-256 of each archive.

## Chosen

`native/Cargo.toml` names the crates of all branches from the start, so that they do not collide there. Some of these are therefore not locked yet.

| Crate | Licence | Why | What it is allowed to do |
|---|---|---|---|
| `sha2` 0.11.3 | MIT OR Apache-2.0 | Digests of meshes and scenes have to equal those of Node's `crypto`. Writing SHA-256 again would be one more thing to review. | Computes. No network, no files. |
| `gltf-json` 1.4.1 | MIT OR Apache-2.0 | The structure of glTF 2.0 and a check of its references, for #231. Four faults of it and what is done about them are in `docs/native/interop.md`. | Reads text it is given. |
| `serde` 1.0.230 | MIT OR Apache-2.0 | `gltf-json` needs it. Used here to read places as `f64` and to write the answer without building a tree first. Requests and answers of `sceno-index`. | Reads and writes text. |
| `libm` 0.2.16 | MIT | Sine and cosine with the same bits on every system. Those of the standard library come from the system. | Computes. |
| `serde_json` 1.0.157 | MIT OR Apache-2.0 | Reads the questions about layouts in `sceno-ffi`, and the shared fixtures. It is in the program since #230; before that only in tests. It stops at 128 levels of nesting, and a question is at most 16 MiB. The product's `scripts/backend-spike` uses the same version. Requests and answers of `sceno-index`. | Reads text it is given. |
| `bumpalo` 3.20.3 | MIT OR Apache-2.0 | `sqlite3-parser` takes its memory from it. | Computes. |
| `fallible-iterator` 0.3.0 | MIT/Apache-2.0 | The interface of `sqlite3-parser`. | Computes. |
| `sha1` 0.11.0 | MIT OR Apache-2.0 | A blob has to have the Git ID it is sent under. | Computes. |
| `sqlite3-parser` 0.17.0 | Apache-2.0/MIT | SQLite's own grammar. The tree-sitter grammar for SQL failed on 16 of the product's 49 SQL files, this one on none. | Computes. Its build script compiles the Lemon parser generator and runs it. |
| `tree-sitter` 0.27.3 | MIT | Reads a file with errors and still gives exact spans for the rest. Writing parsers again was ruled out in #228. | Computes. Its build script compiles C from the archive. |
| `tree-sitter-cpp` 0.23.4 | MIT | Grammar for C and C++. | Computes. Its build script compiles C from the archive. |
| `tree-sitter-glsl` 0.2.0 | MIT | Grammar for GLSL. | Computes. Its build script compiles C from the archive. |
| `tree-sitter-json` 0.24.8 | MIT | Grammar for JSON. | Computes. Its build script compiles C from the archive. |
| `tree-sitter-python` 0.25.0 | MIT | Grammar for Python. | Computes. Its build script compiles C from the archive. |
| `tree-sitter-rust` 0.24.2 | MIT | Grammar for Rust. | Computes. Its build script compiles C from the archive. |
| `tree-sitter-toml-ng` 0.7.0 | MIT | Grammar for TOML. | Computes. Its build script compiles C from the archive. |
| `tree-sitter-wesl` 0.1.0 | MIT | Grammar for WGSL. The older grammars do not know `alias`, `override` and `const`. | Computes. Its build script compiles C from the archive. |
| `tree-sitter-yaml` 0.7.2 | MIT | Grammar for YAML. | Computes. Its build script compiles C from the archive. |
| `unicode-normalization` 0.1.26 | (MIT OR Apache-2.0) AND Unicode-3.0 | Both sides of the search have to take words apart alike, and JavaScript does it after NFKC. | Computes. |

## Brought by them

| Crate | Licence |
|---|---|
| `block-buffer` 0.12.3 | MIT OR Apache-2.0 |
| `cfg-if` 1.0.5 | MIT OR Apache-2.0 |
| `cpufeatures` 0.3.2 | MIT OR Apache-2.0 |
| `crypto-common` 0.2.2 | MIT OR Apache-2.0 |
| `digest` 0.11.3 | MIT OR Apache-2.0 |
| `hybrid-array` 0.4.16 | MIT OR Apache-2.0 |
| `libc` 0.2.192 (not used on x86-64) | MIT OR Apache-2.0 |
| `typenum` 1.20.1 | MIT OR Apache-2.0 |
| `itoa` 1.0.19 | MIT OR Apache-2.0 |
| `memchr` 2.8.4 | Unlicense OR MIT |
| `serde_core` 1.0.230 | MIT OR Apache-2.0 |
| `zmij` 1.0.23 | MIT |

Used while building since #231, and in no program: `serde_derive` 1.0.230, `gltf-derive` 1.4.1, `proc-macro2` 1.0.112, `quote` 1.0.47, `syn` 3.0.10 and `syn` 2.0.119 (MIT OR Apache-2.0), `inflections` 1.1.1 (MIT) and `unicode-ident` 1.0.27 ((MIT OR Apache-2.0) AND Unicode-3.0). They write code from the shape of a type. `gltf-derive` wants the older `syn`.

`serde_json`, `serde`, `serde_core`, `zmij`, `quote` and `proc-macro2` have build scripts. They were read at these versions: they ask `rustc` for its version, choose features by it, and write at most one small module into the build folder. `proc-macro2` also compiles a small file of its own to see what `rustc` can do.
| `aho-corasick` 1.1.5 | Unlicense OR MIT |
| `bitflags` 2.13.2 | MIT OR Apache-2.0 |
| `cc` 1.16.0 | MIT OR Apache-2.0 |
| `equivalent` 1.0.3 | Apache-2.0 OR MIT |
| `find-msvc-tools` 0.1.18 | MIT OR Apache-2.0 |
| `hashbrown` 0.17.2 | MIT OR Apache-2.0 |
| `indexmap` 2.15.0 | Apache-2.0 OR MIT |
| `log` 0.4.35 | MIT OR Apache-2.0 |
| `proc-macro2` 1.0.112 | MIT OR Apache-2.0 |
| `quote` 1.0.47 | MIT OR Apache-2.0 |
| `regex` 1.13.2 | MIT OR Apache-2.0 |
| `regex-automata` 0.4.19 | MIT OR Apache-2.0 |
| `regex-syntax` 0.8.12 | MIT OR Apache-2.0 |
| `serde_derive` 1.0.230 | MIT OR Apache-2.0 |
| `shlex` 2.0.1 | MIT OR Apache-2.0 |
| `streaming-iterator` 0.1.9 | MIT OR Apache-2.0 |
| `syn` 3.0.10 | MIT OR Apache-2.0 |
| `tinyvec` 1.13.3 | Zlib OR Apache-2.0 OR MIT |
| `tinyvec_macros` 0.1.1 | MIT OR Apache-2.0 OR Zlib |
| `tree-sitter-language` 0.1.9 | MIT |
| `unicode-ident` 1.0.27 | (MIT OR Apache-2.0) AND Unicode-3.0 |

Used while building since #231, and in no program: `serde_derive` 1.0.230, `gltf-derive` 1.4.1, `proc-macro2` 1.0.112, `quote` 1.0.47, `syn` 3.0.10 and `syn` 2.0.119 (MIT OR Apache-2.0), `inflections` 1.1.1 (MIT) and `unicode-ident` 1.0.27 ((MIT OR Apache-2.0) AND Unicode-3.0). They write code from the shape of a type. `gltf-derive` wants the older `syn`.

`serde_json`, `serde`, `serde_core`, `zmij`, `quote` and `proc-macro2` have build scripts. They were read at these versions: they ask `rustc` for its version, choose features by it, and write at most one small module into the build folder. `proc-macro2` also compiles a small file of its own to see what `rustc` can do.

These crates contain `unsafe` code of their own, for processor instructions. The rule against `unsafe` covers the crates of this repository.

## Add one

1. Write the exact version with `=` in `[workspace.dependencies]`.
2. Say here why it is needed and what it may do.
3. Read its build script, if it has one: a build script runs on the machine that builds.
