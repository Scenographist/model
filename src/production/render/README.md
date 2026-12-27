# Render evidence

Decides whether two renders may be compared, compares them, and says what the result supports.

1. **Blocked.** Both manifests must be complete and must describe the pixels supplied. Scene, assets, camera, lights, seed, samples, size, colour, exposure, tone map and environment must be equal. An unknown version, a misreported device, an unapproved fallback or a changed threshold blocks the pair.
2. **Structural.** Every object must be present, in place and the same shape. This uses an object mask, not colour.
3. **Numeric.** Linear light away from edges, limited per object, per tile and per pixel.
4. **Perceptual.** Worst-tile similarity and colour difference as displayed.

A stage runs only if the one before it passed. A good average never outweighs a failure. The average similarity has its own limit, so it can still reject a pair.

| Device class | Meaning |
| --- | --- |
| `cpu` | A CPU renderer executed |
| `software-gpu` | A GPU API backed by a software rasterizer, such as SwiftShader or llvmpipe |
| `physical-gpu` | Known vendor and driver version, both self-reported. This is not proof of hardware |
| `synthetic` | A test double made the pixels |
| `unavailable`, `unknown` | Blocked |

The interactive viewport and the offline still are separate workloads and are never compared with each other. A viewport frame also needs a session log, because pixels cannot show a lost context or an old texture. No function writes a reference. A reference is approved by its digest, which a person changes in review.

`renderOffline` draws an offline still with Blender's Cycles: see [docs/gpu/render.md](../../../docs/gpu/render.md).

## Optional measurements

```bash
SCENO_PRODUCT_PATH=<product clone with npm ci done> SCENO_PLAYWRIGHT=<playwright module directory> npm test
```

The first variable runs the product's CPU reference renderer. Adding the second draws two three.js scenes in Chromium on SwiftShader. Without them those tests show as skipped.

## A receipt from a real software renderer

`tests/production/render/receipts.test.ts` draws the golden exhibition scene with the pinned three.js and the lights,
lens planes and background of the product's viewport, then draws it wrong in one way at a time. [`docs/evidence/render-receipt.json`](../../../docs/evidence/render-receipt.json) pins the scene, camera,
renderer, browser, system, adapter, size, seed and thresholds. Nothing in the scene is random, so the seed is 0.

| Drawn | Result | Whole-picture likeness |
| --- | --- | --- |
| Again, and by a second browser process | accepted, every pixel the same | 1.0000 |
| Exposure 1.1 with no tone curve, as the viewport has none | the same pixels: three.js ignores it | 1.0000 |
| Without the plinth, or with it 5 cm further right | rejected | 0.9961, 0.9996 |
| Camera 5 cm further right, lens 46° for 45° | rejected | 0.9728, 0.9124 |
| Plinth `#b83020` for `#b03020` | rejected | 1.0000 |
| Sun or sky 5% stronger, sun 1 m further left | rejected | 0.9999, 0.9999, 0.9903 |
| No shadows | rejected | 0.9739 |
| ACES curve, exposure 1.1 with a linear curve | rejected | 0.9961, 0.9994 |
| Wrong output colour space, wrong texture colour space, old texture | rejected | 0.3832, 0.9984, 1.0000 |

Ten of the 14 wrong pictures are at least 0.99 alike on the whole. The checks per object, tile and pixel reject them.

The right picture is checked too. The colour of a face is worked out by hand from its colour, the sky and the sun, in light
and in shadow. At least 90% of the pixels of the floor, the bench and the plinth have such a colour, within one step of 255.
Observed: 99%, 100% and 92%. The rest lies on edges of shadows. This holds on any adapter.

The drawing load was worked out first and then read from the renderer: 12 boxes and 11 shadow casters are 23 draw calls
and 276 triangles. That count is a fact about the scene. The pictures are the evidence about the renderer.

Another browser, system or adapter gives another receipt. The test then counts as skipped. To write one, set
`SCENO_RENDER_RECEIPT` to a new file. A file that exists is never replaced. A person decides whether it replaces the committed one.

## Limits

- No physical GPU has been used. `GPU_RENDERERS` is empty at the product pin.
- The thresholds were chosen by judgement and are not calibrated against device variation. `viewport-hardware` has never been run.
- The browser test uses the viewport's three.js version, lights and colour settings, not the product's viewport component. Its materials are Lambert and the product's are Standard, its edges are not smoothed, and the sun stands where the test puts it.
- Devices are classed by name patterns. A name that no pattern covers reads as unknown, but a misleading name can still pass.
- Device names, manifests and session logs are self-reported. Nothing is signed.
- The likely causes named in findings (`camera-drift`, `colour-transform`) are hints.
- Objects under 16 pixels in both images are only checked for presence. The report lists them in `notJudged`.
