# Light, sound and motion: references and native code (#238)

Two implementations of the same formulas. The Python one is the reference and is written to be read. The Rust one is for work that is large enough to need it.

**These are planning estimates. They certify nothing about light levels, sound levels, structures, electricity or safety.** The Python functions that return an `Estimate` carry that sentence and their assumptions. The others return plain numbers, and the table gives what they assume.

| Question | Python | Rust | Assumes |
| --- | --- | --- | --- |
| Lux from point lights, with shadows | `light.illuminance` | `light::illuminance` | even intensity in all directions, no reflected light, no beam shape, sharp edges |
| Lux from lamps with a beam, and the lumens in it | `light.beam`, `flux` | | the beam is the same all around its axis, given as candela by angle |
| How much of a lamp shows past an edge | `light.share_of_disc` | | a small, even disc, seen from straight ahead |
| Lux on the axis of a bright disc | `light.disc_illuminance` | | evenly bright, facing the disc |
| What air takes from a tone | `sound.air_absorption` | `sound::air_absorption` | still air; −20 to 50 °C, 50 Hz to 10 kHz |
| Level over distance, levels added | `sound.level`, `sum_levels` | | no walls, floor, people or wind; sources do not interfere |
| Which sample a sound arrives on | `sound.arrival` | | as above; exact fractions after the two inputs |
| Where a moving piece is | `motion.position` | `motion::position` | rest to rest, no jerk limit |
| A swinging load | `motion.swing` | `motion::swing` | point load, stiff bar, one plane, fixed support |
| When two moving pieces first touch | `boxes_touch`, `spheres_touch` | `motion::boxes_touch` | straight lines at constant speed |
| The same for falling spheres | `falling_touch` | | each has one constant acceleration |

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
| Lumens of a beam | SciPy's integral over angles, and the lux of the whole floor added up | equal to 10⁻¹², 10⁻⁹ |
| Half shadow behind a wall | 2,800 small lamps with the shadow test | within 0.012 of the share, as fine as the lamps are |
| Level over distance with absorption | the intensity followed outwards by an integrator | equal to 10⁻⁹ dB |
| Energy of a swing | the energy at the start, less the work of the damping | equal to 10⁻⁹ of it, 10⁻⁶ J/kg |
| First touch of 400 pairs of pulled spheres | an integrator that watches the gap | equal to 10⁻⁶ s |
| Period of a large swing | complete elliptic integral | equal to 10⁻¹⁰ |
| Fourth-order method in Rust | SciPy's eighth-order method | equal to 10⁻⁹, order 4.0 ± 0.2 in four cases |
| First touch of 1,000 pairs of spheres | a root search | equal to 10⁻⁹ |
| 1,000 light rays, 115 in shadow | the product's own shadow test at `fc301ba1` | same rays in shadow, lux equal to 2 × 10⁻¹⁴ |
| 39,800 rays aimed at the line where two triangles of a wall meet | the wall is solid | none passes |
| Rust against Python | the file `tests/reference.json`, seed 238 | light, air and position equal to 10⁻¹² |

A swing whose step cannot be made small enough gives `NotConverged` and no number. Values that are not finite, a light on a surface, a direction of length 0 and a distance of 0 are refused too. Seven faults were put into the Rust code one at a time. The tests found six at once. The seventh, a shadow from something behind the lamp, was missed, and now has a test that finds it.

A review found two faults that all of these had missed, because both languages shared them or no case came near:

- Light passed through a wall along the line where two triangles meet. The shadow test is now the one of Woop, Benthin and Wald (2013), which gives both triangles the same line. **The product's own test still has this fault: see below.**
- A long swing with few steps died away, and two such answers agreed on zero. The first step is now short beside the swing.

Cancelling is noticed within 65,536 triangles, and at most 256 threads are started.

**To be checked by someone with the standards:** the formula of ISO 9613-1, and the 48 values of ISO 9613-2, table 2, that the test compares it with, were written from memory. No copy could be opened here. They agree with each other to half of the last printed digit, which makes a slip in either unlikely but does not replace the check.

## How sure an answer is

A formula that is right to 10⁻¹² says little if the lamp is only known to 5%. `uncertainty.how_sure` takes any question of the table with one standard deviation for each input, asks it 4,000 times with other inputs, and returns the range that holds 95 of 100 answers and which input is to blame. The seed is fixed.

| Example, with invented tolerances | Answer | 95 of 100 | Most of it from |
| --- | ---: | --- | --- |
| Lux from 900 cd ± 5%, 3 m up and 4 m across ± 2 cm, surface level to 1° | 21.6 lx | 19.3 to 24.0 | the lamp, 80% |
| Arrival over 20 m ± 5 cm at 20 ± 2 °C | 58.3 ms | 57.8 to 58.8 | the temperature, 65% |
| 94 dB at 1 m, heard at 20 m, 8 kHz, 20 ± 2 °C, 50 ± 10% humidity | 66.0 dB | 64.7 to 66.5 | the humidity, 84% |
| First touch over 2 m ± 2 cm at 0.5 m/s ± 5% | 4.0 s | 3.6 to 4.5 | the speed, 96% |

Checked against closed forms for a sum, a product and a square, and the error falls with the root of the number of draws. `without_answer` says in which part of the draws two pieces do not touch at all. `linear: false` warns that the shares are only a hint.

It covers the inputs that are named, taken as independent and normally distributed. **It does not cover what a formula leaves out**, such as reflected light, walls and wind, and that is often more. A person with the instruments has to give the deviations. A narrow range is no approval.

## A fault in the product: light through a solid wall

**The product's `main` still has it** (`5fd3f6a5`, 27 December 2026). The repair is proposed as product pull request 1605. `light.direct@1` decides with `blocks` in `native/compute/light.ts` whether a triangle hides a lamp. A wall is made of two triangles. Each works out the line between them on its own, so both can say that a ray passes just outside. The point behind the wall is then reported as lit.

```bash
node --import tsx gpu/simulation/product-leak.mjs <product checkout>
```

```bash
node gpu/simulation/product-leak.mjs proposed
```

Every ray in this test crosses the wall far from its border, so the right answer needs no other program.

| | Rays through the wall, of 39,800 | Blocked beside the wall |
| --- | ---: | ---: |
| Product at `fe546ba4` | 2,044 | 0 |
| Proposed replacement, [`blocks.mjs`](../../gpu/simulation/blocks.mjs) | 0 | 0 |

**The smallest case that shows it** is one wall of two triangles and 104 rays, in [`seam.json`](../../native/crates/sceno-simulation/tests/seam.json). There are two such walls, one level and one leaning. Every answer was worked out [in fractions](../../ml/tests/scientific/make_seam.py), so it has no rounding. The rays go through the shared side and up to 10⁻¹⁶ of the wall's width beside it, just inside and just outside the border, past the wall, and end before or start behind it. Both triangles take their corners in all six orders, which gives 7,488 questions.

```bash
node --import tsx gpu/simulation/product-seam.mjs <product checkout>
```

| | Wrong of 7,488 | Which |
| --- | ---: | --- |
| Product at the supported revision `0c376906` | not run | it has no `light.direct` yet |
| Product at `fe546ba4` | 150 | light passes: 121 on the shared side, 29 beside it |
| Product `main` at `5fd3f6a5` | 150 | the same |
| Product pull request 1605 at `455d1758` | 0 | |
| `blocks.mjs`, the Rust kernel, the Python reference | 0 | |

[The record](evidence/simulation-seam.json) has the first wrong ray of each kind.

**Proposed repair, for its own product pull request:** replace the body of `blocks`, keep its arguments, and add the 39,800 rays as a test to `native/agent/compute.test.ts`. Nothing else changes. Tried on a copy of the product at `fe546ba4`:

- The ten tests of `compute.test.ts`, with the new one added, pass. In all of `native/agent`, 121 of 122 pass. The other one, control groups version 1, also fails in this container without the change.
- A million random triangles and rays: the same answer as before in every case.
- Time: 618 to 627 ms for the scene below, and 707 to 756 ms before.

Two decisions are the product's. A stored result of `light.direct@1` can change where a ray met such a line, so the recipe may need a new version. The digest of the installed recipes changes in any case. To undo it, revert that one commit. The pull request leaves the version as it is and asks for this decision.

## Where a sound from the side is heard

[Pull request 259](https://github.com/Scenographist/model/pull/259) reports that a newer product spreads a sound from the side in another way. That is about left and right in sound, not about a camera. Both versions keep the total power. They differ in how the angle is used, and a real browser decides which one the listener hears in the preview:

| Degrees to the right | Supported pin `0c376906` | Product main `5cdf6cce` | Chromium 159 |
| ---: | ---: | ---: | ---: |
| 0 | 0 dB | 0 dB | 0 dB |
| 15 | 3.633 dB | 2.300 dB | 2.300 dB |
| 45 | 12.609 dB | 7.656 dB | 7.656 dB |
| 75 | 31.448 dB | 17.611 dB | 17.611 dB |
| 90 | right only | right only | right only |

The numbers say how much louder the right side is. The pin takes the sine of the angle. Product main takes the angle itself since its commit `84a93259`, and agrees with the browser at all 16 angles to 1.2 × 10⁻⁷. So **the newer product is right, and at the pin a rendered file and its preview differ** by up to 13.8 dB at these angles. A test here that expects 0.6 for a source 3 m to the right and 4 m ahead is right for the pin only; the newer value is 0.4097.

[The record](evidence/simulation-pan.json) has all angles. The browser computed 1 s at 48,000 Hz without playing it, and frame 24,000 was read. This is the browser's plain panning, not its model of a head, and no headphones or room were measured.

```bash
SCENO_PLAYWRIGHT=<playwright> node bin/run.mjs gpu/simulation/product-pan.mjs <clone of the product> 0c3769060f444938eb1e9a7a3e7d8a85b444665f 5cdf6cce46ac7e08556ed784ea062e3fcc579c99
```

## What the native code gains

Light on 1,000 points from 10 lights through 2,000 triangles, synthetic. [The record](evidence/simulation-light.json): 27 December 2026, on 4 threads of an Intel Xeon at 2.10 GHz, from call to result, all with the same answer. Three runs, NumPy one.

| Implementation | Time |
| --- | ---: |
| NumPy reference | 2,574 ms |
| Product's shadow test in TypeScript, one thread | 817 to 851 ms |
| Rust, one thread | 74 to 112 ms |
| Rust, four threads | 21 to 34 ms |
| Rust built for this processor, four threads | 12 to 23 ms |

The times do not include reading files.

**Testing every triangle is the wrong method for a large scene.** The face index of [#223](https://github.com/Scenographist/model/issues/223) (`57b89ad4`) gives the same shadows for all 10,000 rays, and the same lux to 10⁻¹² ([program](../../native/crates/sceno-simulation/evidence/light_index.rs)). Median of 9, building the index counted:

| Triangles | Every triangle, 1 and 4 threads | Index, 1 and 4 threads |
| ---: | ---: | ---: |
| 20 | 1.4, 0.45 ms | 2.6, 0.78 ms |
| 200 | 8.0, 2.3 ms | 7.1, 2.2 ms |
| 2,000 | 73, 19 ms | 21, 5.8 ms |

So `light::illuminance` should use that index from a few hundred triangles on, once it is on `main`. **No GPU kernel was written for light.** One would have to finish 10,000 rays against 2,000 triangles in 3.9 ms to be 1.5 times faster than the index, and there is no GPU here to show that.

```bash
cd ml && PYTHONPATH=src python -m tests.scientific.bench_light /tmp/scene.json
cd native/crates/sceno-simulation && cargo run --release --example bench_light /tmp/scene.json
node --import tsx gpu/simulation/product-light.mjs <product checkout> /tmp/scene.json
```

The commands for the product run from a folder that has `tsx`.

To take this back, delete `scientific/{checked,light,sound,motion}.py`, `ml/tests/scientific`, `native/crates/sceno-simulation` and `gpu/simulation`. Nothing else uses them.
