# Registered scenes (#292)

Four small scenes for which we know, at every pixel, what the camera sees. They tell a new colour or light from a moved wall, a missing object or an opening that nobody asked for.

Everything here is **synthetic**. A good result says nothing about the size or safety of a real place. No generated picture has been judged yet.

| Scene | What it tests |
| --- | --- |
| `doorway` | A wall with an open door, a cabinet partly hidden behind it, and a crate wholly hidden |
| `twins` | Five equal cubes. Only their numbers tell them apart. |
| `stage` | A lamp housing at a known place: 4.05 m up, 1.5 m left of the middle |
| `tilted` | A camera that looks down, is rolled by 12°, and has its principal point off the middle |

[The contract](../../contracts/vision/registered-scene.v1.json) holds each scene with its revision, camera, objects, lights and tolerances. A scene that changes without a new revision is refused.

## Conventions

| | |
| --- | --- |
| World | metres, right-handed, +Y up |
| Camera | +X right, +Y up, looks along −Z. `worldFromCamera` turns camera into world coordinates. |
| Pixel | row 0 is the top. The middle of pixel (column, row) is (column + 0.5, row + 0.5). |
| Intrinsics | in pixels for a picture 320 wide. At 640 all four double. |
| Depth | metres along the viewing direction, **not** along the ray. 0 is nothing. |
| Normal | unit vector in world axes, turned towards the camera |
| Object | the number from the contract. 0 is nothing. |
| Colour | scene-linear Rec.709. `base` is the plain colour, `lit` a render. |

**An example.** In `doorway` the camera stands at (0.3, 1.6, 5.2) and the front of the wall lies at z = 0.1. A point is projected like this:

```python
from pathlib import Path
from scenographist_ml.evaluation import registered_scene as r

contract = r.load_scenes(Path("contracts/vision/registered-scene.v1.json"))
door = r.scene_of(contract, "doorway")
# Lower right corner of the opening: column 188.53, row 189.76, 5.19 m deep.
r.project(door, (0.5, 0, 0.1), 320, 240)
```

Blender has Z up: (x, y, z) here is (x, −z, y) there.

## What is measured

The reference meets the ray through each pixel with each box, in 64 bits. It knows no renderer. Tests compare it with sums done by hand and with exact fractions.

| Measure | Limit | Where |
| --- | --- | --- |
| Objects found again, with an overlap of at least a half | all | objects of at least 64 pixels |
| Overlap of each mask (shared pixels ÷ all pixels of both) | 0.97 | as above |
| Farthest point of an outline from the other outline | 2 pixels | as above |
| Depth | within 2 mm at 99.9% of the pixels of **each** object | pixels surrounded by the same face |
| Normal | within 0.5° at 99.9% of the pixels of **each** object | as above |
| Surface opened or added | under 16 pixels | 5 cm farther or nearer than it should be |
| Mean colour of each object | 0.02 | pixels that show the object in both |

The limits were written down before the first picture was drawn. They are for a renderer's own passes. Depth that is estimated from a photo needs limits of its own.

- **Two verdicts.** Geometry is `same`, `different` or `incomplete`. Appearance is `same`, `changed` or `not-judged`. A new colour changes only the second.
- **No free points.** A missing or empty channel has no score, and geometry is then never `same`.
- **A picture alone** says nothing about geometry. Somebody has to add depth, normals and object numbers first.
- **Refused:** another revision, unknown rights, wrong sizes, more than 640 × 480 pixels, NaN, unknown object numbers, changed files and links.

## Results

[The record](evidence/registered-scenes.json), on a CPU:

| Drawn by | Scenes | Geometry | Least overlap | Largest depth error |
| --- | --- | --- | --- | --- |
| Blender Cycles 5.3.1 | 4, at two sizes | `same` | 0.9985 | 0.22 mm |
| The product's own geometry passes, at its main `5cdf6cce` | 3, at two sizes | `same` | 1 | 0.001 mm |
| The same, with `tilted` moved in front of a level camera | 1, at two sizes | `same` | 1 | under 0.001 mm |

The supported pin `0c376906` has no geometry passes. They came with pull request 1490 of the product, and its merged version draws the first three scenes with the same bytes as before.

**The tilted scene: the camera is the limit, not the geometry.** The product's camera has no roll and no shifted lens, so `tilted` is refused as it is given. With `move-scene` the scene is turned and sheared in front of a level camera, which gives the same picture, and then everything agrees. The product still can't take such a camera.

## Is it the camera or the scene?

If geometry differs, the command also looks for a camera that explains it. The same scene, seen by that camera, has to pass **every** check. Only then does `why` name the camera, with how far it has moved and turned and by how much the lens is off. Otherwise the cause is `open`.

| What was wrong | `why` |
| --- | --- |
| The product drew `tilted` with its roll and lens shift left out | camera and lens: 0 m, 12.0°, middle off by 11.5 and −11.25 pixels |
| The camera moved by 2, 20 and 50 cm or rolled by 1° to 15°, 32 cases | camera, with the right numbers, in 31. One cube scene at 50 cm stays `open`. |
| Another wall, object, number, unit, axis or normal, 9 faults | `open`, and no camera is blamed |

With two threads of a cloud processor (named in the record), Cycles took 1.0 to 1.3 s for the colours at 320 pixels and 3.2 to 5.9 s at 640, and under 0.1 s for each other pass. It used up to 358 MB.

Drawing twice with Cycles on one machine gives the same bytes. Another machine has not been tried.

**Faults that are found:** a camera moved by 2 cm or 20 cm, numbers swapped, an object gone, normals reversed or in the wrong axes, depth in millimetres or along the ray, a picture upside down, a new window, a hidden object in the open. Cycles also really drew a moved camera, a new window, a missing lamp housing, new paint and a dimmer lamp.

## Run it

Without a renderer:

```bash
cd ml && uv run --locked pytest tests/vision
```

With one, name a Python that has Blender's module `bpy` 5.3.1:

```bash
cd ml && SCENO_BPY_PYTHON=/path/to/python uv run --locked pytest tests/vision
```

Without `SCENO_BPY_PYTHON` the two tests that draw are skipped and say `BLOCKED`.

To draw one scene and judge it:

```bash
/path/to/python -I gpu/render/registered.py contracts/vision/registered-scene.v1.json doorway 640 .scratch/doorway
```

```bash
cd ml && uv run --locked python -m scenographist_ml.evaluation.registered_scene ../contracts/vision/registered-scene.v1.json ../.scratch/doorway
```

It ends with 0 if every geometry is the same, 1 if not, and 2 if something was refused. `gpu/render/registered-product.mjs` draws with the product's passes; `move-scene` after the folder draws `tilted`.

Pictures belong in `.scratch/`, which Git ignores. Delete the folder to throw them away. The record keeps their digests.

## Limits

- Boxes only: no curved, thin, see-through or textured surfaces.
- No GPU has drawn these scenes.
- Lights are in the contract and only Cycles uses them. The reference has no light, so shadows are compared between two renders and not with a formula.
- `registered.py` runs without the renderer sandbox. It is for these scenes only.

To go back, revert the commit. Nothing imports this.
