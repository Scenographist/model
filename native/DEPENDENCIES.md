# Third-party crates

Each crate that is locked in `Cargo.lock`, with its licence as its own manifest states it (`cargo metadata`). `tests/native/interface.test.ts` fails when a locked crate is missing here. All come from crates.io, and `Cargo.lock` holds the SHA-256 of each archive.

## Chosen

| Crate | Licence | Why | What it is allowed to do |
|---|---|---|---|
| `sha2` 0.11.3 | MIT OR Apache-2.0 | Digests of meshes and scenes have to equal those of Node's `crypto`. Writing SHA-256 again would be one more thing to review. | Computes. No network, no files. |
| `libm` 0.2.16 | MIT | Sine and cosine with the same bits on every system. Those of the standard library come from the system. | Computes. |
| `serde_json` 1.0.157 | MIT OR Apache-2.0 | Reads the questions about layouts in `sceno-ffi`, and the shared fixtures. It is in the program since #230; before that only in tests. It stops at 128 levels of nesting, and a question is at most 16 MiB. The product's `scripts/backend-spike` uses the same version. | Reads text it is given. |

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

Locked and never built: `serde` 1.0.230, `serde_derive` 1.0.230, `proc-macro2` 1.0.112, `quote` 1.0.47, `syn` 3.0.10 (MIT OR Apache-2.0) and `unicode-ident` 1.0.27 (also Unicode-3.0). `serde_core` names them only to keep versions together; `cargo tree` lists them for no target that is built here.

`serde_json`, `serde_core` and `zmij` have build scripts. They were read at these versions: they ask `rustc` for its version, choose features by it, and write one small module into the build folder.

These crates contain `unsafe` code of their own, for processor instructions. The rule against `unsafe` covers the crates of this repository.

## Add one

1. Write the exact version with `=` in `[workspace.dependencies]`.
2. Say here why it is needed and what it may do.
3. Read its build script, if it has one: a build script runs on the machine that builds.
