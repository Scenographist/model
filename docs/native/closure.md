# Closure packets of the native geometry work

Six native issues and eight older ones, on 27 December 2026. Rust and the native tests were run at `6056730b`, the top of the stack. The whole TypeScript suite and the older issues were run at `43c763c8`; the commit after it changes only the Rust text of one refusal, its test and a sentence. The packets of all 68 issues at `main` are in [closure-packets.md](../closure-packets.md); this page is newer for the issues it names.

**No issue can close now.** None has an independent review by a person, and none of the native work is on `main`.

## The stack

Merge from the top of this list to the bottom. Each contains the one before.

| Pull request | Head | For |
|---|---|---|
| [254](https://github.com/Scenographist/model/pull/254) | `d74710ca` | #217, workspace and channel |
| [255](https://github.com/Scenographist/model/pull/255) | `b96148e5` | #221, exact geometry |
| [263](https://github.com/Scenographist/model/pull/263) | `2e2a6cd5` | #224, scene graph |
| [278](https://github.com/Scenographist/model/pull/278) | `0f9ace2a` | #223, index and sweeps |
| [284](https://github.com/Scenographist/model/pull/284) | `d0042735` | #230, layout solver |
| [286](https://github.com/Scenographist/model/pull/286) | `f565d02a` | #231, GLB |
| [298](https://github.com/Scenographist/model/pull/298) | `346000b3` | #221, #61: proofs by hand and speed |
| [299](https://github.com/Scenographist/model/pull/299) | `4b731eec` | #224, #223: sight, camera, frames |
| [302](https://github.com/Scenographist/model/pull/302) | `17243dff` | #230: four different endings |
| [304](https://github.com/Scenographist/model/pull/304) | `b0c3479b` | #231: STEP and IFC libraries tried |
| [309](https://github.com/Scenographist/model/pull/309) | `6056730b` | #24, #230, #61, #221: one corpus |

## Environment and commands

Linux x86-64, 4 cores, Xeon 2.10 GHz, Rust 1.97.0, Node 22.24.0. Product `0c3769060f444938eb1e9a7a3e7d8a85b444665f`, read only. No GPU, no network, no model.

```bash
cd native && cargo fmt --check && cargo clippy --locked --workspace --all-targets -- -D warnings
```

```bash
cd native && cargo test --locked --workspace && cargo test --release --locked --workspace
```

```bash
python3 scripts/native-mutants.py
```

| Run | Result |
|---|---|
| Rust tests, debug | 124 passed, 0 failed |
| Rust tests, release | 124 passed, 0 failed |
| `fmt`, `clippy` with warnings as errors | clean |
| Whole TypeScript suite, 273 files | no test failed. Three parts ran at once and 16 files ran out of their 60 seconds; run again alone, all 16 passed |
| With the shared protocol of [297](https://github.com/Scenographist/model/pull/297) and [301](https://github.com/Scenographist/model/pull/301), in a tree that was thrown away | 161 Rust tests and 103 native TypeScript tests passed. Needs three small changes, below |

CI had not run at these heads when this was written: the jobs were waiting for a machine.

**Changes that the shared protocol needs:** in `scripts/native_planner.py` keep the import line of 297. `tests/native/corpus.test.ts` has to ask with `callNative`. `scripts/native-stages.ts` and the example `stages.rs` use the old frames, and have to be written again or removed.

## Native issues

### #217 Workspace and buffers

| Criterion | State |
|---|---|
| Locked tests and `clippy` pass on the CPU | met |
| Fixtures go there and back with their types | met: `tests/native/interface.test.ts`, `sceno-types` |
| No panic on damaged data or huge counts | met for 80,000 random cases from fixed seeds. No fuzzing guided by coverage |
| Documents of the interface, owners and roll back | met: [README.md](README.md), [interface.md](interface.md), [workspace.md](workspace.md) |
| Every crate has a reason and a licence | met: `native/DEPENDENCIES.md`, checked by a test. This check was failing until `d74710ca`: the shared manifest named crates that the list did not |

Limits: x86-64 Linux only. The GPU crates keep their own lock.

### #221 Exact mesh geometry

| Criterion | State |
|---|---|
| Normal, boundary and counterexamples and 30 cases by hand agree | met: 30 topology cases, 312 more meshes with answers on paper, each in six ways of writing its faces |
| Invalid solids abstain, box, prism and torus pass | met |
| Time and memory at 10,000, 100,000 and 1,000,000 faces | met: `evidence/geometry-speed-2026-12-27.json`, `evidence/geometry-stages-2026-12-27.json` |
| Not adopted if slower | respected: TypeScript stays the default. Over the channel, Rust takes 2.9 ms against 1.8 ms at 10,000 faces, and is faster from 100,000 on |
| The pin is not changed here | respected |

Limits: "watertight" says nothing about crossings, which is a separate question. No threads, no SIMD.

### #223 Index and clearance

| Criterion | State |
|---|---|
| No missed candidate against trying everything | met: `sceno-spatial` tests, and `tests/native/boxes.test.ts` against the exact reference |
| Degenerate cases and ties as in the reference | met |
| No stale or foreign index | met: an index is kept by project, revision, digest and view of the reader, and is refused as `STALE` when the rights change |
| Build, refit, question and memory against TypeScript | met: [spatial.md](spatial.md) |

Limits: a hit in the index is a candidate and says so. It is no proof of a collision. At 500 objects a plain loop is fast enough.

### #224 Scene graph

| Criterion | State |
|---|---|
| Facts of the golden scenes as in the product and the reference | met: `tests/native/scene.test.ts` |
| Stale revisions and hidden objects abstain, nothing leaks | met: an object that may not be seen gives the same answer as one that is not there |
| Units and axes, order of results | met |
| Time and bytes against TypeScript | met: [scene.md](scene.md) |

The answers become claims with value, unit, frame and evidence in `src/scene/context/native.ts` of [283](https://github.com/Scenographist/model/pull/283), by Session 05. Two questions are not in it yet: what is on a line, and what a camera frames.

### #230 Layout solver

| Criterion | State |
|---|---|
| No accepted layout breaks a hard rule | met: every layout is checked by the exact reference |
| Impossible questions abstain, no invented rule | met. `infeasible` needs a proof. `unknown` has a field `open`: `unmeasured`, `grid-tried` or `budget` |
| The same alternatives each time | met, also when objects and rules are given in another order |
| Speed, quality and time limits | met: [constraints.md](constraints.md) |
| Python can use it | met: `scripts/native_planner.py`, with its own count of the permitted places |
| An id from another question | met: `STALE`, and `NOT_FOUND` with a digest that was put right by hand. The text names each broken rule |

For #290 and the learned ranking of Session 01: they get `candidates` with an `id` and measured values. They give back ids in a new order. They cannot add one, and `layout.confirm` decides again before anything is shown.

Limits: objects slide and do not turn. No mesh against mesh, no stability. In the tests of [300](https://github.com/Scenographist/model/pull/300) Session 01 reports 32 of 110 tasks that have an answer and end without one, mostly because the solver has no such rule or wish: zones, time between cues, and wished heights or distances. I did not check that number.

### #231 Files

| Criterion | State |
|---|---|
| Good files and files with a loss, for the pilot GLB | met: `sceno-interop` tests, `tests/native/glb.test.ts` |
| Against the reference with a declared tolerance | met: [interop.md](interop.md) |
| Damaged input is refused before memory is asked for | met |
| Version of the receiver, unknown profiles stay blocked | met by #29: `produced`, `parsed`, `imported`, `semantics`, `roundTrip` and `accepted` are separate |
| No copy of product source | met |

Open, and for the owner to decide: may LGPL libraries (Open CASCADE, IfcOpenShell) be shipped, and which real files are the test. Until then STEP and IFC are not native. A file that can be read is no proof that a CAD program accepts it.

## Older issues

Each was run by itself with the product at the pin, at `43c763c8`. The same files at `main` `42bf2e53` also had no failure.

| Issue | Command: `node bin/run-tests.mjs` … | Tests | Passed | Skipped |
|---|---|---|---|---|
| #20 | `tests/scene/graph/graph.test.ts` | 13 | 13 | 0 |
| #21 | `tests/scene/fixtures/*.test.ts tests/scene/golden.test.ts` | 38 | 37 | 1: the product copy has no installed packages |
| #23 | `tests/spatial/geometry/*.test.ts` | 101 | 98 | 3: the product cannot do these operations |
| #24 | `tests/spatial/routes/*.test.ts` | 36 | 36 | 0 |
| #28 | `tests/production/cad/*.test.ts` | 14 | 14 | 0 |
| #29 | `tests/production/receivers/*.test.ts` | 64 | 63 | 1: the real applications are not here |
| #35 | `tests/spatial/alternatives/*.test.ts` | 15 | 15 | 0 |
| #61 | `tests/spatial/geometry/topology.test.ts tests/spatial/geometry/reference.test.ts` | 34 | 34 | 0 |

- **#20 Scene graph.** Criteria met. The Rust graph gives the same facts for the same scenes, written separately. Ready for a review.
- **#21 Frozen scenes.** Criteria met. Three answers were disputed (`docs/golden-scenes.md`) and stay so until a person looks at them. The skipped test compares plans with the product and needs its packages.
- **#23 Geometry checks.** Criteria met. All 20 operations have a normal, a boundary and a counterexample. Three have no product answer, and say so. Ready for a review.
- **#24 Clearance and sight.** The packet at `main` says "Unknown scale or height abstains: in part". That is out of date: the criterion is met. For each unknown there is a case with its answer on paper, in the table of [constraints.md](constraints.md). TypeScript and Rust: 0 wrong yes, 0 wrong no, 0 missed. Ready for a review.
- **#28 CAD and BIM.** Criteria met. The two libraries tried for #231 change nothing here. Ready for a review.
- **#29 Receivers.** Criteria met. No real application was started here, so nobody is qualified. Ready for a review.
- **#35 Alternatives.** Criteria met. The Rust solver finds the same layouts, ids and proofs for 50 random questions. Ready for a review.
- **#61 Doubled triangles.** **Still blocked by the pin.** The reference, Rust and the product at `fe546ba4` are right. The pin is wrong on five of the seven cases below.

### #61, case by case

Repeated faces / watertight / genus. The verdict was the same for all three corners that can come first, and for the mesh turned over.

| Mesh | On paper | Pin `0c376906` | Product `fe546ba4` | Rust |
|---|---|---|---|---|
| Cube | 0 / yes / 0 | – / yes / 0 | 0 / yes / 0 | 0 / yes / 0 |
| Torus | 0 / yes / 1 | – / yes / 1 | 0 / yes / 1 | 0 / yes / 1 |
| A triangle and its reverse | 1 / no / none | – / **yes** / **0** | 1 / no / none | 1 / no / none |
| A cube beside that | 1 / no / none | – / **yes** / **0** | 1 / no / none | 1 / no / none |
| A face with one index twice | 0 / no / none | – / no / **0** | 0 / no / none | 0 / no / none |
| A face with one index three times | 0 / no / none | – / no / **0** | 0 / no / none | 0 / no / none |
| A closed tetrahedron with a flat side | 0 / no / none | – / no / **0** | 0 / no / none | 0 / no / none |

"–": the pin does not count repeated faces. That makes seven wrong verdicts in five meshes: two about watertight and five about genus. Our adapter refuses volume and genus for all five, at both commits, so no caller gets the wrong number.

The wrong verdicts of the pin stay as expected failures in `tests/spatial/geometry/topology.test.ts`. The product was repaired in [Scenographist/scenographist#1053](https://github.com/Scenographist/scenographist/pull/1053). What is left is #214: move the pin to `fe546ba4` or later, and then review.

## What a reviewer should do

1. Take an issue and its pull requests above.
2. Run its command, and compare the numbers.
3. Work out at least three of the paper answers without looking: `contracts/native-compute/fixtures/layout-corpus.v1.json` for #24 and #230, the table above for #61.
4. Write name, commit, result and limits in the issue.

The code, the tests, the paper answers and this page were written in the same session. Two implementations that agree are no review.

## Roll back

Close or revert the pull requests from the bottom of the list to the top. No default was switched. They also repair small faults outside the native folders, in `src/runtime/gateway.ts`, `src/spatial/geometry/mesh.ts`, `src/spatial/routes/` and `src/spatial/alternatives/`; a revert takes these repairs back too.
