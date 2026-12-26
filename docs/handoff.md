# Handoff dossier

`src/production/handoff` writes the papers that go with a design to the people who build it (#33). It reads the
experience graph (#20) as one named reader may see it, runs its own checks, and lists what nobody has checked.

A dossier is always `for-review`. No input can turn it into an approval, and every question for a qualified person
is `open`. This module cannot answer them.

## What is in it

| Part | Comes from |
|---|---|
| Inventory | objects, boxes, parents, mounts and materials in the graph |
| Files | asset keys of objects and media tracks, with the digest and the rights decision that the caller supplies |
| Lighting | type, colour, beam, focus and throw; mode, universe and start addresses from the scene document |
| Cues | trigger, second and duration of each change |
| Exchange formats | what the receiver profile (#28) says each format drops, and the receiver report if there is one for this exact scene digest |
| Findings | see below |
| Checks | method, how much was covered, and limits of each check |
| Assumptions | what the numbers rest on |
| Questions for qualified people | structure, electricity, escape and access, light levels, site survey, fabrication, operation, rights, receiving application |

Findings are: `overlap`, `outside-bounds`, `below-floor`, `opening-without-host`, `opening-outside-host`,
`material-undefined`, `rule-broken`, `rule-unknown`, `dangling`, `patch-collision`, `cue-takes-over`,
`cues-at-once`, `cue-past-end` (it still moves at the end, or starts too late to fire), `asset-not-allowed`.

The product already refuses overlaps between siblings of one group, and most objects outside the scene. This looks at
what it lets through: overlaps between groups, and lights and lighting positions outside the scene.

`handoffText` gives the same dossier as Markdown. Names from the scene cannot act as markup in it.

## Limits

- Shapes are boxes. Meshes in files are not opened.
- A wall is one solid box: something standing in its doorway is reported as an overlap with the wall.
- An overlap may be intended. It is a finding, not a verdict.
- Where a light stores its DMX channels, all of them are compared. Otherwise only its start address is.
- Volumes, and parts of one thing among themselves, may share space. Invisible things are still compared,
  and the inventory says that they are not shown.
- Light output, weights, loads and most rated powers are not stored, so nothing is said about them.
- Things that the reader may not see are left out. The dossier says that this can happen. Only a
  receiver report shows that it did: its details are withheld from a reader who may not see the whole scene, because
  its text can name anything.
- A check that found nothing to look at says `nothing-to-check`. That is not a pass.
- A report counts as `FAIL` if any stage failed, and as `PASS` only if every report was imported and compared well.
- A receiver report counts only when the caller gives the scene digest that the file was written from. This module does
  not check that the caller is right.
- No code of any country is applied. Nothing here is a statement about safety.
- The tests use a synthetic hall. No real production has used a dossier.

## Run

```bash
SCENO_PRODUCT_PATH=<product checkout> npm test -- tests/production/handoff/handoff.test.ts
```

## Roll back

Remove `src/production/handoff`, `tests/production/handoff` and this file. Nothing else imports them.
