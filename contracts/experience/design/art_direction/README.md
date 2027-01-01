# Art direction view contract

The Python `Direction` and `Setting` records describe a design revision. They
reference the product scene and existing IDs through `compile_view`. Each
`ViewPlan` carries a canonical digest of the direction and frozen product
scene, the room, shot, camera, media, variant, subjects and provenance for
each setting. The same direction can be applied to multiple scenes in its
project. Callers must supply the room, shot and variant bindings from the
approved project. Immutable scene IDs identify subjects even when their
display names are identical.

Precedence is project, space, object, shot and explicit lock. A variant wins
within an unlocked tier. Contradictory locks or equally ranked directives
return a question. Settings name a channel and a semantic role. Palette and
lighting colours name their colour space. Roughness is in thousandths and
texture scale in millimetres. Grade, scene paint and fixture colour are
separate. Typography, composition, video and sound are editable direction.
They carry no media or generated assets.

Object-scoped paint and material changes emit the existing edit-request
contract. Fixture proposals change only the registered fixture colour.
Locks cannot be lifted. The Product validator checks the resulting operations
and their inverse. The scope admits a reference for its current purpose;
missing or withdrawn material may use an explicitly authored alternative.
Provide current decisions on every preview or export.

`compare_view` consumes registered observations supplied by the caller.
It reports missing or conflicting attributes and subject identity mismatches.
Its checks are on registered metadata and provide no image or human evidence
by themselves. Camera, geometry, labels and cue changes must use other
approved workflows. Roll back by reverting the implementation commits.


## Multi-deliverable review

`art_direction.portfolio.assemble` compiles one style digest for a set of
canonical scenes and named views. A scene can contribute several rooms, time
variants and media. It contributes one frozen revision per review. Each
visual deliverable names a camera. Requests stay scoped to their scene and
view for separate Product review and compensation.

`review_deliverables` takes separately registered observations keyed by
scene and view. It reports absent frames, subject mismatches and unverified
or inconsistent settings per deliverable. A matching shot name in a different
scene cannot stand in for registered evidence. The review works on supplied
observations and separates synthetic rehearsal from measured appearance.

A view holds its exact, approved reference queries in memory for current-rights
checks. A newly withdrawn source or changed approved use withholds that view's
scene edit request and reference-bearing settings. Unaffected views stay
reviewable. Consumers can compile again to request authored fallbacks. Each
new preview or export still obtains current Product authority.

The editable `two-room.portfolio.v1.json` reuses `two-room.scene.v1.json`.
It combines stills from two west-room cameras, an east-room video direction
and sound direction, and a companion video in a separate Product scene.
The companion rehearsal starts from the same fixture with scene ID
`tideline-study`, title `Tide and Clay companion study` and revision `0`.
Run `npm test -- tests/scene/proposals/art-direction.test.ts` with the pinned
Product checkout to apply and undo the editable material and lighting plans.
Typography, film and sound settings remain authored direction.
