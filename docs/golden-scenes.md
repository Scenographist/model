# Golden scenes, end to end

`tests/scene/golden.test.ts` takes the public golden scenes (#21) through the whole chain: the product's scene
contract, the experience graph (#20), scene questions (#25) and the handoff dossier (#33). Expected values are the hand
calculations stored with the fixtures.

| Domain | Scenes | Stored answers matched | No question type |
|---|---|---|---|
| Exhibition | 2 | 10 | object count, twice |
| Architecture | 2 | 2 | volume of a cut wall, twice |
| Games | 2 | 4 | |
| Film | 2 | 6 | |
| Stage | 1 | 3 | |

- The product refuses a tenth scene, the stair that is too short. The fixture also says `reject`.
- Volumes are the product of three size answers, and frame sizes are the lens and depth answers put together. The test
  does that arithmetic; the query does not state them.
- Moving a scene, turning it by 90° and changing the order of its objects change none of the 25 answers.
- A removed object is not answered.
- The dossier finds the door that runs past the end of its wall. The other failing cases depend on a requirement that
  only the fixture states, so the scene alone cannot show them.

`tests/scene/golden-drawn.test.ts` is opt-in. It draws the two film scenes with the pinned three.js, through the lens
angle that the scene question gave. The flat covers 268 × 156 of 320 × 180 pixels; by hand it is 267.3 × 156.0. A
second run gives the same pixels, and a camera moved by 5 cm is rejected.

## Limits

- The scenes and answers are public. This checks the code. It does not measure a model, and it is no blind result.
- Three stored answers are disputed. `src/scene/fixtures/witnesses.ts` works them out again in other ways, and
  the README beside it lists the results. It comes from the same author, so they stay disputed until somebody
  else has reviewed them.
- The drawing used SwiftShader, a software rasterizer. No graphics card was tested.

## Run

```bash
SCENO_PRODUCT_PATH=<product checkout> SCENO_PLAYWRIGHT=<installed playwright module> npm test -- tests/scene/golden.test.ts tests/scene/golden-drawn.test.ts
```
