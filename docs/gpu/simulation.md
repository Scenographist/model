# Light, sound and motion: references and native code (#238)

Two implementations of the same formulas. The Python one is the reference and is written to be read. The Rust one is for work that is large enough to need it.

**These are planning estimates. They certify nothing about light levels, sound levels, structures, electricity or safety.** The Python functions that return an `Estimate` carry that sentence and their assumptions. The others return plain numbers, and the table gives what they assume.

| Question | Python | Rust | Assumes |
| --- | --- | --- | --- |
| Lux from point lights, with shadows | `light.illuminance` | `light::illuminance` | even intensity in all directions, no reflected light, no beam shape, sharp edges |
| Lux on the axis of a bright disc | `light.disc_illuminance` | | evenly bright, facing the disc |
| What air takes from a tone | `sound.air_absorption` | `sound::air_absorption` | still air; −20 to 50 °C, 50 Hz to 10 kHz |
| Level over distance, levels added | `sound.level`, `sum_levels` | | no walls, floor, people or wind; sources do not interfere |
| Which sample a sound arrives on | `sound.arrival` | | as above; exact fractions after the two inputs |
| Where a moving piece is | `motion.position` | `motion::position` | rest to rest, no jerk limit |
| A swinging load | `motion.swing` | `motion::swing` | point load, stiff bar, one plane, fixed support |
| When two moving pieces first touch | `boxes_touch`, `spheres_touch` | `motion::boxes_touch` | straight lines at constant speed |

All numbers are f64, in metres, seconds, candela, lux and decibels. Earlier closed forms and convergence checks in TypeScript are described in [simulation-evidence.md](../simulation-evidence.md).

## How it is checked

```bash
cd ml && pytest tests/scientific
cd native/crates/sceno-simulation && cargo test --release
```

| Check | Expected value comes from | Result |
| --- | --- | --- |
| Inverse square, angle, edge of a shadow | arithmetic by hand | equal to 10⁻¹² |
| Bright disc | closed form and SciPy's double integral | equal to 10⁻¹⁰; error of a sum over rings falls at order 2.00 ± 0.02 |
| Period of a large swing | complete elliptic integral | equal to 10⁻¹⁰ |
| Fourth-order method in Rust | SciPy's eighth-order method | equal to 10⁻⁹, order 4.0 ± 0.2 in four cases |
| First touch of 1,000 pairs of spheres | a root search | equal to 10⁻⁹ |
| 1,000 light rays, 115 in shadow | the product's own shadow test at `fc301ba1` | same rays in shadow, lux equal to 2 × 10⁻¹⁴ |
| 39,800 rays aimed at the line where two triangles of a wall meet | the wall is solid | none passes |
| Rust against Python | the file `tests/reference.json`, seed 238 | light, air and position equal to 10⁻¹² |

A swing whose step cannot be made small enough gives `NotConverged` and no number. Values that are not finite, a light on a surface, a direction of length 0 and a distance of 0 are refused too. Seven faults were put into the Rust code one at a time. The tests found six at once. The seventh, a shadow from something behind the lamp, was missed, and now has a test that finds it.

A review found two faults that all of these had missed, because both languages shared them or no case came near:

- Light passed through a wall along the line where two triangles meet. The shadow test is now the one of Woop, Benthin and Wald (2013), which gives both triangles the same line. **The product's own test, `native/compute/light.ts` at `fc301ba1`, still has this fault**: it let 2,125 of 39,800 such rays through.
- A long swing with few steps died away, and two such answers agreed on zero. The first step is now short beside the swing.

Cancelling is noticed within 65,536 triangles, and at most 256 threads are started.

**To be checked by someone with the standards:** the formula of ISO 9613-1, and the 48 values of ISO 9613-2, table 2, that the test compares it with, were written from memory. No copy could be opened here. They agree with each other to half of the last printed digit, which makes a slip in either unlikely but does not replace the check.

## What the native code gains

Light on 1,000 points from 10 lights through 2,000 triangles, synthetic. [The record](evidence/simulation-light.json): 27 December 2026, on 4 threads of an Intel Xeon at 2.10 GHz, from call to result, all with the same answer. Three runs, NumPy one.

| Implementation | Time |
| --- | ---: |
| NumPy reference | 2,574 ms |
| Product's shadow test in TypeScript, one thread | 817 to 851 ms |
| Rust, one thread | 74 to 112 ms |
| Rust, four threads | 21 to 34 ms |
| Rust built for this processor, four threads | 12 to 23 ms |

The times do not include reading files. No GPU was used, and no kernel was written for one: the ray and box pass of #237 comes first, and it has not been faster on any device here.

```bash
cd ml && PYTHONPATH=src python -m tests.scientific.bench_light /tmp/scene.json
cd native/crates/sceno-simulation && cargo run --release --example bench_light /tmp/scene.json
node --import tsx gpu/simulation/product-light.mjs <product checkout> /tmp/scene.json
```

The last command runs from a folder that has `tsx`.

To take this back, delete `scientific/{checked,light,sound,motion}.py`, `ml/tests/scientific`, `native/crates/sceno-simulation` and `gpu/simulation`. Nothing else uses them.
