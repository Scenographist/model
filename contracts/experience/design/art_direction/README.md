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
