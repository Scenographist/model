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

## Reopening an observed package

Each observed route needs the manifest digest from the caller's frozen export record and the manifest and files from a separate reopen. The manifest identifies the take, format and writer. The route checks the complete entry list, exact byte counts and each SHA-256 before scoring. A mislabeled or partial package fails its own route. A missing manifest or unavailable package leaves the route on hold. Each parser, application and return record must name that same input manifest. The model checks these links and the supplied bytes. Product still owns the original record and a receiving application or professional supplies its own evidence.

The contract reads already unpacked bytes. It neither extracts archives nor resolves paths. It uses the format reader's own checks for geometry, authored dependencies and semantic losses. The existing synthetic rehearsal can run without an observed export record and can also exercise the package check with explicit test inputs.

## Returns

| Sent | Now | Returned | Result |
|---|---|---|---|
| x | x | y | ready |
| x | y | y | unchanged |
| x | y | x | keep the design |
| x | y | z | **conflict**: a person decides |

A lost, repeated or unknown id, an omission or a deletion is on hold. A new asset, an unusable value or a protected field is rejected.
Applying is refused if the design or the file changed after approval, if the return does not name its application, or if a check that passed would no longer pass.

## The whole rehearsal, in one record

`rehearseHandoff(...)` in `src/production/journey/rehearse.ts` goes through everything once for the second revision:

| Part | What is done | Issue |
|---|---|---|
| Pictures | Take A and take B are drawn with Blender Cycles on the CPU through the film camera, B twice. The crate has to look different, and nothing else but the floor under it. | #26 |
| Cues | The take's cues are replayed, replayed again, stopped exactly on every cue and continued, and cancelled one by one. The packet judges this replay and no typed list. | #30 |
| Numbers | The light on three floor points, read from the picture, against E = I·cosθ / r². A spring at h, h/2 and h/4. Claims and tolerances are fixed before anything is drawn. | #31 |
| Reports | The four reports above, on the files for take B. | #33 |

Each profile then gets **two answers that never mix**:

- `technical`: passed, failed or incomplete. It covers only what this computer checked.
- A run of an application that failed is a technical failure. Only a run that nobody made waits for a person.
- `professional`: always `blocked`, with the list of what is needed. No input can change it, also not a made-up approval.

Result with the product's own files at `0c376906`, in [evidence/handoff-rehearsal.json](evidence/handoff-rehearsal.json):

| Profile | Technical | Why | Professional |
|---|---|---|---|
| Games | incomplete | The GLB also holds the door, the camera, the lights and their bar. The take does not say that a game expects them. | blocked: Godot run, level designer |
| Film | incomplete | The product writes no USD here. | blocked: Blender run on a USD, director of photography |
| Stage | passed | | blocked: BlenderDMX run, lighting designer |
| Architecture | incomplete | The IFC also holds five elements that are not in the take. | blocked: no application is approved, BIM coordinator |

With complete hand-made files all four pass technically, and all four stay blocked professionally.
The light on the floor is within 0.004% of the formula; 1% was allowed. Two runs give the same record, digest included.

The take does not say how bright a light is or what colour a wall has. Those values are assumed, and they are in the record as `look`.
Lights shine evenly in all directions here, so this is no photometric plan of a real spot.

```bash
SCENO_BPY_PYTHON=<python with bpy 5.3.1> npm test -- tests/production/journey/rehearse.test.ts
```

## Measured, synthetic

- **False acceptance: 0 of 25.** Each fault was put alone into an otherwise complete case. Each reached only the industries that it concerns. These faults were written by the author of the checks, so this is not a rate for unseen faults.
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

Observed: 11 and 5 tests, all pass, and 8 for the whole rehearsal.

## Limits

- The scene, rights and cut shapes are stand-ins. The four reports do not read the pictures; the whole rehearsal does.
- No receiving application was run. "Accept" in the tests uses hand-made records to show the path; it is no evidence about Godot, Blender or BlenderDMX.
- Reviewers in the tests are stand-ins. No professional has looked at this.
- One wall along x, and pinhole cameras. A leaning box leaves the plan checks not run.
- Asset digests are recorded. The bytes of real assets are never opened.

## Roll back

Revert the commit. Only `src/production/journey`, its tests and this page change.
