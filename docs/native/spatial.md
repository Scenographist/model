# The native spatial index (#223)

`sceno-spatial` finds what is near, in the way, or in the same place, without looking at everything.

| | Asks | Gets |
|---|---|---|
| `BoxIndex` | `Overlap`: which boxes have a point in common with this one | numbers, ascending |
| | `Nearest`: the k nearest to a box or point, within a distance | metres, nearest first |
| | `First`: the k that a moving box, a ray or a segment meets first | time of contact, earliest first |
| | `pairs`: all pairs with a point in common | sorted pairs |
| `SceneIndex` | the same for the objects of a scene (#224) | with a layer for shown, hidden and locked |
| `FaceIndex` | the first face of a mesh on a segment, or whether the way is free | face and time |

Questions come in batches. A filter has 32 layers and one box to leave out. `Question::clear_way` moves a box and keeps a clearance free around it.

## A sieve, and not a verdict

**A box that is not found is surely clear. A box that is found may still be clear**, because the thing in it is smaller or rounder. Nothing here certifies a collision, a passage or safety. `FaceIndex` and the gap between turned boxes (#224) look closer, and mesh against mesh is not offered.

## What is exact

- Whether a moving box meets a box, whether they only touch, and whether a segment meets a triangle: exact for the numbers as given. Where plain arithmetic is unsure, whole numbers of any length decide.
- The time of contact is an `f64` within three units in the last place; for triangles within 1e-13 in the tests.
- A thin wall between start and end is found, however fast the box is.
- Ties go to the lower number. Two faces hit within 1e-12 of the segment count as one place, and the lower number is given. So the answer does not depend on the shape of the tree.
- A question with more answers than allowed is refused. A list that was cut would hide something.

## Old indexes

An index carries its project, scene, revision, digest and the reader's view, and refuses a question about any other. `refit` takes the old index away and gives a new one, so nobody can ask one that is half moved. If the moved boxes no longer suit the tree, it is built again and says so. `IndexCache` finds an index only by the whole key.

## Evidence

- Contacts at the very end of 4,000 motions, and the k first of many equal boxes, against a loop.
- 720 moving boxes and 720 segments against Python's rational numbers (`scripts/native-exact-sweeps.py`): whole numbers, tenths, 10 km away, very small, flat boxes, corners missed by one step of an `f64`.
- 36,000 random questions against a loop over every box, before and after `refit`. 18,000 segments against a loop over every face.
- The exact TypeScript references `sweptAabb` and `aabbOverlap`, and the check of this repository for every accelerator, `verifyAccelerator`, through the real program.
- The comparison with TypeScript found a fault that only the optimised program had: a contact at time -0 was sorted before one at 0. In Rust the sign of `max(0, -0)` is open, and the compiler used that. Tests of these crates have to run with `cargo test` **and** `cargo test --release`.
- 27 damaged versions of this code, all noticed by the tests. The first run left 6 unnoticed: 2 were code that did nothing and are gone, and the tests were made stronger for the rest.

## Speed

Xeon 2.80 GHz, one thread, boxes of 1 m at random. `measure_spatial` and `scripts/native-boxes-benchmark.ts` use the same boxes and questions. "Loop" is a plain TypeScript loop over a `Float64Array`. "Exact" is the reference with fractions, which is made to be right and not fast.

| p50 / p95 | 10,000 boxes | 100,000 | 1,000,000 |
|---|---|---|---|
| Build, ms | 5.3 / 5.7 | 65.6 / 67.0 | 1,099 / 1,117 |
| Refit, ms | 3.0 / 3.1 | 32.9 / 33.8 | 344 / 346 |
| Overlap, µs | 0.8 / 1.3 | 1.5 / 2.6 | 2.5 / 4.4 |
| … loop, µs | 53.0 / 84.0 | 517 / 734 | 7,467 / 10,260 |
| … exact, µs | 50,771 / 63,968 | 477,608 / 484,808 | not run |
| Nearest, µs | 1.0 / 1.7 | 1.8 / 3.4 | 3.1 / 5.9 |
| … loop, µs | 238 / 296 | 2,336 / 2,905 | 24,781 / 30,334 |
| First on a segment, µs | 1.5 / 2.9 | 2.5 / 5.6 | 3.9 / 9.0 |
| … loop, µs | 370 / 445 | 3,800 / 4,472 | 38,330 / 45,617 |
| … exact, µs | 344,467 / 352,775 | 3,357,327 / 3,466,397 | not run |
| Peak memory, MB | 6 | 41 | 303 |

An index pays when it is asked often: the build costs as much as about 20 questions to the loop at 100,000 boxes. The product allows 500 objects in a scene. For their boxes alone a loop is fast enough; the index is for faces, for many small parts, and for the many questions of #230.

## Limits

Boxes along the axes only. One thread. The layers of a box stay as they were built. The free space of `clear_way` has square corners.
