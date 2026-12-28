# What a scene asks of the viewport

`src/scene/look` checks a scene and its GLB files before anything is drawn (#26). It works from what the product's
Studio viewport does at the pin. It does not judge a picture: comparing rendered images is the work of
`src/production/render`.

Each result is `met`, `not-met` or `unknown`. A missing fact gives `unknown`, never `met`.

## What the viewport does

Read from `client/src/components/studio/viewport.tsx` and `client/src/components/lens/renderers.ts`. A test compares
these with the source, so a product change fails it.

| | At the pin |
|---|---|
| Renderer | three.js 0.187.0, WebGL 2 |
| Tone mapping, exposure, output | none, 1, sRGB (three.js defaults) |
| Surroundings to reflect | none |
| Lights | sky 2, one direction 2. The second goes off while a sun, 3, is chosen |
| Shadows | from the sun only, 2,048 × 2,048 cells |
| Stage lights | all 40 cd, decay 1.5, no shadow |
| Turns | about X, then Y, then Z: `"ZYX"` in three.js |

**A fault of the product at the pin, and still on its main at `f8e349a0`:** the dashed preview of a suggested change
(`client/src/components/studio/command-rail.tsx`) does not name the order, and three.js then takes the opposite one. A
2 × 1 × 0.1 m panel turned by 20°, 30° and 40° is previewed with corners up to 0.50 m from where it will stand. A turn
about one axis is right. The change itself is stored and drawn correctly.

**A newer product draws lamps differently.** At product main `f8e349a0` of 28 December 2026 a lamp has its own light
output and field angle, may project a gobo, and some lamps cast shadows. At the pin every lamp has 40 candela and
casts none. So `light-shadows` and the lamp figures here hold for the pin only, and a move of the pin has to renew them.
`tests/scene/look/look.test.ts` fails there, as it should.

## Checks

| Check | Rule |
|---|---|
| `highlights` | `not-met`: an upward face leaves (2 + 2 · 20/√600) / π = 1.156 of its colour, so colours above 0.865 linear (about `#efefef`) are cut off. `unknown`: a slope can leave up to 1.238, and with a high sun 1.592; stage lights and files are not judged |
| `metals` | a metal with nothing to reflect is drawn too dark. Counts scene materials and the materials that files are drawn with |
| `light-levels`, `light-shadows`, `light-aim` | levels are `unknown` while light output is not stored |
| `sun-shadows` | things thinner than one shadow cell |
| `projection` | angles through the part of the sensor that the picture format keeps |
| `depth` | the smallest distance that a 24-bit depth buffer keeps apart at the far corner, against a gap that the caller gives |
| `file-values`, `colour-space`, `colour-profile`, `texture-coordinates`, `transparency`, `file-features` | glTF 2.0 rules, read from the file |
| `triangles`, `draw-calls`, `texture-memory`, `texture-size` | compared with limits that the caller gives. There are no built-in limits. Copies by instancing, the second pass of see-through double-sided surfaces and a sun's shadow pass are counted |

## Evidence from a real renderer

`tests/scene/look/drawn.test.ts` draws with the pinned three.js in Chromium and compares pixels with the numbers above:
floor colours, clipped whites, metal against paint, two lenses, and one stage light with its edge, its strength and its
missing shadow. All are within one step of 255, or one pixel.

The same colour, `#c0c0c0`, is drawn as 203 of 255 when it is paint and 108 when it is metal: a quarter of the light.

It ran on SwiftShader, which is a software rasterizer. **No graphics card has been tested.** If a card gives another
number, record it for that card. Do not widen the tolerance.

## Limits

- `highlights` is about matt surfaces. Gloss can pass white at any colour.
- The floor colours were drawn with a matt material. The product's own material differed by up to 4 steps of 255 at
  roughness 0.8, as measured in a review.
- `depth` is worked out, not measured, and assumes a 24-bit buffer.
- Pictures are sized from their headers and not decoded. WebP and KTX2 have no size here, so their totals are `unknown`.
- Shapes that the viewport builds itself, its grid and its helpers are not counted. With any such shape in the scene the
  totals are `unknown`, unless the files alone pass the limit.
- Splat worlds are not covered.

## Run

```bash
SCENO_PRODUCT_PATH=<product checkout> SCENO_PLAYWRIGHT=<installed playwright module> npm test -- tests/scene/look/*.test.ts
```

Without `SCENO_PLAYWRIGHT` the drawing test is skipped and says so.

## Roll back

Remove `src/scene/look`, `tests/scene/look` and this file. Nothing else imports them.
