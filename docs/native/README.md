# Native kernels (#211)

`native/` is a Rust workspace for calculations that were measured to be slow in TypeScript. TypeScript stays the reference and the default. The product does not call the native code. In this repository only the model service does, next to the TypeScript answer, which is the one that counts ([stages](../native-migration/cutover.md)).

| Crate | Holds | Issue |
|---|---|---|
| `sceno-types` | errors, limits, units, exact amounts, axis frames, typed buffers, digests, identity of a scene | #217 |
| [`sceno-geometry`](geometry.md) | exact predicates, topology, solid check, volume, transforms, boxes | #221 |
| [`sceno-scene`](scene.md) | one revision as one reader sees it, batches of questions, and what changed between two | #224 |
| [`sceno-spatial`](spatial.md) | trees over boxes and faces: overlap, nearest, rays, moving boxes | #223 |
| [`sceno-constraints`](constraints.md) | layouts that keep every hard limit, proofs that there is none, and the check of a ranking | #230 |
| [`sceno-interop`](interop.md) | reads GLB files into checked data in metres, and names what it left out | #231 |
| `sceno-ffi` | the program `sceno-native`: the only process boundary | #217, protocol #222 |

Further crates come with their issues. A crate in `native/crates/` joins the workspace by being there.

## Rules

- **Units.** Metres, right-handed, Y up, unless a value carries another `Frame`. Unit ratios are fractions of whole numbers, so 25.4 mm is one inch exactly.
- **Precision.** Every computation is in `f64`. `f32` exists only in buffers from outside, and the result says that it was there.
- **Range.** A coordinate beyond ±10,000 m is refused, as in `src/spatial/geometry`. So are NaN and infinities.
- **Memory.** Core functions borrow `&[P3]` and `&[Tri]`. Bytes from outside are converted once, in `sceno-types/src/buffer.rs`; that is the only copy of a large mesh. A count is checked against the limits and against the bytes that are really there before memory is asked for.
- **Errors.** Damaged input gives an `Error` with a stable `Code`. `panic`, `unwrap` and `expect` are compile errors outside tests, and an overflow stops the call also in a release build.
- **Time.** Work is bounded by a count of steps and not by a clock, so the same input gives the same answer on every machine. A `Cancel` switch ends a call from another thread.
- **`unsafe`.** Forbidden in the whole workspace. There is no C interface: the process boundary comes first (#211), and an in-process binding needs its own measurement and review.

## Why conversion and not zero-copy

A borrowed view of `f64` needs aligned, little-endian, contiguous data that nobody else changes. Bytes from a pipe or a file promise none of this, and a wrong assumption is undefined behaviour. The conversion also has to read every number once to refuse NaN and indices without a vertex. So it copies once and says so.

## Build and test

Rust 1.97.0 is pinned in `native/rust-toolchain.toml`; `rustup` installs it. Crates are pinned in `Cargo.lock`, see [DEPENDENCIES.md](../../native/DEPENDENCIES.md).

```bash
cd native && cargo fmt --check && cargo clippy --locked --all-targets -- -D warnings && cargo test --locked && cargo test --release --locked
```

`tests/native/interface.test.ts` checks the shared fixtures against their TypeScript source, as part of `npm test`.

## Threats

| Threat | Answer |
|---|---|
| a header that promises a huge size | the table of sizes is checked against the limits before a section is read, and memory grows with the bytes that arrive |
| a mesh that names a vertex that is not there | refused while reading, so later code never sees it |
| endless work | a budget of steps; the caller can also end the process |
| damaged or cut input | every byte is covered by a check, and after an error the program stops |
| code from a dependency | exact versions, archive digests, a reason for each |

Not covered: a caller that means harm and has the right to start the program. There is no sandbox around the process and no limit on its memory other than the counts above.

How the crates of all branches come together: [workspace.md](workspace.md).

From a layout of the solver to an edit of the product: [roundtrip.md](roundtrip.md). What the solver misses, and lists longer than 64: [coverage.md](coverage.md).

What is met and what is open for each issue: [closure.md](closure.md).

## Limits of this evidence

- Damaged input was tested with 80,000 random cases from fixed seeds. That is a test with random input, not coverage-guided fuzzing.
- Everything ran on x86-64 Linux. Big-endian input is tested; a big-endian machine is not.

## Roll back

Revert the commit. It adds `native/`, `docs/native/`, `contracts/native-compute/` and `tests/native/`, and changes nothing else.
