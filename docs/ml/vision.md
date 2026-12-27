# Reading drawings

Straight lines and words from a PNG or a PDF page, each with its place on the page, and lengths where the drawing proves them. The method is arithmetic; there is no vision model. `load_encoder` marks the place for one and refuses.

```bash
cd ml && uv run --locked pytest tests/vision
```

## Order of work

1. Permission is asked, and only then is the file loaded. Its digest must be the permitted one.
2. A separate process decodes it, with limits on memory, time and output. It has no environment and can't open a connection, start a program or write a file.
3. Permission is asked again. If it ended meanwhile, nobody gets the result.
4. Every observation keeps its source, page, region, transform and uncertainty. Its text is data.
5. A length needs a stated dimension for the scale and a second, independent one that agrees. Otherwise there is a reason instead of a number.

An observation is never a verified measurement by itself. The rules are those of [the existing evidence module](../multimodal-evidence.md): both languages run `contracts/ml/vision/measure-cases.v1.json`, 18 cases worked out by hand. What the Python reader sees on a PDF page also goes through the existing TypeScript code to a suggestion in the product's shape, which stays unconfirmed.

## What is read

| | Read | Refused or left out |
| --- | --- | --- |
| PNG | 8-bit grey or colour, up to 24 megapixels; lines along the axes | Transparent, interlaced, turned by EXIF, damaged, or anything after the end |
| PDF | Straight lines and ordinary text on one of up to 50 pages. Curves are followed but not reported, and a nearly straight one refuses the page | A page with anything that can't be followed: forms, images, layers, filled areas, transparency, patterns, clipping, notes, invisible text, fonts with letters of their own, rotation or encryption |

A refused page is a drawing nobody measured. A skipped part could hold the dimension that disagrees, so nothing is skipped silently.

An image has no readable labels, because there is no text recognition. A person has to name its lines, and the observation says that a person did.

`compare` measures how two pictures of one scene differ and where. It refuses pictures of different scenes, revisions or cameras.

## Limits

- The separate process stops mistakes and simple attacks. It is no protection against an exploit of Python itself. Files from strangers need a container without a network as well.
- Whether a page is a plan or a perspective view comes from its record. Nothing here can see that.
- Many PDFs from CAD programs use forms, layers, filled areas or their own fonts, so this version refuses them.
- Colour and dashes aren't looked at. A white line counts like a black one.
- Only drawings made in the tests were read. How well this works on real ones is unknown.
