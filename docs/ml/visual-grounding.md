# The same place in two pictures

Given a pixel of one registered view, this says where the same place is in another view, or why nobody can say. It works on
the passes of [registered scenes](registered-scenes.md): depth, object numbers and the camera. It needs no vision model, and
none has been run.

Code: `ml/src/scenographist_ml/vision/correspondence/`. Cases: `contracts/vision/correspondence.v1.json`.
Record: `docs/ml/evidence/correspondence.json`. All of it is synthetic.

## What it answers

| Answer    | Meaning                                                                               |
| --------- | ------------------------------------------------------------------------------------- |
| `seen`    | It is visible at this pixel. `besideAnEdge` says that something else is right next to it |
| `hidden`  | It is in the picture, but behind the named object                                     |
| `outside` | It is behind the camera or beside the picture                                         |
| `gone`    | The object no longer exists in the other revision                                     |

In every other case the outcome is `no-answer` with one of these reasons:

| Reason                               | When                                                                             |
| ------------------------------------ | -------------------------------------------------------------------------------- |
| `DEPTH_MISSING`                      | No depth in metres. Then there is no place and no size either                    |
| `MIRROR`, `SEEN_THROUGH`             | The surface is a mirror, or it or something in front of it is translucent        |
| `SURFACE_UNKNOWN`                    | Nobody has said whether the surface is opaque                                    |
| `OTHER_SCENE`, `OTHER_REVISION`      | A foreign view, or another revision without what changed in between              |
| `OBJECT_RESHAPED`, `OBJECT_UNCLEAR`  | The object has another shape, or another name under the same number              |
| `TOO_UNCERTAIN`, `AT_AN_EDGE`        | The declared error is too large, or larger than the distance to the next surface |
| `NOT_THERE`                          | The other view shows no surface where there has to be one                        |
| `NOTHING_THERE`                      | The pixel shows no object                                                        |

A mirror in front of something still hides it. A mirror never says where the thing that it shows is.

## What gets in

`admit` asks for the right to use a view before it reads anything. Then it compares the passes with the scene. A photo, a
generated picture, exchanged sides, depth in millimetres, or passes of another revision are refused. So a size in metres
comes from a depth pass that agrees with the scene, never from a picture alone.

The right is a function that returns the digest of the record that permits a purpose, or nothing. This package makes up no
such record. The drawings reader of [#276](https://github.com/Scenographist/model/pull/276) keeps them, and its answer can be
passed in as it is. `broken` asks again at the moment of release, and says if a right, a view, a camera or a revision has
changed since.

An answer is a witness: what was asked, what was found, and the digests that it rests on. It always says
`"authoritative": false`. It has no field for an edit, a tool or an instruction. Names are copied as data, and no text is read
out of a picture.

## Changes between revisions

`changes` compares two scenes, not two pictures. An object stayed, moved in one piece, was reshaped, or is gone. A new colour
is reported apart from that, so paint is never taken for a move. Places on a moved object move with it. A renamed object is
`unclear`, because nobody has said that it is still the same thing.

## How sure it is

The caller declares one standard deviation for the pixel, the depth, and the place and turn of the camera. They are carried
through to a circle that has to hold the true place in 95 of 100 cases (`radius95Pixels`). The declared numbers are not
checked here: whoever measured the camera has to know them.

## Results

288 golden answers are worked out in fractions by a separate program that shares no code with the package. 287 agree to
0.0001 pixels. One is hidden by less than a pixel and gets no answer.

Four scenes with four cameras each, every pixel, against the boxes themselves (2,911,758 questions):

| Result                                             |     Count |
| -------------------------------------------------- | --------: |
| Right                                              | 2,870,695 |
| No answer                                          |    38,082 |
| Said seen but hidden, and marked `besideAnEdge`    |     2,876 |
| Said seen but hidden, and not marked               |        27 |
| Said hidden or outside but seen                    |        78 |

A pixel is a square and its depth is that of its middle, so a sliver narrower than a pixel can't be told. The places
themselves are right to 0.00003 pixels. The overlap (IoU) of the region that is seen in both pictures is 0.97 on average and 0.78 at worst,
for a small region with much border.

Which region is which, when the numbers of the second picture are shuffled (214 regions that share at least 48 sampled places):

| Method                                 | Found | Wrong matches |
| -------------------------------------- | ----: | ------------: |
| Geometry                               | 99.5% |             0 |
| Geometry, fair noise                   | 87.4% |             0 |
| Mean colour, may abstain               | 72.0% |             0 |
| Mean colour, always answers            | 77.6% |     51 of 225 |

With noise as declared, 576 pairs of pictures at each level:

| Noise | Camera           | Depth        | No answer | Wrong of all | Held by the 50 / 90 / 95% circle |
| ----- | ---------------- | ------------ | --------: | -----------: | -------------------------------- |
| good  | 5 mm, 0.06°      | 5 mm + 0.2%  |      5.6% |       0.047% | 48.5 / 88.5 / 93.6%              |
| fair  | 2 cm, 0.23°      | 1 cm + 1%    |     25.9% |       0.022% | 49.3 / 89.8 / 94.8%              |
| poor  | 5 cm, 0.86°      | 3 cm + 3%    |     82.0% |       0.004% | 50.3 / 91.9 / 96.0%              |

All pixels of one picture share one error, so 576 pairs count as 576 throws. That alone allows about 2 points either way at
50%.

Eight changes were followed, among them a move, a turn, paint, another size and a removal. All eight kinds were named
correctly. Without the changes, all 428,128 questions between two revisions stayed without an answer.

On one CPU, a whole picture of 320 by 240 takes about 0.1 s and 35 MiB, one of 640 by 480 about 0.5 s and 140 MiB.

## A learned encoder

None is admitted, so none was run. `realModel` in the contract states what one would have to reach, and the test budget. It
was written before any candidate was looked at. A candidate also has to beat the geometry where depth exists, and the colour
where it does not.

## Limits

- Boxes with even colours are easier than real objects. Nothing here says how this does on real renders or photos.
- Which surface is a mirror or translucent has to be given. It is not found out.
- Lenses have no distortion, and both pictures show the scene at rest.
- One object that is cut by a border of the picture is still one region. Two that touch and share a number are not told apart.
- The noise is drawn from a normal distribution that is known. Real errors are neither.

## Run it

```bash
cd ml
PYTHONPATH=src python -m pytest tests/vision/correspondence
PYTHONPATH=src python -m tests.vision.correspondence.bench > ../docs/ml/evidence/correspondence.json   # about a minute
python3 tests/vision/correspondence/make_golden.py ../contracts/vision/correspondence.v1.json
```

To take it back, revert the change. Nothing else calls this package.
