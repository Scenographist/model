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

## Optional measurements

```bash
SCENO_PRODUCT_PATH=<product clone with npm ci done> SCENO_PLAYWRIGHT=<playwright module directory> npm test
```

The first variable runs the product's CPU reference renderer. Adding the second draws a small three.js scene in Chromium on SwiftShader. Without them those tests show as skipped.

## Limits

- No physical GPU has been used. `GPU_RENDERERS` is empty at the product pin.
- The thresholds were chosen by judgement and are not calibrated against device variation. `viewport-hardware` has never been run.
- The browser test uses the viewport's three.js version and default colour settings, not the product's viewport component.
- Devices are classed by name patterns. A name that no pattern covers reads as unknown, but a misleading name can still pass.
- Device names, manifests and session logs are self-reported. Nothing is signed.
- The likely causes named in findings (`camera-drift`, `colour-transform`) are hints.
- Objects under 16 pixels in both images are only checked for presence. The report lists them in `notJudged`.
