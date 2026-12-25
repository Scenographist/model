# Second revision, four industries (#33)

One change is followed from a frozen take A to a synthetic take B, into the files of four industries, and back.
Everything here is a rehearsal on a made-up theatre. Nothing is published, no application is started and no real design is used.

## Steps

1. `freeze(scene)` makes take A. Its digest covers the whole scene, and a take that no longer matches is refused.
2. `applyChange(a, change, guarded)` takes **one** approved change of one field and makes take B. It refuses a protected field, an approval for another take, and any second difference.
3. `assessTake(...)` refuses a take B with a change that nobody approved. It writes four reports, each from its own evidence, and one packet.
4. `previewReturn(sent, current, returned)` compares a returned deliverable with the take that was sent **and** with the design as it is now.
5. `applyReturn(...)` takes only the approved fields that nobody else changed. The result is a new take, with what is needed to undo it.

## What each report covers

| Industry | Checks on the design | File and application |
|---|---|---|
| Games | overlap, a way through for a stated body | GLB, Godot 4.7.2 |
| Film | subject in frame and in sight, cuts in whole frames with no gap | USD, Blender 5.3.1 |
| Stage | lights and focus inside the room, shared channels, cues in a rehearsal of this take | MVR and its GDTF file, BlenderDMX 2.3.2 |
| Architecture | openings through their walls, surveyed points within 1 mm | IFC with void relations; **no application is approved** |

A check is run again only if something that it reads has changed. Otherwise A's result is kept and marked so.

## Decisions

| | When |
|---|---|
| reject | a check fails, a mandatory field was lost, rights were revoked, expired or do not cover the use, or a reviewer said no |
| hold | something is not known: no rights record, no application run, no rehearsal, no reviewer, an unexplained difference |
| accept | every part passed for itself |

No part can stand in for another. A packet built from synthetic evidence is never accepted, whatever its reports say.
The packet names the purpose, the reviewer roles, what is unresolved and which evidence is needed next.

## Returns

| Sent | Now | Returned | Result |
|---|---|---|---|
| x | x | y | ready |
| x | y | y | unchanged |
| x | y | x | keep the design |
| x | y | z | **conflict**: a person decides |

A lost, repeated or unknown id, an omission or a deletion is on hold. A new asset, an unusable value or a protected field is rejected.
Applying is refused if the design or the file changed after approval, if the return does not name its application, or if a check that passed would no longer pass.

## Measured, synthetic

- **False acceptance: 0 of 22.** Each fault was put alone into an otherwise complete case. Each reached only the industries that it concerns. These faults were written by the author of the checks, so this is not a rate for unseen faults.
- **Review effort: 3 of 9 checks** need a new look after the crate moves; six are kept from A. This counts checks. Nobody's time was measured.

## Product at `0c376906`

- GLB, MVR and IFC files that the product writes for take B carry take B. Files of A passed off as B are caught in the GLB, 0.5 m out of place; the MVR and IFC files do not hold the crate and are the same.
- Without a site datum the known IFC opening fault appears again, and rejects architecture alone.
- The product's `compareExternalReturn` and this comparison agree on ready, unchanged, keep and conflict.

```bash
npm test -- tests/production/journey/journey.test.ts
```

```bash
SCENO_PRODUCT_PATH=../scenographist SCENO_PRODUCT_MODULES=.scratch/product-modules npm test -- tests/production/journey/product.test.ts
```

Observed: 11 and 4 tests, all pass.

## Limits

- The scene, rights, cut and rehearsal shapes are stand-ins until #20, #26, #30 and #32 are merged. Render comparison (#22) is not part of the reports.
- No receiving application was run. "Accept" in the tests uses hand-made records to show the path; it is no evidence about Godot, Blender or BlenderDMX.
- Reviewers in the tests are stand-ins. No professional has looked at this.
- One wall along x, and pinhole cameras. A leaning box leaves the plan checks not run.
- Asset digests are recorded. The bytes of real assets are never opened.

## Roll back

Revert the commit. Only `src/production/journey`, its tests and this page change.
