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
| Cancelled, lost device, deadline passed on the device or during the host's work before and after it | refused, no answers |

Rays left to f64: none in 4,099 in a normal room, and 1,642 when the room lies 100 km from the origin. Move a scene to its own origin first. The deadline covers all of it, from call to result.

Five faults were put into the shader, one at a time: no interval, each of the three marks removed, and flat boxes taken as certain. The tests failed each time. A review found a sixth that they missed, a hit taken as certain when it lies at `t_max`. A test finds it now.

## Time from call to result

[The record](evidence/ray-boxes-software.json): median of 7 on 4 threads of an Intel Xeon at 2.10 GHz, with checking, packing, upload, compute, readback and the f64 work. The CPU version uses AVX-512.

| Rays × boxes | CPU, 1 thread | CPU, 4 threads | Software device | Device against best CPU |
| --- | ---: | ---: | ---: | ---: |
| 100 × 200 | 0.18 ms | 0.18 ms | 0.38 ms | 0.48 |
| 1,000 × 200 | 0.91 ms | 0.51 ms | 0.74 ms | 0.69 |
| 10,000 × 200 | 8.13 ms | 2.23 ms | 4.64 ms | 0.48 |
| 1,000 × 2,000 | 7.53 ms | 2.20 ms | 6.24 ms | 0.35 |
| 10,000 × 2,000 | 76.54 ms | 19.36 ms | 32.02 ms | 0.60 |
| 100,000 × 2,000 | 756.99 ms | 193.09 ms | 318.06 ms | 0.61 |
| 10,000 × 20,000 | 754.69 ms | 196.04 ms | 340.86 ms | 0.57 |

Two further runs on 27 December gave 0.34 to 0.97 in the last column, below 1 for every size.

The device here is a program on the same CPU, so this says nothing about a GPU. `select.rs` keeps the work on the CPU: the device is software. On a GPU it would also have to be 1.5 times faster than the best CPU version, and that is the index below. To measure one:

```bash
cd native/crates/sceno-gpu && RUSTFLAGS="-C target-cpu=native" cargo run --locked --release --example bench_rays -- hardware
```

Without a GPU that command is refused.

## Against the independent CPU index

Another session wrote a box index in Rust for [#223](https://github.com/Scenographist/model/issues/223), with its own geometry in f64. Both were run in one program on 27 December 2026, the index at `b17a6df6` ([program](../../native/crates/sceno-gpu/evidence/compare_index.rs)).

**The answers are the same.** 30,000 rays on whole numbers, with edges, corners, equal distances and flat boxes, and 121,000 rays in rooms: the same box each time and the same `t`, bit for bit.

**The index is faster than testing every pair, on one thread and with building it counted:**

| Rays × boxes | Index, 1 thread | Every pair, 4 threads | Every pair, software device |
| --- | ---: | ---: | ---: |
| 1,000 × 200 | 0.47 ms | 0.52 to 0.57 ms | 0.75 to 0.90 ms |
| 10,000 × 2,000 | 9.7 to 9.9 ms | 21 to 22 ms | 32 to 38 ms |
| 100,000 × 2,000 | 93 to 94 ms | 201 to 203 ms | 314 to 317 ms |
| 10,000 × 20,000 | 23 ms | 204 to 233 ms | 311 to 345 ms |

Median of 7, two runs, without AVX-512. **So use the index.** This kernel is worth keeping only if a real GPU beats the index, and that has to be measured.

## Limits

- At most 4,194,304 rays and boxes, coordinates up to 2⁴⁰. One submission covers about 67 million pairs, or 64 rays if there are more boxes than that allows. Cancelling takes effect between submissions.
- Nobody else has checked the error analysis. The tests support it on two software drivers.
- No CUDA or Metal kernel was written. Nothing measured asks for one.

To take this back, delete `src/rays.rs`, `shaders/ray_boxes.wgsl`, `tests/rays.rs` and `examples/bench_rays.rs`, and their lines in `lib.rs` and `Cargo.toml`.
