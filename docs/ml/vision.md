# Reading drawings

Straight lines and words from a PNG or a PDF page, each with its place on the page, and lengths where the drawing proves them. The method is arithmetic; there is no vision model. `load_encoder` marks the place for one and refuses.

```bash
cd ml && uv run --locked pytest tests/vision
```

## Order of work

1. Permission is asked, and only then is the file loaded. Its digest must be the permitted one.
2. A separate process decodes it, with limits on memory, time and output. It has no environment and can't open a connection, start a program or write a file.
3. Permission is asked again every 50 ms while the file is read, and once more at the end. When it ends, the reader is stopped and nobody gets the result.
4. Every observation keeps its source, page, region, transform and uncertainty. Its text is data.
5. A length needs a stated dimension for the scale and a second, independent one that agrees. Otherwise there is a reason instead of a number.

**What counts as a dimension:** a number with its unit and nothing else, such as `width 2400 mm`, `4.2 m`, `12'-6 1/2"` or `12 ft 6 in`. A bare number counts when a note on the page says exactly which unit all of them have, such as `All dimensions in mm`. Two notes that differ, or one that only a recognizer read, give no unit.

An observation is never a verified measurement by itself, and every length says `authoritative: false`. `evidence` adds a 95% interval, and compares a note such as `1:50` on a PDF page with the stated dimensions. A note alone proves nothing, because a page may have been printed to fit. One that disagrees gives `scale-note-disagrees`.

The rules are those of [the existing evidence module](../multimodal-evidence.md): both languages run `contracts/ml/vision/measure-cases.v1.json`, 24 cases worked out by hand. What the Python reader sees on a PDF page also goes through the existing TypeScript code to a suggestion in the product's shape, which stays unconfirmed.

## What is read

| | Read | Refused or left out |
| --- | --- | --- |
| PNG | 8-bit grey or colour, up to 24 megapixels; lines along the axes | Transparent, interlaced, turned by EXIF, damaged, or anything after the end |
| PDF | Straight lines and ordinary text on one of up to 50 pages. Curves are followed but not reported, and a nearly straight one refuses the page | A page with anything that can't be followed: forms, images, layers, filled areas, transparency, patterns, clipping, notes, invisible text, fonts with letters of their own, rotation or encryption |

A refused page is a drawing nobody measured. A skipped part could hold the dimension that disagrees, so nothing is skipped silently.

An image has no readable labels, because there is no text recognition. A person has to name its lines, and the observation says that a person did.

## Putting a page into the scene

| | Needs | Gives |
| --- | --- | --- |
| `frame.to_source` | Crops and orientation of an image | The point in the upright image |
| `align.align` | Three places on a plan that a person paired with measured floor positions, and one more as a test | Where a point is on the floor, with its uncertainty. It holds for one page and one scene revision, and only between the places |
| `camera.check_cameras` | Four measured places in a picture | Which camera of the scene took it, or that none or several fit |
| `camera.find_pose` | A camera with a known lens, four places and two as a test | A proposal for where the camera stood, with its uncertainty |

Places on one line, a drawing in a mirror, a place that doesn't fit and a view in perspective are refused. The stated uncertainties were tested with random errors: about two in three are within one sigma, as they should be. Frames and cameras follow `src/multimodal`, and both languages run `contracts/ml/vision/align-cases.v1.json`.

## What a result rests on

`bind.bind` ties a length, a page transform or a camera pose to the file and page, the right to use it, the project, and the scene with its revision and camera. `bind.broken` answers later whether all of that still holds, or why not:

| | Reasons |
| --- | --- |
| The reference | `reference-withdrawn`, `reference-changed`, `wrong-project` |
| The right | `rights-unknown`, `rights-expired`, `rights-changed`, `wrong-purpose` |
| The scene | `scene-changed`, `camera-changed` |

It asks whoever keeps the rights and never decides about them itself.

`camera.from_matrix` takes a camera as the registered scenes of [#292](https://github.com/Scenographist/model/issues/292) write it. A test places a point of their `doorway` where their own documentation places it. A rolled camera is refused, because `Camera` has no roll.

## Text recognition

`ocr.TextReader` is where a recognizer would connect. None is admitted, so `load_reader` refuses. What one returns is checked for place, size and number, and marked with the digest of the recognizer. Such a word may name a line. It sets no scale until a person has read the same (`unconfirmed-text`), but it can speak against one.

`compare` measures how two pictures of one scene differ and where. It refuses pictures of different scenes, revisions or cameras.

## Limits

- One file: 32 MB, 20 seconds, 1 GB of memory, 8 MB of output. One PDF page: 8 MB of unpacked operators, 200,000 operators, 5,000 marks.
- The separate process stops mistakes and simple attacks. It is no protection against an exploit of Python itself. Files from strangers need a container without a network as well.
- Whether a page is a plan or a perspective view comes from its record. Nothing here can see that.
- Many PDFs from CAD programs use forms, layers, filled areas or their own fonts, so this version refuses them.
- Colour and dashes aren't looked at. A white line counts like a black one.
- Only drawings made in the tests were read. How well this works on real ones is unknown.
