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

`python3 scripts/native-mutants.py` damaged the crates in 36 ways for #221, one at a time. The tests notice all 36. In the first run 3 went unnoticed, and each of them led to a new test.

The TypeScript reference and this kernel were written with the same definitions in mind. A wrong definition would show only in the hand counts, the formulas and `mesh-oracle-exact.py`, which uses other mathematics.

## Speed and memory

Measured on 26 December 2026, Intel Xeon 2.80 GHz, 4 cores, 16 GB, Node 22.24.0, Rust 1.97.0. One thread. A torus. Each number is the median of 3 reference runs (1 at a million faces) and 7 native runs, each in a process of its own; peaks are of the whole process, mesh included.

| Faces | Question | Reference | Native | Faster by | Reference peak | Native peak |
|---|---|---|---|---|---|---|
| 10,000 | topology | 149 ms | 1.3 ms | 114× | 149 MB | 4 MB |
| 10,000 | volume | 81 ms | 1.3 ms | 62× | 95 MB | 3 MB |
| 10,000 | solid | refuses | 40 ms | – | – | 4 MB |
| 100,000 | topology | 1,348 ms | 15 ms | 92× | 444 MB | 10 MB |
| 100,000 | volume | 546 ms | 13 ms | 41× | 168 MB | 5 MB |
| 100,000 | solid | refuses | 266 ms | – | – | 17 MB |
| 1,000,000 | topology | 14,692 ms | 162 ms | 91× | 1,551 MB | 78 MB |
| 1,000,000 | volume | 5,686 ms | 131 ms | 43× | 402 MB | 26 MB |
| 1,000,000 | solid | refuses | 2,010 ms | – | – | 130 MB |

Through the program, with its start, the frame and the way back, the solid check takes 46, 286 and 2,196 ms.

**Read this with care.** The reference was written to be clearly right: it uses fractions of `BigInt` and maps with text keys. A large part of the gain is the better method and not the language. A TypeScript version with the same filters and sorted arrays was not written, so nobody knows how much of the gain it would reach. What only this kernel does today is the solid check above 632 faces, where the reference would have to compare every pair.

```bash
cd native && cargo build --release --locked --all-targets
```

```bash
node bin/run.mjs scripts/native-benchmark.ts 1000000
```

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
