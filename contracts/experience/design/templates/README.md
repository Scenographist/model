# Experience template contract

A recipe contains portable authored data. `recipe.schema.json` describes its
fields. The Python `read_recipe` entry point also checks the anchor and slot
relationships, shared endpoints for route alternatives, and limits on
expansion. An anchor is a pair of integers from −10,000 to 10,000 measured in
fractions of the room half-width and half-depth. Room dimensions and object
minimums are in millimetres in x, y, z order. Turns are right-handed quarter
turns around the product's vertical axis. All anchors reference the room
directly.

Supply a calibrated rectangular `Room` bound to an authorized, complete
product scene, and a `Binding` for one instance. An object slot can reference
an existing exact box with the required semantic role or instantiate a box
from explicit dimensions. The recipe never changes the box dimensions.
The existing native layout checker verifies footprints, separation from
overlapping-height obstacles, room bounds and an authored entrance-to-exit
path. It checks the listed route alternatives in order. Unsupported obstacle
geometry or unqualified calibration yields a question. The proof covers these
interior routes with the stated width and headroom. It carries the problem,
answer and native executable digests.

The style slot reads a role from a current art-direction review in the same
room. A cue hook references a current playback cue by ID. Media selection
rechecks the exact revision and source lineage with the derive purpose,
specified transformation and attributed result. Substitution requires the
slot to be explicitly enabled by the caller and obeys the recipe's constraints.
Optional missing media retains its dimensional placeholder. A recipe contains
no private object IDs, asset originals, grants, or approvals.

The preview carries the existing scene edit request. Pass it to the Product
proposer and revalidate it against the live revision before handoff. Its
compensation batch is the undo. Save the instance only after accepting the
Product change. Use distinct instance IDs for a new copy. Supply the saved
instance to adapt a newer recipe. Preferred anchors preserve manual position
and rotation edits if the resulting fit passes. A manual edit conflicting
with a fixed anchor or turn requires a decision. Stale input, dropped
bindings, duplicate targets and cross-project reuse are refused.

## Example and replay

`benchmarks.v1.json` contains five original designs for museum, gallery,
stage, hospitality and immersive events. The gallery applies to the west
room in the [Tide and Clay scene](../art_direction/two-room.scene.v1.json).
It links the brand style and the clay reveal cue. The pinned Product tests
apply and undo the placement and material direction in sequence.
`gallery.v2.json` changes the preferred display anchor. The migration test
shows that an existing manual position survives this update.

From `ml`, run `uv run --locked --offline pytest tests/design/templates`.
Build the native release with `cargo build --locked --release` in `native`
first. From the repository root, set `SCENO_PRODUCT_PATH` to an authorized
checkout with the pinned Product Git object and run
`npm test -- tests/scene/proposals/experience-template.test.ts`.

Revert the implementation commit to roll back. Templates and instance data
use caller-owned storage. They need no schema migration in Product.


An approved style view is checked against the template's current use and
catalogue before fitting and again before release. Missing current approval
withholds the edit and instance without exposing the retired reference.
Substitution checks the complete authorized descriptor set before ranking
derivative candidates. The final pass rechecks each selected or substituted
asset and its lineage. A late withdrawal leaves a dimensional placeholder
for that slot. An unavailable required slot withholds the edit, while
unrelated authorized media remain visible in the review. Preparing a fresh
preview can consider alternative assets again.
