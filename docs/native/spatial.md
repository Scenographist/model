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
- The same question asked in another way (`tests/metamorphic.rs`): see below.
- The exact TypeScript references `sweptAabb` and `aabbOverlap`, and the check of this repository for every accelerator, `verifyAccelerator`, through the real program.
- The comparison with TypeScript found a fault that only the optimised program had: a contact at time -0 was sorted before one at 0. In Rust the sign of `max(0, -0)` is open, and the compiler used that. Tests of these crates have to run with `cargo test` **and** `cargo test --release`.
- 27 damaged versions of this code, all noticed by the tests. The first run left 6 unnoticed: 2 were code that did nothing and are gone, and the tests were made stronger for the rest.

### The same question in another way

The boxes, rays, triangles and meshes of `tests/metamorphic.rs` have whole eighths of a metre as coordinates. So they can be moved by up to 8 km, turned by quarters and mirrored without any rounding. The answers then have to be the same to the last bit. What they have to be comes from fractions of whole numbers in the test itself.

| Changed | Moving boxes | Segment and triangle | Box index | Mesh index | Turned boxes | Groups in groups |
|---|---|---|---|---|---|---|
| moved, turned by quarters, mirrored | yes | yes | yes | yes | yes | yes, turned by any angle |
| larger or stretched | by axis | by any whole matrix | – | – | twice | 0.25 and 3 times |
| the other way round | the other one moves; backwards | backwards; seen from behind | – | backwards; seen from behind | yes | – |
| numbered anew, something added or left out | – | from another corner | yes | – | other names for the sides | one more group |
| metres, centimetres, millimetres, inches, feet | yes, also Z up | – | overlap and distance | – | yes | – |

Turned boxes are turned by fractions, such as 3/5 and 4/5. Whether they are apart, touch or overlap is then known from whole numbers along the 15 directions.

This showed three things that a caller has to know:

- **A moving box that only just touches can be missed if the file was not in metres.** Every coordinate is rounded once on the way to metres, and a contact hangs on a sum of two. Of 2,254 to 2,338 such contacts for each unit, 1,102 to 1,260 were missed. In metres none was, and boxes that stand still keep their contact in every unit. A clearance of 1e-9 m finds all of them. All other answers were the same in every unit.
- **Exactly the required clearance counts as in the way.** The clearance is made larger by one step of an `f64`, so that nothing is missed. Such a contact can come back as `touching: false`.
- A plate or a rod inside a box is `touching` for `Overlap`, because they have no volume in common. For `First` it is not, because it goes through the inside.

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

### Scenes that suit a tree, and scenes that do not

The table above has boxes of one size, anywhere. That suits a tree. `measure_shapes` asks the same questions about six kinds of scenes and compares the first 100 answers of each with a plain loop in Rust, which knows nothing of the tree. All were the same. Xeon 2.10 GHz, one thread, 100,000 boxes, µs, index p50 / p95 and loop p50:

| Scene | Overlap | Loop | Nearest | Loop | First on a way | Loop |
|---|---|---|---|---|---|---|
| boxes of 1 m anywhere | 1.9 / 4.0 | 371 | 2.1 / 4.6 | 215 | 2.9 / 6.6 | 520 |
| 20 heaps | 0.1 / 0.9 | 162 | 2.3 / 9.5 | 221 | 0.8 / 2.8 | 520 |
| rails, half as long as the room | 54 / 128 | 460 | 106 / 236 | 225 | 182 / 391 | 534 |
| all on one floor | 1.3 / 2.9 | 329 | 1.8 / 3.6 | 219 | 1.8 / 3.8 | 512 |
| from 1 cm to an eighth of the room | 4.9 / 10.0 | 385 | 4.3 / 8.1 | 216 | 6.7 / 12.9 | 521 |
| all in one place | 0.1 / 0.3 | 173 | **1,386 / 1,442** | 231 | 0.1 / 0.6 | 514 |

- **Long rails** are the bad case that can really happen, in a truss or with pipes: the index is only 2 to 9 times as fast as the loop. At a million rails the slowest 5% of the ways take more than 9 ms, as long as the loop.
- The baseline visited every item when boxes tied at the same distance. The [tie-aware measurements](#tied-nearest-and-ray-queries) below cover the revised traversal.
- With **500 boxes**, the limit of the product, the loop takes 1 to 3 µs and the index 0.1 to 4.5 µs. That is no reason for an index.
- In the heaps most questions fall into empty space and find nothing, so those times are kind to the index.
- The build takes 36 ms at 100,000 boxes and 2.6 ms at 10,000, for every scene but the last much the same. It asks for memory 27 times, whatever the scene. A question asks for it fewer than 10 times.

These are times inside the process. What the way there and back adds is in [interface.md](interface.md) and in the measurements of #247. [All numbers](evidence/box-shapes-2026-12-27.json).

## Session 12 CPU replay

The release index and the TypeScript packed scan used the same seeded boxes and query points, with the same coordinate change before querying. Each size used 15 builds and refreshes and 5,000 queries per operation. The packed array has a linear refresh. These are in-process samples from one virtual CPU on an AMD EPYC 9V74 cloud host using Rust 1.97.0 and Node 22.18.0. Other jobs shared the host's CPU quota.

| Measurement, p50 / p95 | 500 boxes | 10,000 boxes | 100,000 boxes |
|---|---:|---:|---:|
| Rust index build (ms) | 0.10 / 24.66 | 6.27 / 10.82 | 130.21 / 207.04 |
| TS packed build (ms) | 0.01 / 1.72 | 0.22 / 0.29 | 12.74 / 102.11 |
| Rust refit (ms) | 0.03 / 0.04 | 0.59 / 25.08 | 24.25 / 43.37 |
| TS packed refresh (ms) | <0.01 / 6.98 | 0.07 / 0.20 | 3.04 / 42.74 |
| Rust overlap (µs) | 0.55 / 0.95 | 0.87 / 1.45 | 1.75 / 3.08 |
| TS overlap (µs) | 2.40 / 3.74 | 64.80 / 97.77 | 563.22 / 4,767.73 |
| Rust nearest (µs) | 0.78 / 1.29 | 1.28 / 2.42 | 1.95 / 4.15 |
| TS nearest (µs) | 12.06 / 13.97 | 196.83 / 334.91 | 2,151.57 / 21,154.66 |
| Rust first on segment (µs) | 1.36 / 2.47 | 2.28 / 4.93 | 3.44 / 8.39 |
| TS first on segment (µs) | 18.73 / 22.00 | 359.92 / 4,431.62 | 10,486.85 / 40,335.82 |
| Rust first for a moving box (µs) | 1.40 / 2.42 | 2.08 / 4.02 | 3.33 / 7.04 |
| TS first for a moving box (µs) | 17.64 / 20.92 | 360.99 / 4,424.72 | 11,625.44 / 42,178.36 |
| Process peak RSS, Rust / TS (KiB) | 1,684 / 103,748 | 5,384 / 118,600 | 40,968 / 198,596 |

RSS includes the whole process, including the Node runtime for TypeScript. The exact oracle is a separate correctness control. Its costs are excluded from the packed-scan measurements in this table. Index queries reduced latency for these seeded boxes. Index construction, refit, marshaling and scene lifetimes still matter for deciding when to use the index at the product's 500-object limit.

```sh
(cd native && cargo build --release --locked -p sceno-spatial --example measure_spatial)
for boxes in 500 10000 100000; do
  native/target/release/examples/measure_spatial "$boxes"
  node bin/run.mjs scripts/native-boxes-benchmark.ts "$boxes" --packed-only
done
```

The existing independent tests retain their exact arithmetic controls. `cargo test --locked -p sceno-geometry -p sceno-scene -p sceno-spatial` and its release equivalent covered eight metamorphic cases and the nearly flat, stale, and removed-object regressions. Revert the test and benchmark commits to roll back this review packet.

## Tied nearest and ray queries

Each BVH node records the lowest item ID beneath it. Once the result list is full, an equal lower bound can only
improve it if the node could contain a lower ID. The traversal still checks filters at each item. Numeric zero bounds
stay conservative when a negative-zero value could rank ahead of a positive-zero result. The ID table sits apart from
the travel bounds so ordinary traversal only reads it on ties. The cache's byte counter includes the table.

A regression fixture finds the nearest three and first three ray hits among 65,536 equal boxes in a shared 192-step
budget. The calculations use a 2 m separation and a ray that enters halfway along its length. Both queries pick IDs 2,
4 and 6 after applying the layer and exclusion filters. A refused refit rebuild also restores the original boxes and
bounds before returning its error.

Five alternating release runs per revision used 100,000 boxes and 300 queries of each kind per run. Each run checked
its first 100 queries of each kind against the flat Rust reference. The table shows medians of the per-run p50 and
p95 in microseconds on the shared CPU host.

| Shape and operation | Main p50 / p95 | Tie-aware p50 / p95 |
| --- | ---: | ---: |
| Coincident boxes, nearest | 1,355.620 / 1,909.760 | 0.611 / 1.533 |
| Even boxes, nearest | 3.846 / 7.381 | 3.846 / 7.972 |
| Rails, nearest | 153.490 / 346.669 | 132.589 / 398.196 |
| Rails, first on a segment | 291.437 / 695.822 | 284.095 / 750.153 |

The large gain applies to equal nonzero bounds. The rail-query tail and the evenly distributed nearest tail were slower in this
run. Peak RSS for the coincident-box process was 15,128 KiB on main and 15,516 KiB on the candidate. A measurement
here covers in-process traversal. The [held-buffer benchmarks](../native-migration/buffer-reuse.md) measure the
copy, serialization and dispatch costs separately.

```sh
(cd native && cargo build --release --locked -p sceno-spatial --example measure_shapes)
for shape in same even rails; do
  native/target/release/examples/measure_shapes 100000 "$shape" 300
done
```

[Raw timing receipt](evidence/bvh-ties-2027-01-02.json). The paired runs used Model main
`a45a6c4cb31b1f1bc0378f46db27598a70ca2650` and the tree diff identified in that receipt. The supported Product pin
is `0c3769060f444938eb1e9a7a3e7d8a85b444665f`. Revert the BVH commit to restore the prior traversal.

### Held-buffer transport probe

The existing #326 probe asked batches of 500 overlap queries across the worker channel. Each listed workload had
zero reference mismatches. A warm request sent 48,000 bytes of question tensors and zero bytes of geometry.
The 103,823-box workload loaded 5,398,796 bytes of geometry once and held 12,043,468 bytes in the worker.
In the separate cold-path stage samples, caller hashing took 3.19 ms p50 and the payload copy took 3.28 ms p50.

| Workload | Cold native p50 | Held native p50 | TypeScript scan p50 | Held TypeScript grid p50 |
| --- | ---: | ---: | ---: | ---: |
| 10,648 boxes | 6.26 ms | 2.92 ms | 12.18 ms | 1.93 ms |
| 103,823 boxes | 44.18 ms | 3.39 ms | 109 ms | 2.72 ms |

The held TypeScript grid still led these overlap batches. These two workloads provide targeted measurements. The complete
#326 qualification uses the full workload manifest. The worker digest and transport samples are in the same [raw timing
receipt](evidence/bvh-ties-2027-01-02.json). The host supplied CPU measurements. Physical GPU performance remains unmeasured.

```sh
node bin/run.mjs scripts/native-buffer-bench.ts /tmp/spatial-ipc.json boxes-10k boxes-100k
```
