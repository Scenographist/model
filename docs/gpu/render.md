# Offline stills (#239)

`renderOffline` draws a frozen scene with Blender's Cycles, on the CPU, and returns the picture with a manifest that `compareRenders` accepts. The three.js viewport is unchanged and stays a separate workload.

**Nothing was drawn on a GPU.** Asked for one, the renderer is refused with `DEVICE_UNAVAILABLE`, or with `DEVICE_NOT_QUALIFIED` where Cycles finds one, because that path has never been tested. It never falls back to the CPU.

## What goes in

`src/production/render/scene.ts` describes the scene: camera with vertical field of view, triangles, matte, standard and glowing materials, PNG textures, point, spot and sun lights in candela or lux, background and even light. A material can let a share of what is behind it through. Metres, Y up, linear Rec. 709. Settings are size, samples, seed, bounces, threads, exposure and memory.

A scene may come from anywhere, so it is data only. There are no paths, scripts or Blender files in it.

| Refused | Code |
| --- | --- |
| Another revision or content than the caller expects | `STALE_SCENE` |
| Texture missing, with other content, not a PNG, or too large alone or together | `ASSET_MISSING`, `ASSET_CHANGED`, `ASSET_UNREADABLE`, `ASSET_TOO_LARGE` |
| Unknown colour space, broken geometry, camera, light or limit | `EVALUATION_REFUSED`, with every place named |
| Two surfaces in the same place, where the camera sees them, also through something see-through | `SURFACES_COINCIDE` |
| Time is up, or the caller stops it | `TIMED_OUT`, `CANCELLED` |
| The machine has no sandbox, or it would have to show too much | `ISOLATION_MISSING`, `ISOLATION_UNSAFE` |
| The renderer is missing, fails, dies or read something else | `RENDERER_MISSING`, `RENDER_FAILED`, `RENDERER_LOST`, `INPUT_CHANGED` |

The renderer runs as its own process in a new folder, sees none of the caller's environment, and is killed with everything it started. If the caller itself is killed, the renderer ends too, on Linux at once and elsewhere when its time is up, but its folder stays. The scene and the script are copied before drawing starts, so changes made meanwhile are neither drawn nor described.

## Where it runs

The caller has to choose `isolation`, and the receipt names it.

| | `sandbox` | `process` |
| --- | --- | --- |
| Reads | `/usr`, the `bin` and `lib` of its Python, and its own folder | whatever the user can |
| Writes | its own folder, and in memory 64 MiB each of `/tmp` and `/dev/shm` | whatever the user can |
| Network and other processes | none | all |
| Size of a file; processor time and private memory of each process | limited | not limited |
| Time, environment, end with the caller | limited, empty, yes | the same |

The sandbox is bubblewrap on Linux. Where it is missing or forbidden the drawing is refused, and never done without it. Use it for any scene that you did not make yourself. It shares the kernel of the machine, so it is no virtual machine. **Three things have no limit:** all files together, memory that processes share, and the number of processes. A machine that draws for strangers needs a control group around it.

The Python is never started outside the sandbox, not even to ask where it lives. What the renderer leaves is read as plain files of a bounded size: a link is not followed and a pipe is not waited for.

## Evidence

```bash
python -m pip install bpy==5.3.1
SCENO_BPY_PYTHON=<that python> node bin/run-tests.mjs tests/production/render/offline.test.ts tests/production/render/offline-drawn.test.ts tests/production/render/offline-golden.test.ts tests/production/render/offline-sandbox.test.ts
```

`SCENO_BPY_PYTHON=<that python> node bin/run.mjs scripts/skips.ts --with-renderer` runs the whole suite and checks that every test that only waited for Blender ran. Without the option the renderer is hidden, and all of them have to be skipped as listed.

The comparison with three.js also needs `SCENO_PRODUCT_PATH` with its packages, and `SCENO_PLAYWRIGHT`.

Measured on 27 December 2026 with Blender 5.3.1 on an Intel Xeon at 2.10 GHz, on a synthetic scene of six objects at 192 × 108 and 64 samples.

| Check | Result |
| --- | --- |
| Floor under a point lamp, a sun and even light, against the formulas | 7,646 pixels each; at most 0.5% off under the lamp, where a pixel covers an area; 0.0001% under the others |
| Which object is in each pixel, against pinhole geometry | no pixel different |
| Four corners of a texture, a spot with a hard and a soft edge, glow, polished metal with and without a bounce, background, near and far, and a target 10 µm away 1 km from the origin | the file's own bytes and the formulas: within 1% for the spot and the metal, 0.01% for the others |
| Drawn again, with one thread for four | every value and both files the same |
| The PNG against the sRGB curve | within one step of 255. This is checked for every still, and one that differs is refused |

Then the scene was drawn wrong in one way at a time, and offered as if it were right:

| Drawn | Found | Likeness of the whole picture |
| --- | --- | ---: |
| The sign is missing | `missing-object`, `mask-outside-edge` | 0.9864 |
| The plinth is 4 cm further right | `shape-changed`, `mask-outside-edge`, `object-moved` | 0.9966 |
| The camera is 5 cm further right | `shape-changed`, `object-moved` | 0.9961 |
| The lens is 41° for 40° | `shape-changed`, `object-moved`, `mask-outside-edge`, `camera-drift` | 0.9598 |
| The red is 5% brighter | `object-colour` | 0.9999 |
| The lamp is 3% stronger | `object-colour` | 0.9997 |
| The poster is an older print | `object-colour` | 0.9999 |
| The poster is read as linear | `object-colour`, `tile-colour`, `pixel-colour` | 0.9945 |

Each was rejected. When the change is declared in the manifest, the pair is blocked before any pixel is compared. [The receipt](evidence/offline-still.json) holds the digests, versions, times and peak memory: 1.1 s from call to result, 0.4 s of it drawing, and 309 MB.

**A review found that the first version passed its tests with textures turned over and spots, glow and background wrong,** because only the floor was compared with formulas. Those faults and four more were then put in one at a time, and each is found now.

## Golden scenes

The right answer is worked out in the test, not taken from an earlier picture.

| Scene | Right answer | Result |
| --- | --- | --- |
| Shadow of a sheet | straight lines from the lamp | black inside, the formula outside, each within 1% |
| Shadow of a sheet that hides 25% | 75% of the light | within 1% |
| Two see-through sheets over a floor | nearest first, each by its share | within 0.02, and the same with the list turned round |
| Objects and materials listed backwards | the same picture | no pixel shows another object, and it looks alike |
| Exposure 2.5 | every value times 2.5, before the PNG is cut at white | within 0.001% |

`compareKinds` answers three questions apart. None stands in for another.

| Against the first picture | Every value equal | Same shapes in the same places | Looks alike |
| --- | --- | --- | --- |
| Drawn again | yes | yes | yes |
| Another seed | no | yes | yes |
| Another colour | no | yes | no |
| The plinth 4 cm further right | no | no | no |

## Against the three.js viewport

The same scene, as data, goes to three.js r187 in Chromium on a software rasterizer. This is three.js with this scene, not the product's own viewport component.

- **Shapes:** 11 of 20,736 pixels show another object, all of them on an edge. A lens of 41° for 40°, a camera 5 cm to the right and a missing sign are each found.
- **Direct light of a lamp in candela:** at most 0.5% apart on the floor and 0.1% on the textured poster, which also shows that the texture is the right way round.
- **What cannot agree:** three.js draws no shadows unless told to, a glowing object lights nothing there, and light does not bounce. Pictures of a whole scene therefore look different. `compareRenders` blocks that pair, and `compareKinds` compares only its shapes.

## Limits

- Surfaces in the same place shade each other and turn black in Cycles, so what the camera sees of them is refused. A grid of at most 40,000 pixels is looked through first. Then the places themselves are worked out from the triangles, however narrow, and every pixel in them is looked through. Move one of the surfaces by 0.1 mm.
- That search has limits: 10 million pairs of neighbours and 400,000 pixels. **The receipt says how far it came** under `coincidence`. With `complete: false` a limit was reached, and such a place may be in the picture unnoticed. `narrow` counts places in sight that lie between the middles of the pixels, which can darken a part of a pixel. The caller has to look at both.
- It takes time: at 1920 × 1080, building the scene took 1 s with 20,000 triangles, 6 s with 180,000, and 15 s with 500,000, where the limit was reached.
- `camera-drift` is a hint. It appears when more than half of the objects moved. A camera 5 cm off was rejected, but as three moved objects.
- The comparison limits are not calibrated. A pair needs the same seed: another seed gives other noise, and is blocked.
- Blender reports 12 digits of the commit it was built from. The manifest now accepts 12 to 40.
- Textures are read without smoothing. A see-through surface does not bend light or tint it. No normal maps, lens blur, measured lamps, or animation.
- A scene or receipt of version 1 is refused: opacity, exposure, memory and isolation are new.
- Nothing converts a product take into this scene yet.
- Blender is under the GPL. It is run as a separate program and is not part of this repository. Nobody has reviewed that legally.

To take this back, delete `gpu/render`, `scene.ts`, `offline.ts`, `sandbox.ts`, `kinds.ts`, `png.ts` and their tests, and restore the 40 digits in `manifest.ts`.
