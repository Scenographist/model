# Geometry verification (#23)

`src/spatial/geometry` decides whether a geometry implementation gives the right
answer. It is a judge, not a kernel. The pinned product supplies candidate
values. Expected values come from hand derivations and from an exact reference
that shares no code with the product.

## How a check works

1. A **case** states the operation, the input, the expected value with its
   derivation, the unit and the tolerance. Tolerances are part of the case.
2. A **candidate** implements the operations it has. A missing or refused
   operation is `unsupported`, never a pass.
3. `judge` refuses to run when the reference and candidate are the same
   implementation. A wrong unit fails. NaN fails.

`error ≤ abs + rel · |expected|`. Lengths, areas and volumes use abs 10⁻⁹ and
rel 10⁻¹² in the unit of the quantity, and so does the fraction along a ray. Booleans, counts and classifications must be
equal. Meshes and boxes with coordinates beyond ±10,000 are refused. Plan polygons
are exact at any size.

## What the cases cover

`suite.ts` lists 20 operations. Each one has at least one normal case, one boundary
case, one counterexample (a plausible wrong method gives another value) and one
input without an answer. A test derives the table from the registry, so an
operation added without cases fails.

| Operation | Unit | Normal | Boundary | Counterexample | No answer |
|---|---|---|---|---|---|
| `polygon.area` | m² | 3 | 2 | 1 | 2 |
| `polygon.valid` | – | 1 | 1 | 4 | 1 |
| `polygon.contains` | – | 1 | 4 | 1 | 2 |
| `polygon.intersects` | – | 1 | 3 | 1 | 1 |
| `polygon.intersectionArea` | m² | 4 | 2 | 2 | 1 |
| `polygon.distance` | m | 2 | 1 | 2 | 1 |
| `segment.relation` | – | 1 | 3 | 1 | 1 |
| `path.clearance` | m | 2 | 1 | 2 | 2 |
| `rotation.apply` | m | 3 | 3 | 1 | 1 |
| `box.aabb` | m | 2 | 2 | 1 | 1 |
| `aabb.overlapVolume` | m³ | 1 | 1 | 1 | 1 |
| `segment.boxEntry` | fraction | 2 | 1 | 2 | 2 |
| `mesh.volume` | m³, mm³ | 3 | 1 | 1 | 8 |
| `mesh.watertight` | – | 1 | 2 | 3 | 1 |
| `mesh.genus` | count | 2 | 1 | 1 | 2 |
| `mesh.unionVolume` | m³ | 1 | 1 | 2 | 1 |
| `mesh.intersectionVolume` | m³ | 1 | 1 | 1 | 2 |
| `cylinder.volume` | m³ | 1 | 1 | 1 | 2 |
| `polygon.offsetArea` | m² | 1 | 1 | 1 | 2 |
| `frame.sceneToZUpMillimetres` | mm | 3 | 2 | 1 | 1 |

Three more checks need no worked example:

- **Wrong on purpose.** For every operation at least one wrong implementation is
  run, and the case meant for it must fail.
- **Relations.** Moving, turning, mirroring, scaling, swapping and relisting the
  input changes the answer by a known factor. This runs on the reference and on the product.
- **No answer.** The reference must refuse every such input.

## The exact reference

Every finite double is a rational number, so orientation, containment, contact,
area and volume are computed exactly in `BigInt` fractions. Square roots and
trigonometry are the only floats.

**Booleans without a kernel.** Fan a closed, outward mesh from one apex. Its
signed tetrahedra add up to 1 inside the solid and 0 outside, so

    vol(A ∩ B) = Σᵢ Σⱼ sᵢ tⱼ vol(Aᵢ ∩ Bⱼ)      vol(A ∪ B) = vol A + vol B − vol(A ∩ B)

Each term is two convex pieces clipped against each other. For unit cubes
0.5 m apart along x this gives exactly 1/2 and 3/2 m³. Plan areas use the same
identity with triangles.

**When a volume may be claimed.** Only for a mesh that is closed, manifold,
consistently oriented, outward, and free of self-intersection. Two overlapping
cubes in one mesh sum to 2 m³ by the divergence theorem, and the solid they
cover is 1.5 m³. `volumeQ` refuses that mesh. With several shells each one has to face the
right way for its place: outward outside the solid, inward for a cavity in it. A cube of
27 m³ with another outward cube inside sums to 28 m³, and is refused as well.

**Frames.** A frame change is a signed axis permutation and an exact unit ratio.
A negative determinant mirrors, and then winding must be reversed.

**Swept collision.** The moving box shrinks to a corner and the fixed one grows
by its size. That leaves a segment against a box, so a 1 mm wall between the
start and end positions is found.

**Bounding boxes** can rule a collision out. An overlap never proves one.

**Stale acceleration structures** are refused by mesh digest before any query is
compared. After that, pruning may return extra faces but must not miss one.

## Run it

```bash
npm test -- tests/spatial/geometry/*.test.ts
```

The candidate tests read the product as Git objects at `PRODUCT_SHA`, never its
working tree. The few third-party packages it imports come from a separate
install of the product's own lockfile, and one whose version or integrity
differs from the pinned lockfile is refused. Without both paths the tests are
skipped, with the reason.

Prepare the packages once. This is the only step that uses the network, and it
runs no install scripts:

```bash
mkdir -p .scratch/product-modules && for f in package.json package-lock.json; do git -C ../scenographist show "$(sed -n "s/.*PRODUCT_SHA = '\(.*\)'.*/\1/p" src/product/pin.ts):$f" > ".scratch/product-modules/$f"; done && npm ci --ignore-scripts --prefix .scratch/product-modules
```

```bash
SCENO_PRODUCT_PATH=../scenographist SCENO_PRODUCT_MODULES=.scratch/product-modules npm test -- tests/spatial/geometry/*.test.ts
```

```bash
SCENO_PRODUCT_PATH=../scenographist SCENO_PRODUCT_MODULES=.scratch/product-modules node bin/run.mjs src/spatial/geometry/evidence.ts > docs/spatial/evidence/geometry-product.json
```

The evidence command exits 2 when the product was not run.

## Observed at product `0c376906`

[`evidence/geometry-product.json`](evidence/geometry-product.json) has every row.

| Result | Cases | Detail |
|---|---|---|
| pass | 90 | plan polygons, segments, route clearance, rotation, boxes, mesh topology and volume, frames |
| fail | 0 | |
| unsupported | 10 | solid union and intersection, polygon offset: the product has none at the pin |

150 random concave polygon pairs and 300 random routes and rotated boxes also
agree with the exact reference. One difference is by design: the product treats
a point within 1 nm of an edge as on it.

### Input without an answer

Of 35 such inputs the product refuses 17 and answers 13. It has no operation for the other 5.
The plain functions check nothing: a bow-tie has area 0, a segment with NaN `touch`es, and a
ray from NaN gives NaN. Callers must check their input first. The evidence file lists every row.

A volume and a genus are different: the adapter returns them only when this repository's own
checks accept the mesh. Otherwise it refuses and names the raw sum as a diagnostic. This holds
at the current pin too, where the product calls a cube beside a doubled sheet watertight
and would give 1 m³.

## Mesh topology, counted by hand (#61)

`topology-cases.ts` has 30 meshes with every count derived by hand: closed, open,
duplicated, degenerate, non-manifold and wrongly oriented. Neither the exact
reference nor the product supplied an expected value.

A triangle and its reversed copy use each edge once each way. Closure,
manifoldness and orientation all pass, but nothing is enclosed. So `watertight`
and `genus` also need zero repeated and zero degenerate faces.

[`evidence/mesh-topology.json`](evidence/mesh-topology.json):

| Product commit | Oracle | Wrong verdicts |
|---|---|---|
| `0c376906`, the pin | 1.1.0 | 7, in 5 cases |
| `d6977f68`, [product change](https://github.com/Scenographist/scenographist/pull/1053), merged since | 2.0.0 | 0, and all counts agree |
| `fe546ba4`, product main earlier on 27 December 2026 | 2.0.0 | 0, and all counts agree |
| `5fd3f6a5`, product main later that day | 2.0.0 | 0, and all counts agree. Not in the file above; the command below gives it |

At the pin the test expects exactly those seven. It expects none once the oracle is
2.0.0. Moving the pin is a separate review, and the committed evidence has to be written again then, because
it names the pin.

```bash
SCENO_PRODUCT_PATH=../scenographist node bin/run.mjs src/spatial/geometry/topology-evidence.ts 0c3769060f444938eb1e9a7a3e7d8a85b444665f d6977f68e95876e2fe05a869aeb227af1ee2f12a fe546ba4c7b54997eaa2a36fd10c1221aa62cb59
```

**A second proof with other mathematics.** The product, the reference and the Rust kernel all count sides and use Euler's formula, so they could be wrong together. `scripts/mesh-oracle-exact.py` takes parts and holes from ranks of matrices over GF(2), cuts faces with each other in fractions, and counts enclosure without rays. It gives the 30 hand counts, and 312 more meshes: every order of corners of a repeated triangle, alone, beside a cube and on faces of a cube; T-junctions; tips that touch a face, a side or a corner; boxes that touch, overlap and nest; blocks of cubes; random tetrahedra and soups.

| Program | Of 312 |
|---|---|
| product at the pin, oracle 1.1.0 | `watertight` wrong for 6, genus wrong for 37; all with a repeated or flat face |
| product main `fe546ba4`, oracle 2.0.0 | all right |
| reference: counts, solid or why not, volume | all right |
| Rust kernel: the same, and 492 places inside, on or outside; also mirrored, turned, at 2⁻³⁰ and 2⁻³⁸⁰ of the size, and 4 km away | all right |

One rule is a choice and not mathematics: two solids that touch along a whole face are refused as `self-intersection`, although together they bound a solid. The oracle takes this rule from the kernels.

Limits:

- Faces are compared by index. Two faces in one place on separate indices are not
  repeated; `coincidentVertices` in the reference hints at them.
- Crossing faces do not affect these verdicts, and neither do faces that lie on each other without
  being the same. A square folded flat with two different diagonals is watertight with genus 0 and
  volume 0. `solidDefect` finds both, so no volume is given.
- The author of the cases also changed the oracle and wrote the second proof. Someone else should repeat the counts.

Two diagnostics of the reference were wrong and are fixed: a repeated index counted as an
edge, and the ends of an edge with three faces were not reported as non-manifold
vertices. No verdict depended on them.

## Candidate libraries

Registry and repository metadata read on 24 December 2026. **None of these was
installed or run.** Speed, memory and numerical loss are unmeasured. No kernel
is integrated until a separate compatibility and rights review.

| Package | Version | License | Form and platform | Releases, last 12 months | Would supply | Integration cost |
|---|---|---|---|---|---|---|
| `three` | product pins 0.187.0; latest 0.188.0 | MIT | JavaScript, ESM | 10 | nothing new: rendering, no solid Booleans | already a product dependency; keep out of the model |
| `three-mesh-bvh` | 0.10.1 | MIT | JavaScript, ESM; needs `three` ≥ 0.159 | 16 | face pruning, ray and shape casts | small: one `Accelerator` adapter that stores the mesh digest at build |
| Clipper2 | upstream 2.0.1 | BSL-1.0 | C++, C#, Delphi | see ports | plan Booleans and offsets | needs a port, below |
| `clipper2-ts` | 3.0.1 | BSL-1.0 | TypeScript port, Node ≥ 14 | 22 | same | small; a third-party port, so check it against upstream |
| `clipper2-wasm` | 0.4.0 | BSL-1.0 | WebAssembly binary | 2 | same | medium: async start, manual memory; binary needs review |
| `manifold-3d` | 4.0.0 | Apache-2.0 | WebAssembly binary, ESM | 8 | solid Booleans on meshes | medium: async start, manual memory; confirm vertex precision; new major version this month |
| `polygon-clipping` | product pins 0.15.7 | MIT | JavaScript | 0; last release December 2023 | plan Booleans, in the product today | none; agreed with the reference on every case here |

What the evidence supports now:

- **Plan Booleans.** Keep `polygon-clipping`. It has no observed error here. Its
  lack of releases is a maintenance risk, and `clipper2-ts` is the first
  replacement to test.
- **Offsets.** No candidate exists in the product. Try `clipper2-ts` first; check it
  with `offsetDeviation` and the Steiner area.
- **Solid Booleans.** Try `manifold-3d` first, after a binary review.
- **Pruning.** `three-mesh-bvh`, only once scenes are too large for brute force.

Each would be added as a `Candidate` and run through the same cases.

## Limits

- The exact reference is slow on purpose. It refuses more than 100,000
  tetrahedron pairs or 200,000 face pairs.
- Polygons with holes are not accepted as one ring.
- Round offsets have an area reference for convex polygons only.
- Oriented boxes closer than 10⁻¹² of the coordinates are `inconclusive`.
- Agreement here is about arithmetic on synthetic shapes. It does not establish
  venue safety, fabrication fitness or professional acceptance.

## Roll back

Revert the commit. Nothing outside `src/spatial/geometry`, its tests and this page changes.
