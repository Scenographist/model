# Closure packets of the native geometry work

Seven native issues and eight older ones, on 27 December 2026. The Rust tests and the older issues were run at `94fb2099`, the top of the first stack. The whole TypeScript suite was run at `43c763c8`; after it only the native code, its adapters, their tests and pages changed, and the native tests were run again at each later head. The packets of all 68 issues at `main` are in [closure-packets.md](../closure-packets.md); this page is newer for the issues it names.

**No issue can close now.** None has an independent review by a person, and none of the native work is on `main`.

## The stack

Merge from the top of this list to the bottom. Each contains the one before.

| Pull request | Head | For |
|---|---|---|
| [254](https://github.com/Scenographist/model/pull/254) | `be25fd2f` | #217, workspace and channel |
| [255](https://github.com/Scenographist/model/pull/255) | `9e60c8b2` | #221, exact geometry |
| [263](https://github.com/Scenographist/model/pull/263) | `dd844f64` | #224, scene graph |
| [278](https://github.com/Scenographist/model/pull/278) | `911392c3` | #223, index and sweeps |
| [284](https://github.com/Scenographist/model/pull/284) | `08576758` | #230, layout solver |
| [286](https://github.com/Scenographist/model/pull/286) | `4f0b6b12` | #231, GLB |
| [298](https://github.com/Scenographist/model/pull/298) | `7346f4f3` | #221, #61: proofs by hand and speed |
| [299](https://github.com/Scenographist/model/pull/299) | `893d48c6` | #224, #223: sight, camera, frames |
| [302](https://github.com/Scenographist/model/pull/302) | `49832f27` | #230: four different endings |
| [304](https://github.com/Scenographist/model/pull/304) | `d062f791` | #231: STEP and IFC libraries tried |
| [309](https://github.com/Scenographist/model/pull/309) | `88962e6b` | #24, #230, #61, #221: one corpus |
| [310](https://github.com/Scenographist/model/pull/310) | `cb51e470` | this page |
| [316](https://github.com/Scenographist/model/pull/316) | `5e4bf29b` | #221, #223: turned, moved, scaled and mirrored meshes; index by shape of the scene |
| [317](https://github.com/Scenographist/model/pull/317) | `94fb2099` | #224: the rules an author wrote down |

These four stand on work of Session 06, so they come after it:

| Pull request | Head | Stands on | For |
|---|---|---|---|
| [312](https://github.com/Scenographist/model/pull/312) | `d23d63c2` | [301](https://github.com/Scenographist/model/pull/301) | #290: from the solver to the product and back |
| [321](https://github.com/Scenographist/model/pull/321) | `11f29c59` | [312](https://github.com/Scenographist/model/pull/312) | #230, #35: a longest move that is too short is proved |
| [320](https://github.com/Scenographist/model/pull/320) | `2f3bbc0b` | [308](https://github.com/Scenographist/model/pull/308) | #221, #227: faster topology over the channel |
| [322](https://github.com/Scenographist/model/pull/322) | `5f9e0b60` | `main` | #64: one replay of the Cloudflare inventories |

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
| Rust tests, debug | 133 passed, 0 failed |
| Rust tests, release | 133 passed, 0 failed |
| `fmt`, `clippy` with warnings as errors | clean |
| Two builds in different folders, one with an empty Cargo home: `python3 scripts/native-repeat-build.py` | the same bytes, SHA-256 `b6eb0205…ef98`. All 25 crates from outside have a checksum |
| At `11f29c59`, with the shared protocol, the service and the round trip | 176 Rust tests, debug and release, and 132 native TypeScript tests passed |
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
| The same source gives the same program | met on one machine, when the folder names are replaced. Without that the program holds the path of the Cargo home. No second machine was tried |
| Every crate has a reason and a licence | met: `native/DEPENDENCIES.md`, checked by a test. This check was failing until `d74710ca`: the shared manifest named crates that the list did not |

Limits: x86-64 Linux only. The GPU crates keep their own lock.

### #221 Exact mesh geometry

| Criterion | State |
|---|---|
| Normal, boundary and counterexamples and 30 cases by hand agree | met: 30 topology cases, 312 more meshes with answers on paper, each in six ways of writing its faces |
| Invalid solids abstain, box, prism and torus pass | met |
| Time and memory at 10,000, 100,000 and 1,000,000 faces | met: `evidence/geometry-speed-2026-12-27.json`, `evidence/geometry-stages-2026-12-27.json` |
| Not adopted if slower | respected: TypeScript stays the default. With the benchmark of [308](https://github.com/Scenographist/model/pull/308) and the work in [320](https://github.com/Scenographist/model/pull/320), topology over the channel is 0.85 times as fast at 10,416 faces and 1.99 times at 101,376. The limits are 1 and 3: **both not met** |
| The pin is not changed here | respected |

Limits: "watertight" says nothing about crossings, which is a separate question. No SIMD. A second thread is used from 20,000 faces on, in [320](https://github.com/Scenographist/model/pull/320) only.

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

The answers become claims with value, unit, frame and evidence in `src/scene/context/native.ts` of [283](https://github.com/Scenographist/model/pull/283), by Session 05. Not in it yet: what is on a line, what a camera frames, and the author's rules.

### #230 Layout solver

| Criterion | State |
|---|---|
| No accepted layout breaks a hard rule | met: every layout is checked by the exact reference |
| Impossible questions abstain, no invented rule | met. `infeasible` needs a proof. [321](https://github.com/Scenographist/model/pull/321) adds proofs for a longest move that is too short. `unknown` has a field `open`: `unmeasured`, `grid-tried` or `budget` |
| The same alternatives each time | met, also when objects and rules are given in another order |
| Speed, quality and time limits | met: [constraints.md](constraints.md) |
| Python can use it | met: `scripts/native_planner.py`, with its own count of the permitted places |
| An id from another question | met: `STALE`, and `NOT_FOUND` with a digest that was put right by hand. The text names each broken rule |

For #290 and the learned ranking of Session 01: they get `candidates` with an `id` and measured values. They give back ids in a new order. They cannot add one, and `layout.confirm` decides again before anything is shown.

Limits: objects slide and do not turn. Two objects whose zones are too small together, and bent objects that block a way, end as `grid-tried` and not as proved. No mesh against mesh, no stability. In the tests of [300](https://github.com/Scenographist/model/pull/300) Session 01 reports 32 of 110 tasks that have an answer and end without one, mostly because the solver has no such rule or wish: zones, time between cues, and wished heights or distances. I did not check that number.

### #290 From the solver to the product and back

In [312](https://github.com/Scenographist/model/pull/312). How to run it: `docs/native/roundtrip.md` there. All 12 tests passed at the pin `0c376906` and at the product's `main` `5fd3f6a5`.

| Criterion | State |
|---|---|
| Two layouts, one impossible, one of unknown height, a locked wall, a cue, turned and moved frames | met, with every place worked out on paper first |
| A move becomes the product's own operations, with stable ids | met: the product's `normalizeOps` and `candidateId` decide |
| Scene, revision, question, layout, operations, witnesses and target are bound | met: a change of any one is refused |
| The ranker only orders | met, also for one that means harm |
| Preview, cancel, apply and undo | met on copies in the product's code. No server and no browser took part |
| No preview for a stale revision, a changed move, an unknown scale, another project, a cue or a changed lock | met: 0 of them. 25 of 25 guards that were taken out were noticed |
| A small count of its own, and times for 1, 16 and 128 layouts | met, but the ranker takes 64 at most, so 128 end there with a refusal |

Limits: the product has no operation for the time of a cue, so a person does that. One made-up gallery.

### #231 Files

| Criterion | State |
|---|---|
| Good files and files with a loss, for the pilot GLB | met: `sceno-interop` tests, `tests/native/glb.test.ts` |
| Against the reference with a declared tolerance | met: [interop.md](interop.md) |
| Damaged input is refused before memory is asked for | met |
| Version of the receiver, unknown profiles stay blocked | met by #29: `produced`, `parsed`, `imported`, `semantics`, `roundTrip` and `accepted` are separate |
| No copy of product source | met |

By format. "Opened" means that the named program opened the small files of this repository, on 26 December 2026 ([receiver-qualification.md](../receiver-qualification.md)). No format is qualified, because no person has accepted one.

| Format | Receiver | Opened | Kept what its use needs | Native reader |
|---|---|---|---|---|
| GLB | Blender 4.0.2 and 5.3.1, Godot 4.7.2 | yes | yes, as an engine scene. Names can change | Rust |
| USD | Blender 5.3.1 | yes | **no**: it drops our ids | none |
| IFC | none is named | not run | not run | none. A parser is no receiver |
| STEP | FreeCAD 1.1.3 with OCCT 7.9.3 | yes | yes, as a build sheet. **No** as a named assembly: ids are lost | none |
| DXF | Blender 4.0.2 | yes | only in metres: it ignores the unit | none; the TypeScript reader is fast enough |
| MVR | BlenderDMX 2.3.2 | yes | a flat rig yes, a rig in groups **no** | none |
| GDTF | BlenderDMX 2.3.2 | yes | yes | none |

Open, and for the owner to decide: may LGPL libraries (Open CASCADE, IfcOpenShell) be shipped, and which real files are the test. Until then STEP and IFC are not native. A file that can be read is no proof that a CAD program accepts it.

## Older issues

Each was run by itself with the product at the pin, at `94fb2099`.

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
- **#61 Doubled triangles.** **Still blocked by the pin.** The reference, Rust and the product's `main` (`fe546ba4`, and again at `5fd3f6a5`) are right. The pin is wrong on five of the seven cases below.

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

The wrong verdicts of the pin stay as expected failures in `tests/spatial/geometry/topology.test.ts`. The product was repaired in [Scenographist/scenographist#1053](https://github.com/Scenographist/scenographist/pull/1053). On 28 December 2026 the product's `main` at `2637a292` gave no wrong verdict and no other difference in the 30 cases, and the pin still gave the same 7 wrong ones. What is left is #214: move the pin to `fe546ba4` or later, and then review.

### Cloudflare: #64, #85 to #88

The code is on `main`. All 198 inventory tests passed there, with 2 skipped, and [322](https://github.com/Scenographist/model/pull/322) adds the one replay that #64 asks for. Criteria met in simulation only; nothing was read from a real account. Ready for a review.

## What a reviewer should do

1. Take an issue and its pull requests above.
2. Run its command, and compare the numbers.
3. Work out at least three of the paper answers without looking: `contracts/native-compute/fixtures/layout-corpus.v1.json` for #24 and #230, the table above for #61.
4. Write name, commit, result and limits in the issue.

The code, the tests, the paper answers and this page were written in the same session. Two implementations that agree are no review.

## Roll back

Close or revert the pull requests from the bottom of the list to the top. No default was switched. They also repair small faults outside the native folders, in `src/runtime/gateway.ts`, `src/spatial/geometry/mesh.ts`, `src/spatial/routes/` and `src/spatial/alternatives/`; a revert takes these repairs back too.
