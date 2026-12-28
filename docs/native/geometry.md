# Geometry kernel `sceno-geometry` (#221)

Exact answers to yes-or-no questions about triangle meshes, and volumes with a bound for their error. The reference is `src/spatial/geometry` in TypeScript, and it stays the default.

## What it answers

| Question | Call | Kind of answer |
|---|---|---|
| on which side is a point? | `orient2d`, `orient3d` | exact for every finite `f64` |
| do a segment and a triangle meet? | `predicates::segment_meets_triangle` | exact, also in one plane |
| how do the faces hang together? | `topology` | exact counts, and the first example of each defect |
| do faces cross? | `solid::self_intersection` | exact; the first pair by number |
| does the mesh bound a solid? | `Solid::check` | a solid, or the first of nine reasons. Also finds surfaces that cross exactly along sides at equal positions |
| where is a point? | `Solid::locate` | inside, boundary or outside; exact |
| how large is it? | `Solid::volume` | `value ± error` in m³ |
| which boxes meet this one? | `Tree::meeting` | exact, ascending numbers |
| where does a placed object go? | `Affine`, `Placement` | rounded; `Affine::bounds` never leaves a corner out |

`signed_volume` is a diagnostic number for any triangles. It is a volume only if `Solid::check` accepted the mesh.

A triangle and its reverse are not a solid. Each of its edges has two faces in opposite directions, so only the count of repeated faces shows it (#61, product pull request 1053).

Vertices at the same position with different numbers are counted in `coincident_vertices` and do not change `watertight`: a surface with unwelded seams is open. Nothing here welds.

## How it stays exact

`f64` first, with Shewchuk's error bound (stage A, 1997). If that does not decide, or if a product could fall below the normal range, whole numbers without a limit decide. So there is no tolerance to choose. Volumes use pairs of `f64` with about 106 bits and add up a bound on the way.

The answers are exact for the coordinates as given. If a coordinate was rounded before, the answer is about the rounded mesh.

## Proof

No expected value comes from the Rust code.

| Source | What | Cases |
|---|---|---|
| counted by hand, `topology-cases.ts` | every count, `watertight`, genus | 30 |
| Python `fractions`, `scripts/native-exact.py` | signs in the plane and in space, each in 6 orders | 1,156 and 900; 362 are exactly zero |
| Python `fractions` | volumes, from 10⁻⁷ m tori at 5 km to cancelling 10⁴ m triangles | 25 |
| exact TypeScript reference | counts, verdict, first crossing pair of random meshes | 260 |
| exact TypeScript reference | place of a point, 194 of them on a boundary | 600 |
| formulas | boxes, tetrahedron, cavity, plates with 0 to 4 holes | in `tests/kernel.rs` |
| heights of cones over one triangle | which of 2 or 3 surfaces with equal sides are apart, nested or crossed, and the volume | 3,000 |
| Python: ranks of matrices, cuts in fractions, enclosure without rays, `scripts/mesh-oracle-exact.py` | counts, solid or why not, volume, places; in six frames and sizes | 312 |
| laws | new order of faces and vertices, all faces reversed, one face reversed or removed | 60 rounds |

Plain `f64` arithmetic gets more than 100 of the 900 signs in space wrong, so the cases do test the exact part. 30,000 random meshes with odd numbers give an answer or a refusal and never a stop.

`python3 scripts/native-mutants.py` damages the crates for #221 in 75 ways, one at a time. The tests notice all of them. Each change that went unnoticed at first led to a new test, with one exception: leaving out the check on opposite directions in the quick way for closed surfaces changes no answer in any test, because the walk around the vertices refuses the same meshes. That is seen and not proven, so the check stays.

The TypeScript reference and this kernel were written with the same definitions in mind. A wrong definition would show only in the hand counts, the formulas and `mesh-oracle-exact.py`, which uses other mathematics.

- **Faces nearly in one plane:** two blocks on top of each other, with a gap or an overlap of one part in a million, level or slanting, sheared and mirrored, at four sizes from 2^-60 to 2^7: 84 meshes. All corners are whole numbers, so a whole number says which ones cross.
- **Things that are taken away** (`sceno-spatial`, `sceno-scene`): 60 scenes lose their 40 boxes one by one. After each step the old index is `STALE`, and the new one answers like a loop over what is left. A scene that still names a parent, mount, light or camera that is gone is refused.

## Speed and memory

Measured on 27 December 2026, Intel Xeon 2.10 GHz, 4 cores, 16 GB, Node 22.24.0, Rust 1.97.0. One thread. A torus. Each number is the median of 3 reference runs (1 at a million faces) and 41 native runs (9 at a million), each kind in a process of its own; peaks are of the whole process, mesh included. The receipt is `docs/native/evidence/geometry-speed-2026-12-27.json`.

| Faces | Question | Reference | Native p50 | p95 | Faces a second | Reference peak | Native peak |
|---|---|---|---|---|---|---|---|
| 1,000 | topology | 13.6 ms | 0.04 ms | 0.04 ms | 27 M | 85 MB | 3 MB |
| 1,000 | volume | 5.8 ms | 0.08 ms | 0.10 ms | 12 M | 77 MB | 3 MB |
| 1,000 | solid | refuses | 4.6 ms | 4.9 ms | 0.2 M | – | 3 MB |
| 10,000 | topology | 99 ms | 0.33 ms | 0.55 ms | 31 M | 150 MB | 4 MB |
| 10,000 | volume | 49 ms | 0.82 ms | 0.85 ms | 12 M | 95 MB | 3 MB |
| 10,000 | solid | refuses | 31 ms | 33 ms | 0.3 M | – | 4 MB |
| 100,000 | topology | 1,085 ms | 6.1 ms | 6.8 ms | 16 M | 419 MB | 10 MB |
| 100,000 | volume | 406 ms | 7.7 ms | 7.9 ms | 13 M | 168 MB | 5 MB |
| 100,000 | solid | refuses | 212 ms | 232 ms | 0.5 M | – | 18 MB |
| 1,000,000 | topology | 13,266 ms | 122 ms | 136 ms | 8 M | 1,529 MB | 72 MB |
| 1,000,000 | volume | 4,029 ms | 86 ms | 87 ms | 12 M | 406 MB | 26 MB |
| 1,000,000 | solid | refuses | 1,743 ms | 1,828 ms | 0.6 M | – | 147 MB |

Through the program, with its start, the frame and the way back, the solid check takes 35, 220 and 1,706 ms. Making the frame in TypeScript takes 3, 17 and 213 ms more when the mesh comes as nested arrays.

**Read this with care.** The reference was written to be clearly right: it uses fractions of `BigInt` and maps with text keys. A large part of the gain is the better method and not the language. The next section has a fair rival.

### Topology against fast TypeScript

[Pull request 279](https://github.com/Scenographist/model/pull/279) has a TypeScript version with typed arrays and one table, and asks the native process over its channel. A flat frame, its own mesh. Milliseconds, p50 / p95. Measured with that code and this kernel in one tree that was then thrown away:

| Faces | Fast TypeScript | Native before, over the channel | Native now, over the channel | Kernel alone before | Now |
|---|---|---|---|---|---|
| 1,120 | 0.17 / 0.4 | 1.3 / 2.4 | 1.4 / 1.9 | 0.12 | 0.04 |
| 10,416 | 1.8 / 2.6 | 3.6 / 4.7 | 2.9 / 4.0 | 1.12 | 0.49 |
| 101,376 | 25.8 / 31.7 | 25.7 / 37.2 | 17.6 / 25.0 | 11.3 | 5.7 |
| 988,800 | 391 / 412 | 268 / 357 | 211 / 250 | 141 | 102 |

The TypeScript version answers less. It does not look for faces on a line, vertices in one place, or examples of a defect, and it takes meshes without repeated corners only. The kernel always answers everything.

- **The goal of that pull request is not met**, so TypeScript stays the default: over the channel the kernel is slower at 10,000 faces, where it should be as fast, and 1.5 times as fast at 100,000, where it should be 3 times.
- The rest is not the kernel. A question costs about 1.2 ms whatever its size. At 100,000 faces both sides together spend about 4 ms on SHA-256 and 1.5 ms on reading the buffers.
- What made the kernel faster: the profile showed a third of the time in filling 12-byte sides and a quarter in sorting them. A side is now one 64-bit number. For a closed surface, walking around each vertex once shows that it is whole. Positions go into buckets instead of a sort. A triangle that clearly has an area in one view is not looked at in the other two. The general way stays for every other mesh, and a test compares the two on 3,000 damaged tori and on all orientations of three small surfaces.
- Since then it is faster again: see [The rest of the way](#the-rest-of-the-way).
- Not done: SIMD, because walking through indices leaves little for it. Checking only what changed: no caller keeps a mesh between two questions yet.

```bash
cd native && cargo build --release --locked --all-targets
```

```bash
node bin/run.mjs scripts/native-benchmark.ts 1000000 receipt.json
```

### Stage by stage

One topology question about a torus, whose 12 counts are known on paper. 20 samples, Xeon 2.10 GHz, `node bin/run.mjs scripts/native-stages.ts 1000000 receipt.json`, receipt with the SHA-256 of each input in `evidence/geometry-stages-2026-12-27.json`:

| Milliseconds, p50 / p95 | 1,000 faces | 10,000 faces | 100,000 faces | 1,000,000 faces |
|---|---|---|---|---|
| Caller: list of lists to flat arrays | 0.15 / 0.97 | 1.07 / 2.60 | 15 / 16 | 189 / 322 |
| Caller: frame and SHA-256 | 0.04 / 0.11 | 0.29 / 0.34 | 2.91 / 5.34 | 35 / 178 |
| Native: read and check SHA-256 | 0.02 / 0.03 | 0.19 / 0.25 | 2.64 / 2.75 | 24 / 27 |
| Native: bytes to numbers, each checked | 0.02 / 0.02 | 0.18 / 0.23 | 2.41 / 2.62 | 28 / 41 |
| Native: validate the mesh | 0.00 / 0.00 | 0.02 / 0.03 | 0.29 / 0.34 | 5.80 / 8.29 |
| **Native: topology** | 0.04 / 0.05 | 0.41 / 0.63 | 7.43 / 9.93 | 145 / 184 |
| Native: write the answer | 0.00 / 0.00 | 0.00 / 0.00 | 0.00 / 0.00 | 0.00 / 0.01 |
| All with the start of a new process | 3.78 / 4.23 | 5.27 / 6.72 | 24 / 30 | 237 / 295 |
| Exact TypeScript reference, topology | 11 / 29 | 109 / 164 | 1218 / 1482 | not run |
| Not asked here: volume and search for crossings | 4.73 / 4.92 | 32 / 43 | 216 / 247 | 1705 / 2371 |
| Peak memory, native / reference | 3 / 117 MB | 5 / 193 MB | 22 / 649 MB | 193 / – MB |
| Wrong counts of 12, native / reference | 0 / 0 | 0 / 0 | 0 / 0 | 0 / – |

- At 100,000 faces the kernel is about 60% of the native time. Two times SHA-256 and the checked copy cost about as much together as the kernel.
- The largest single cost is on the TypeScript side: a mesh as a list of lists has to become flat. A caller that keeps typed arrays does not pay it.
- The search for crossings is another question, about 30 times as dear as the topology. It must not be in a comparison of topology.
- The reference here is the exact one, which nobody asks for speed. The fair opponent is the fast TypeScript above.

### The rest of the way

The benchmark of [pull request 308](https://github.com/Scenographist/model/pull/308) measured 1.57 times the speed of fast TypeScript at 101,376 faces. The limit is 3. So each part of the way was timed on its mesh, and four things were changed. No answer changed.

| Change | Before | Now |
|---|---|---|
| Faces are joined to parts along their sides, in place of a walk over all neighbours. That walk had been 2 of the 5 ms | topology 4.5 ms | 3.0 ms |
| What only positions decide is looked at in a second thread, from 20,000 faces on | (in the line above) | |
| Plain little-endian buffers are read in one pass. If a number is wrong, the old loop says which one | copy 1.7 ms | 0.6 ms |
| The process keeps up to 64 MB between two questions, in place of asking the system for the same pages again | | 1 ms less for a question |

With the benchmark itself, 20 questions each, p50 / p95. The receipts are in `benchmarks/native/receipts`:

| Faces | Before | Now | Times as fast as TypeScript | Limit |
|---|---|---|---|---|
| 10,416 | 2.5 / 2.8 ms | 1.8 / 2.1 ms | 0.78, now 0.85 | 1 |
| 101,376 | 16.2 / 17.7 ms | 8.9 / 10.4 ms | 1.57, now **1.99** | 3 |

**Both limits are still not met, and TypeScript stays the default.** The two runs were at different times of day, so the machine is part of the difference. Old and new in turn, 40 questions each, three rounds: 1.6 times before, 2.1 to 2.3 now.

Why 3 is far away: at 101,376 faces it leaves about 6 ms. SHA-256 on both sides takes 3.3 of them, and about 2 go to the pipe and the checks of the message. The kernel would have to answer in less than 1 ms. At 10,416 faces a question costs 0.8 ms before the mesh is looked at, and TypeScript needs 1.3 for everything. The next step would be to check the digest of one buffer while the next one arrives, which saves about 0.9 ms. That is in the shared protocol.

The gain depends on the order of the mesh. The kernel alone, on a torus, p50:

| Faces | In order, before | Now | Mixed at random, before | Now |
|---|---|---|---|---|
| 10,000 | 0.37 ms | 0.39 ms | 0.55 ms | 0.65 ms |
| 100,000 | 8.5 ms | 3.7 ms | 8.8 ms | 7.9 ms |
| 1,000,000 | 149 ms | 50 ms | 205 ms | 162 ms |

So small meshes are a little slower than before. Mixed: `cargo run --release --locked --example measure -- 250 200 topology 60 mixed`.

## Changes that have a known effect

Eight shapes with an answer on paper (a box, plates with one and two holes, two parts, a hollow box, and one each that is nested, crossing and open) are changed in ways whose effect is also known on paper:

| Change | What has to happen, and does |
|---|---|
| all 24 turns and 24 mirrors that put axes on axes, at 2⁻¹², 1 and 2⁹ of the size, moved | the same counts and the same defect; the volume times the cube of the size, to the last digit; the same answer for points inside, on and outside |
| a mirror | needs its faces written the other way round to be a solid again |
| every face reversed | the volume with the other sign |
| 150 slanting turns, sizes and places | the same counts and the same defect; the volume within what rounding of the corners can change |
| six frames in a chain, 200 times | the same as one after the other, in whichever order they are put together; the way back ends at the start |

No case was added to make a test pass, and none was taken out. The kernel needed no change.

## Limits

- A cancel takes effect within about a second for 4 million faces, not at once.
- Triangles only. No repair, no welding, no Boolean operations.
- Many touching shells in one mesh are slower, because each looks for the others.
- Sine and cosine differ from Node's in the last digit for some angles: 83 of 3,600 entries of rotation matrices, by 2.2·10⁻¹⁶ at most. Quarter turns are exact in both.
- `solidDefect` and `selfIntersection` of the reference were compared up to 48 faces. Larger meshes have formulas as their proof.
- Nothing calls the kernel in place of the reference. That needs its own decision after independent review.

## Found in the reference

`selfIntersection` of `src/spatial/geometry/mesh.ts` ends with a `TypeError` for some meshes with a face whose corners are on one line. `solidDefect` looks for such faces first, so its own answers are not affected. Not changed here.

`solidDefect` accepted some meshes that overlap themselves, and so did this kernel until 27 December 2026. Two surfaces can pass through each other exactly along sides at equal positions. Then every pair of faces meets only where it may, and the overlap was counted twice in the volume. An automated review by another session found it. Comparing the two could not, because both had the same definition. Both are repaired: around each such side the faces of two surfaces must not take turns. The product's `meshTopology` says that it does not look for faces that cross, so it never claimed this.

## Roll back

Revert the commit. It adds `sceno-geometry`, two operations of `sceno-native`, fixtures and scripts.
