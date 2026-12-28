# Nearest box per ray, on a device (#237)

For each ray: which box does it meet first, and at which `t`? `rays.rs` answers this on the CPU in f64 and, with `shaders/ray_boxes.wgsl`, on a device in f32. **Both give the same answer, bit for bit.** No GPU has been used, and the device version is slower than the CPU version here, so the CPU stays the choice.

## Why this one

Measured on 26 December 2026 on synthetic rooms, one thread, existing TypeScript:

A single measurement whose script was not kept. It chose the work and proves nothing else.

| Work | Time per item |
| --- | ---: |
| exact line of sight against one solid (`segmentThroughPrism`) | 75,000 ns |
| overlap of two boxes (`aabbOverlap`) | 2,100 ns |
| shadow ray against one triangle (product `light.direct`) | 110 ns |
| growing a box by one point (`aabbOf`) | 160 ns |

The first and third test every ray against everything. A ray-and-box pass in front of them removes most of that work, and it is the same loop for every pair.

## How f32 gives an f64 answer

- The shader keeps each crossing as an interval that holds the f64 value. The interval is 8 units in the last place of the largest number in it wide on each side, where about 3 are needed.
- If the answer is the same everywhere in the intervals, the ray is decided. If not, it is marked.
- The host works out marked rays in f64, and works out `t` in f64 for all the others. If a decided hit does not hold in f64, the whole run is refused.

The rules are those of `sceno-types` (#217): closed boxes, `t` in units of the direction, the smallest `t` from 0 to `t_max`, and the lowest index among equals.

## Evidence

```bash
cd native/crates/sceno-gpu && cargo test --locked --release --features device-tests
```

| Test | Result on llvmpipe and SwiftShader |
| --- | --- |
| Five rooms of 501 boxes, 4,099 rays each, from millimetres to 10⁹ m, some with flat boxes and axis-parallel rays | all 20,495 equal to the f64 rule |
| 6,000 rays and 200 boxes on whole numbers, against exact fractions that share no code | all equal, among them edges, corners and equal distances |
| Rays that end on their hit, and one step before and after it | equal |
| A hit and a miss 10⁻¹² m apart | both right, both marked |
| Sizes 1 to 129, no rays, no boxes, directions of 10⁻³⁰⁰, `t_max` 0 | equal |
| NaN, infinity, inverted box, zero direction, too many rays | refused before the device |
| 3,000 rays in the plane of a face or one step of f64 beside it, with every second box a copy moved by less than 10⁻¹⁰ m | equal |
| A wall before a lamp: hidden, seen over the top, ending before the wall, and starting inside and behind it, worked out by hand | right |
| The largest call, 4,194,304 rays, which needs two submissions because of the limit on workgroups, and 80 million pairs, which need two because of their number | equal |
| Cancelled or device lost in the middle of a run | refused, no answers. After a cancelled run the device still gives right ones |
| Cancelled, lost device, deadline passed on the device or during the host's work before and after it | refused, no answers |

Rays left to f64: none in 4,099 in a normal room, and 1,642 when the room lies 100 km from the origin. Move a scene to its own origin first. The deadline covers all of it, from call to result.

Five faults were put into the shader, one at a time: no interval, each of the three marks removed, and flat boxes taken as certain. The tests failed each time. A review found a sixth that they missed, a hit taken as certain when it lies at `t_max`. A test finds it now. On 28 December 2026 a seventh, a second submission that starts at the first ray again, was found by the tests added that day and by none before.

## Time from call to result

[The record](evidence/ray-boxes-software.json): 27 December 2026, median of 7 on 4 threads of an Intel Xeon at 2.10 GHz, from call to result. "Every pair" tests every box with vectors of the processor. The index is the one described below, with building it counted, on one thread.

| Rays × boxes | Every pair, 1 thread | Every pair, 4 threads | Index, 1 thread | Software device | Device against best CPU |
| --- | ---: | ---: | ---: | ---: | ---: |
| 100 × 200 | 0.16 ms | 0.18 ms | 0.07 ms | 0.40 ms | 0.17 |
| 1,000 × 200 | 1.09 ms | 0.53 ms | 0.52 ms | 0.85 ms | 0.61 |
| 10,000 × 200 | 8.33 ms | 2.45 ms | 4.97 ms | 4.34 ms | 0.56 |
| 1,000 × 2,000 | 7.82 ms | 2.18 ms | 1.51 ms | 3.96 ms | 0.38 |
| 10,000 × 2,000 | 77 ms | 20 ms | 11 ms | 31 ms | 0.35 |
| 100,000 × 2,000 | 755 ms | 195 ms | 103 ms | 309 ms | 0.33 |
| 10,000 × 20,000 | 769 ms | 197 ms | 24 ms | 306 ms | 0.08 |

A second run gave 0.08 to 0.59 in the last column, below 1 for every size.

Where the device's time goes, in milliseconds:

| Rays × boxes | Check | Pack | Compile | Upload | Hand over | Compute | Read back | Validate | Correct in f64 |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| 100 × 200 | 0.00 | 0.00 | 0.01 | 0.06 | 0.03 | 0.21 | 0.06 | 0.00 | 0.00 |
| 10,000 × 2,000 | 0.05 | 0.14 | 0.06 | 0.30 | 0.10 | 30.35 | 0.17 | 0.18 | 0.04 |
| 100,000 × 2,000 | 0.82 | 1.61 | 0.06 | 1.44 | 0.43 | 301.44 | 0.50 | 2.43 | 0.16 |
| 10,000 × 20,000 | 0.18 | 0.41 | 0.06 | 0.57 | 0.61 | 302.75 | 0.19 | 0.49 | 0.51 |

The shader is compiled once per engine, before these runs. "Compute" is what the host waits for, not a device clock.

**What a GPU would have to do.** For 10,000 × 20,000 the best CPU version needs 24 ms, so a device has to finish in 16 ms. About 3 ms of that go to everything but computing here, which leaves some 13 ms for what takes this software device 303 ms.

The device here is a program on the same CPU, so this says nothing about a GPU. `select.rs` keeps the work on the CPU: the device is software. To measure a GPU, give the times of the index too. Without them no device is chosen:

```bash
cd native/crates/sceno-gpu && RUSTFLAGS="-C target-cpu=native" cargo run --locked --release --example bench_rays -- hardware index.json
```

`nvidia` and `apple` ask for that maker. Without such a GPU the command is refused.

## Against the independent CPU index

Another session wrote a box index in Rust for [#223](https://github.com/Scenographist/model/issues/223), with its own geometry in f64. Both were run in one program on 27 December 2026, the index at `57b89ad4` ([program](../../native/crates/sceno-gpu/evidence/compare_index.rs)).

**The answers are the same.** 30,000 rays on whole numbers, with edges, corners, equal distances and flat boxes, and 132,100 rays in rooms: the same box each time and the same `t`, bit for bit.

**The index is the better method with 2,000 boxes or more**, on one thread and with building it counted: the table above. With 200 boxes and 10,000 rays, testing every pair on four threads is faster. This kernel is worth keeping only if a real GPU beats the better of the two, and that has to be measured.

The program writes the times of the index to the file that `bench_rays` reads.

**Building and asking apart.** Five kinds of rays, 10,000 rays against 2,000 boxes each, median of 7 in milliseconds, the index at `911392c3` ([program](../../native/crates/sceno-gpu/evidence/index_by_case.rs), [record](evidence/ray-boxes-by-case.json)). All methods gave the same box and the same `t`, bit for bit.

| Rays | Build the index, once | Ask it, 1 thread | Every pair, 4 threads | Software device, all | Corrected in f64 |
| --- | ---: | ---: | ---: | ---: | ---: |
| coherent | 0.4 | 5.8 | 20 | 35 | 0.1% |
| random | 0.4 | 9.1 | 22 | 34 | 0.0% |
| grazing | 0.3 | 6.8 | 11 | 42 | 35.3% |
| nearly coincident | 0.4 | 9.1 | 21 | 55 | 26.7% |
| 9 km from the origin | 0.4 | 9.1 | 20 | 42 | 10.4% |

- **Coherent** rays come from one camera. **Grazing** ones run in the plane of a face or one step of f64 beside it. For **nearly coincident** boxes, every second one is a copy moved by less than a nanometre.
- Building takes about a twentieth of the time of the questions, so asking a scene again gains little and building it costs little.
- Hard cases cost the device most: up to 35% of the rays go back to f64, and the index does not slow down.
- **One difference:** a ray with a direction of zero is refused by this kernel. The index takes it as a point that stands still and says which box it is in. Send such rays to neither.

## Limits

- At most 4,194,304 rays and boxes, coordinates up to 2⁴⁰. One submission covers about 67 million pairs, or 64 rays if there are more boxes than that allows. Cancelling takes effect between submissions.
- Nobody else has checked the error analysis. The tests support it on two software drivers.
- No CUDA or Metal kernel was written. Nothing measured asks for one.

To take this back, delete `src/rays.rs`, `shaders/ray_boxes.wgsl`, `tests/rays.rs` and `examples/bench_rays.rs`, and their lines in `lib.rs` and `Cargo.toml`.
