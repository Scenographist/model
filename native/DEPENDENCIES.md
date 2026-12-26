# Third-party crates

Each crate that is locked in `Cargo.lock`, with its licence as its own manifest states it (`cargo metadata`). `tests/native/interface.test.ts` fails when a locked crate is missing here. All come from crates.io, and `Cargo.lock` holds the SHA-256 of each archive.

## Chosen

| Crate | Licence | Why | What it is allowed to do |
|---|---|---|---|
| `sha2` 0.11.3 | MIT OR Apache-2.0 | Digests of meshes and scenes have to equal those of Node's `crypto`. Writing SHA-256 again would be one more thing to review. | Computes. No network, no files. |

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

These crates contain `unsafe` code of their own, for processor instructions. The rule against `unsafe` covers the crates of this repository.

## Add one

1. Write the exact version with `=` in `[workspace.dependencies]`.
2. Say here why it is needed and what it may do.
3. Read its build script, if it has one: a build script runs on the machine that builds.
