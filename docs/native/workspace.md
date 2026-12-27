# One Rust workspace for all native crates (#217)

`native/Cargo.toml` is the only list of crates and versions. A crate says `serde.workspace = true` and names no version of its own.

## Who is in, and who has its own lock

| Crate | Issue | Lock |
|---|---|---|
| `sceno-types`, `sceno-ffi` | #217 | `native/Cargo.lock` |
| `sceno-geometry`, `sceno-spatial`, `sceno-scene`, `sceno-constraints`, `sceno-interop` | #221, #223, #224, #230, #231 | `native/Cargo.lock` |
| `sceno-protocol`, `sceno-compute` | #219, #248 | `native/Cargo.lock` |
| `sceno-index`, `sceno-retrieval` | #228, #240 | `native/Cargo.lock` |
| `sceno-simulation`, `sceno-temporal` | #238, #241 | their own for now, and they can join |
| `sceno-gpu` | #216, #237 | its own, on purpose: `wgpu` brings about 100 crates, and a change here must not change the GPU build |
| `sceno-job` | #244 | its own, on purpose: it can use `sceno-gpu` |

**To let `sceno-simulation` or `sceno-temporal` join,** do three things in one commit: remove `[workspace]` and `[profile.release]` from its `Cargo.toml`, remove its `Cargo.lock` and `rust-toolchain.toml`, and remove it from `exclude` in `native/Cargo.toml`. One without the other does not build. Its tests then run with those of the workspace.

## Bring branches together

The manifest holds the crates of all open pull requests. The code of the branches does not collide. Only shared lists do:

| File | What to do |
|---|---|
| `native/Cargo.toml` | take this one whole |
| `native/Cargo.lock` | take either side, then `cargo metadata --format-version 1 > /dev/null` in `native/` adds what is missing and changes no version, because all are exact. Look at the diff: only new entries |
| `native/DEPENDENCIES.md`, `contracts/testing/skips.v1.json`, `scripts/product-tests.ts` | keep the lines of both sides, each crate and each test once |

A new crate of others, or another version, is a change to `native/Cargo.toml` with its reason in `DEPENDENCIES.md`.

**Tried** on 27 December 2026 with the open pull requests 254, 255, 263, 278, 284, 286, 279, 282, 266, 270 and 285 in one tree, `sceno-simulation` and `sceno-temporal` included: 13 crates with one lock, 175 tests pass in debug and 175 in release, and clippy and fmt are clean. One crate is there in two versions: `syn`, which only runs while building. `sceno-gpu` passes its 11 tests that need no device from its own lock, and `sceno-job` builds from its own. The tree itself was thrown away.

## Check it

```bash
cd native && cargo fmt --check && cargo clippy --locked --all-targets -- -D warnings && cargo test --locked && cargo test --release --locked
```
