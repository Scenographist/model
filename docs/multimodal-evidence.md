# Evidence from drawings and images (#34)

`src/multimodal/` turns marks seen in a drawing or photo into lengths a person can check, or says why it can't. Every reader is synthetic: no OCR engine, vision model or real image has been used.

## Order of work

1. **Authority.** Policy and rights must allow parsing before a byte is loaded, and are checked again afterwards. Hosted and unadmitted readers are refused.
2. **Identity.** The bytes must match the digest that the rights were given for, and the image's own size and orientation must match its record.
3. **Observation.** Each mark keeps its source digest, page, view, frame, crops, reader, uncertainty, calibration of its confidence, and rights epoch. Points are moved to the upright source image.
4. **Measurement or abstention.** A length needs a scale and an independent witness.
5. **Draft.** The result is a suggestion for review, shaped like the product's brief reference. It is never confirmed or applied here.
6. **Proposal.** `propose` in `decision.ts` turns a reviewed draft into the body the product's route expects. It sends nothing.

Text in an image is kept as untrusted data. The only text with any effect is an exact dimension such as `width 2400 mm` or `12'-6"`, a note that gives the unit of all bare numbers such as `All dimensions in mm`, or a name that matches one already asked for.

## When a length is given

| Source | Scale | Independent check |
| --- | --- | --- |
| Plan or elevation | The longest stated dimension along the same axis | Every other one must agree, and at least one must be precise enough to matter |
| Floor in a perspective view | Four or more floor points with known positions | Two or more known points held back from the fit |

Four points fit any four positions exactly, so a fit alone proves nothing. A mirrored view fits just as well, and is found by its handedness.

## When it abstains

Missing scale, no witness, contradictory dimensions, a dimension on the wrong axis, a hidden or duplicate object, a mirrored view, points outside the calibrated area, poor reprojection, a camera that doesn't fit, two cameras that both fit, or more than 5% uncertainty. Common cases come with a question for the designer.

## From a draft to a proposal

| Check | Refused as |
| --- | --- |
| The designer gives ID, outputs, base version and mutation ID | `designer-field-missing` |
| The designer can't give digest, revision, status, rationale, history or confidence. Confidence is always sent as `unverified` | `server-owned-field` |
| The brief draft is still at that version | `draft-revision-changed` |
| Rights still allow reading, asked before the file is opened | `reference-not-authorized` |
| The file, read and measured again, has a scale and a witness | `nothing-to-propose` |
| The whole page was read, not a crop | `cropped-view` |
| The designer calls it the same view, plan or elevation, as the record. Nothing here can check that | `view-not-confirmed` |
| It gives exactly the reviewed draft. Marks or numbers from the caller don't count | `measurement-not-recoverable` |
| Same file, right kind, and the page exists in it | `source-replaced`, `file-kind-mismatch`, `page-not-in-file` |
| The product's own limits | `outside-product-limits` |

The product stores a length from a PNG, JPEG or WebP as a suggestion, but never lets anyone confirm it. `confirmable` says so before the designer spends time on it. A length read from a PDF page can be confirmed.

## Reader comparison

`compare` runs text-only, OCR-like and vision-like readers over the same cases with the same number of reads. The readers are mocks, so their scores show only that the comparison works. They say nothing about real readers.

## Checks

```bash
npm test -- tests/multimodal/multimodal.test.ts
SCENO_PRODUCT_PATH=<product> SCENO_PRODUCT_MODULES=<install> npm test -- tests/multimodal/route.test.ts
```

The second command also sends proposals through the pinned product's own route, with a bucket and a database in memory. Without the install that test is reported as blocked.

One test adds one-pixel noise to 200 synthetic views and compares the stated uncertainty with the actual spread. They agree within 25%.

## Limits

- The page number comes from the request. The synthetic reader can't tell which page it was given, so a real PDF reader has to check that.
- Floor measurement covers flat points only. Heights and hidden geometry are never estimated.
- Lens distortion isn't modeled. If it is strong enough to matter, the held-back points should fail.
- Two dimensions in one drawing can share one mistake, such as a wrong revision. An independent source is stronger.
- The 5%, 2° and three-sigma limits are choices made for this check, not drawing standards.
- The product's own schema at the pinned commit accepts the suggestion of a flat drawing as a new decision, once a designer adds its ID and outputs. That shows the shape fits, not that the number is right.
