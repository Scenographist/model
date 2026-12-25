# What a scene asks of the viewport

`src/scene/look` checks a scene and its GLB files before anything is drawn (#26). It works from what the product's
Studio viewport does at the pin. It does not judge a picture: comparing rendered images is the work of
`src/production/render`, which is not on `main` yet.

Each result is `met`, `not-met` or `unknown`. A missing fact gives `unknown`, never `met`.

## What the viewport does

Read from `client/src/components/studio/viewport.tsx` and `client/src/components/lens/renderers.ts`. A test compares
these with the source, so a product change fails it.

| | At the pin |
|---|---|
| Renderer | three.js 0.187.0, WebGL 2 |
| Tone mapping, exposure, output | none, 1, sRGB (three.js defaults) |
| Surroundings to reflect | none |
| Fixed lights | sky 2, one direction 2 |
| Shadows | from the sun only, 2,048 × 2,048 cells |
| Stage lights | all 40 cd, decay 1.5, no shadow |

## Checks

| Check | Rule |
|---|---|
| `highlights` | an upward face leaves (2 + 2 · 20/√600) / π = 1.156 of its colour, so colours above 0.865 linear (about `#efefef`) are cut off |
| `metals` | a metal with nothing to reflect is drawn too dark |
| `light-levels`, `light-shadows`, `light-aim` | levels are `unknown` while light output is not stored |
| `sun-shadows` | things thinner than one shadow cell |
| `projection` | angles through the part of the sensor that the picture format keeps |
| `depth` | the smallest distance that a 24-bit depth buffer keeps apart at the far corner |
| `file-values`, `colour-space`, `colour-profile`, `texture-coordinates`, `transparency`, `file-features` | glTF 2.0 rules, read from the file |
| `triangles`, `draw-calls`, `texture-memory`, `texture-size` | compared with limits that the caller gives. There are no built-in limits |

## Evidence from a real renderer

`tests/scene/look/drawn.test.ts` draws with the pinned three.js in Chromium and compares pixels with the numbers above:
floor colours, clipped whites, metal against paint, two lenses, and one stage light with its edge, its strength and its
missing shadow. All are within one step of 255, or one pixel.

The same colour, `#c0c0c0`, is drawn as 203 of 255 when it is paint and 108 when it is metal: a quarter of the light.

It ran on SwiftShader, which is a software rasterizer. **No graphics card has been tested.** If a card gives another
number, record it for that card. Do not widen the tolerance.

## Limits

- `highlights` counts the fixed lights and diffuse light only. Sun, stage lights and gloss make more things too bright.
- `depth` is worked out, not measured, and assumes a 24-bit buffer.
- Pictures are sized from their headers and not decoded. WebP and KTX2 have no size here, so their totals are `unknown`.
- Boxes that the viewport builds itself are counted as one draw call each and no triangles, so those totals are `unknown`.
- Splat worlds are not covered.

## Run

```bash
SCENO_PRODUCT_PATH=<product checkout> SCENO_PLAYWRIGHT=<installed playwright module> npm test -- tests/scene/look/*.test.ts
```

Without `SCENO_PLAYWRIGHT` the drawing test is skipped and says so.

## Roll back

Remove `src/scene/look`, `tests/scene/look` and this file. Nothing else imports them.
