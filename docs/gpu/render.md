# Offline stills (#239)

`renderOffline` draws a frozen scene with Blender's Cycles, on the CPU, and returns the picture with a manifest that `compareRenders` accepts. The three.js viewport is unchanged and stays a separate workload.

**Nothing was drawn on a GPU.** Asked for one, the renderer is refused with `DEVICE_UNAVAILABLE`, or with `DEVICE_NOT_QUALIFIED` where Cycles finds one, because that path has never been tested. It never falls back to the CPU.

## What goes in

`src/production/render/scene.ts` describes the scene: camera with vertical field of view, triangles, matte, standard and glowing materials, PNG textures, point, spot and sun lights in candela or lux, background and even light. Metres, Y up, linear Rec. 709. Settings are size, samples, seed, bounces and threads.

A scene may come from anywhere, so it is data only. There are no paths, scripts or Blender files in it.

| Refused | Code |
| --- | --- |
| Another revision or content than the caller expects | `STALE_SCENE` |
| Texture missing, with other content, not a PNG, or too large alone or together | `ASSET_MISSING`, `ASSET_CHANGED`, `ASSET_UNREADABLE`, `ASSET_TOO_LARGE` |
| Unknown colour space, broken geometry, camera, light or limit | `EVALUATION_REFUSED`, with every place named |
| Two surfaces in the same place, where the camera sees them | `SURFACES_COINCIDE` |
| Time is up, or the caller stops it | `TIMED_OUT`, `CANCELLED` |
| The renderer is missing, fails, dies or read something else | `RENDERER_MISSING`, `RENDER_FAILED`, `RENDERER_LOST`, `INPUT_CHANGED` |

The renderer runs as its own process in a new folder, sees none of the caller's environment, and is killed with everything it started. If the caller itself is killed, the renderer ends too, on Linux at once and elsewhere when its time is up, but its folder stays. The scene and the script are copied before drawing starts, so changes made meanwhile are neither drawn nor described. It is not a sandbox: it runs as the same user and could reach the network.

## Evidence

```bash
python -m pip install bpy==5.3.1
SCENO_BPY_PYTHON=<that python> node bin/run-tests.mjs tests/production/render/offline.test.ts tests/production/render/offline-drawn.test.ts
```

Measured on 26 December 2026 with Blender 5.3.1 on an Intel Xeon at 2.10 GHz, on a synthetic scene of six objects at 192 × 108 and 64 samples.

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

Each was rejected. When the change is declared in the manifest, the pair is blocked before any pixel is compared. [The receipt](evidence/offline-still.json) holds the digests, versions, times and peak memory: 1.1 s from call to result, 0.4 s of it drawing, and 502 MB.

**A review found that the first version passed its tests with textures turned over and spots, glow and background wrong,** because only the floor was compared with formulas. Those faults and four more were then put in one at a time, and each is found now.

## Limits

- Surfaces in the same place shade each other and turn black in Cycles. At most 40,000 pixels are looked through, so a small overlap can be missed. Move one of them by 0.1 mm.

- `camera-drift` is a hint. It appears when more than half of the objects moved. A camera 5 cm off was rejected, but as three moved objects.
- The comparison limits are not calibrated. A pair needs the same seed: another seed gives other noise, and is blocked.
- Blender reports 12 digits of the commit it was built from. The manifest now accepts 12 to 40.
- Textures are read without smoothing. No normal maps, transparency, lens blur, measured lamps, or animation.
- Nothing converts a product take into this scene yet.
- Blender is under the GPL. It is run as a separate program and is not part of this repository. Nobody has reviewed that legally.

To take this back, delete `gpu/render`, `scene.ts`, `offline.ts`, `png.ts` and their tests, and restore the 40 digits in `manifest.ts`.
