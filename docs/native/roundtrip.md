# From the solver to the product and back (#290)

The solver gives slides on a floor plan. The product takes operations on a scene. This page says how one becomes the other, what is checked before anybody sees an edit, and how to run all of it again.

The code is `src/spatial/alternatives/round-trip.ts`. Nothing calls it yet but tests and one script. To switch it off, remove that file: the solver, the planner and the product do not know it.

## The way

1. `askAbout` turns a scene and a brief into the question for `layout.solve`. The same input gives the same bytes, and their SHA-256 names the question.
2. `layout.solve` in Rust searches.
3. `offerOf` turns each layout into operations of the product, with the product's own `normalizeOps` and `candidateId`.
4. `rankSample` makes the list for `planner.rank` in Python. It holds only permitted edits. The project, the layouts and the solver's loss are left out.
5. The ranker answers with ids. Everything else that it says is thrown away.
6. `preview` looks the id up in the offer, works every part out again, asks `layout.confirm`, asks the product, and has the exact reference look at the scene that would come out.
7. `apply` does step 6 once more, then uses the product's `acceptProposal`. `undo` uses the product's inverse operations.

## What becomes what

| Solver | Product | Rule |
|---|---|---|
| `by: [a, b]` in the frame of an object | `move` with an absolute `position` | the step is turned by the frame's `rotation.y`: x + a·cos + b·sin, z + b·cos − a·sin. `y` stays |
| metres of the plan | metres of the scene | no factor. Without somebody who vouches for the metres the answer is `cannot-measure` |
| frame below a parent | the frame itself | the product keeps every place in the coordinates of the scene. A chain of parents is not multiplied |
| a frame that is tilted | nothing | refused (`FRAME_TILTED`) |
| a slide of something that others belong to | nothing | a person does it (`OTHERS_STAND_ON_IT`): the product does not carry children along |
| a shift of a cue | nothing | a person does it (`CUE_SHIFT_HAS_NO_OPERATION`), also when the same layout moves an object |
| layout id `alt-…` | id `cand-…` | the digest of the normalized operations. Two layouts become one edit only if the bytes of their operations are the same |
| turn of a quarter | exact | other turns are rounded to a nanometre, and the solver to a micrometre |

A preview is bound to the project, the scene, its revision and SHA-256, the commit of the product, the question, the layout, the digest of the operations, the sorted witnesses and the product's fingerprint of each object.

## The gallery

[layout-cases.v1.json](../../contracts/native-compute/layout-cases.v1.json) has a plinth on a visitor route, locked walls, a hanging lamp with a cue, and a wing that is turned by 90° and stands off the centre. The numbers were worked out by hand and are in the file.

| Case | Answer |
|---|---|
| gallery | two edits: the plinth goes to x 2.5 or x −0.5, z 2. The grid has 9 different places, as the zone is as wide as the plinth, and 4 of them are permitted, as counted by hand |
| `impossible` | proved: no place in the zone is 3 m from the lamp |
| `short-move` | proved impossible: 1.4 m are allowed, 0.6 of them to get out from under the lamp, and 0.9 m are asked |
| `route-only` | no place, but not proved: the plinth may move by more than half its width, so no part of it surely stays in the way. The answer is `grid-tried` |
| `unknown-height` | `unmeasured`: nobody said how tall the visitor is |
| `unknown-scale` | `cannot-measure` |
| `cue` | layouts exist, and all of them stay with a person |
| revision 8 | an offer for revision 7 is `STALE`. A new question gives a new offer |

More cases, each worked out by hand in `tests/native/layout-roundtrip.test.ts`:

| Case | Answer |
|---|---|
| the wing has another size, and stands in a hall turned by 30° | the same question, the same edits, the same ids |
| every length twice as large | the places are twice as far |
| the desk is free too, both have to be 2 m apart, and the plinth may only go towards it | one edit with two operations, 4.65 m in all at least. It is applied and taken back as one. Limits in another order give the same ids |
| the width or depth of the desk is not known | `unmeasured`, no edit |
| the cue waits for a person, and there is a limit for its time | `unmeasured`, no edit |
| the hall sticks out of the scene | the product refuses |

Three programs work the operations out: Rust gives the slides, and TypeScript with the product and `scripts/native-layout-roundtrip.py` each do the rest with their own arithmetic. Question, places, bytes, digests and ids are the same. The Python script also counts the permitted places in whole millimetres.

After an undo the content is the same as before, and the revision is two higher. That is how the product counts.

## What is refused

The test changes one thing at a time. None of these gets a preview: an unknown id, an edit twice, other moves, other operations, a forbidden place with ids and digests that fit it, a changed fingerprint, a missing witness, another revision, the same revision with other content, a changed lock, another project or scene, another commit of the product, changed limits, a scale or a height that is no longer known, and a rule of the product that the solver was not asked about.

A ranker that means harm (`tests/native/fixtures/hostile_ranker.py`) tries eight lies and one bad order. The bad order is accepted, because order is all that a ranker decides. Each edit in it is still permitted.

Each of the 25 checks and rules was taken out once by hand. The test failed every time.

## Run it again

It needs the built program, Python 3.13, a clone of the product and its installed packages ([product-tests.md](../product-tests.md)).

```bash
(cd native && cargo build --locked --release -p sceno-ffi)
```

```bash
SCENO_PRODUCT_PATH=<clone> SCENO_PRODUCT_MODULES=<packages> node bin/run-tests.mjs tests/native/layout-roundtrip.test.ts
```

```bash
SCENO_PRODUCT_PATH=<clone> SCENO_PRODUCT_MODULES=<packages> node bin/run.mjs scripts/native-layout-replay.ts "$PWD/native/target/release/sceno-native" /usr/local/bin/python3.13
```

The last command prints [the recorded replay](evidence/layout-roundtrip.v1.json), and the test compares the two byte for byte. `SCENO_NATIVE_PROFILE=debug` tests the debug build, and `SCENO_PRODUCT_COMMIT=<40 hex digits>` another commit of the product.

On 27 December 2026 the first 12 tests passed with the release and the debug build at the pin `0c37690`, and with the release build at the product's main `5fd3f6a`. On 28 December all 16 did, in the same three ways. The replays of both commits differ only in the name of the commit.

## Times

One warm process each, on a shared Xeon at 2.10 GHz with 4 cores. Milliseconds, p50 / p95. [All numbers](evidence/layout-roundtrip-times-2026-12-27.json).

| Step | 1 layout | 16 layouts | 128 layouts |
|---|---|---|---|
| question | 0.08 / 0.18 | 0.06 / 0.11 | 0.06 / 0.10 |
| `layout.solve`, up to 4,000 tries for each method | 18.9 / 30.4 | 18.6 / 30.0 | 20.2 / 33.5 |
| operations and ids | 0.5 / 1.0 | 1.9 / 2.8 | 10.1 / 16.6 |
| `planner.rank` | 3.8 / 5.4 | 10.0 / 13.6 | refused |
| preview with all checks | 3.1 / 5.6 | 2.7 / 3.7 | 2.8 / 3.4 |
| bytes of the solver's answer | 1,173 | 4,360 | 28,439 |
| bytes for the ranker | 2,935 | 4,718 | 18,028 |

- The first call costs more: the Rust process needs 3 to 7 ms to start and the Python one 65 to 77 ms.
- The planner takes at most 64 edits, so it refuses 128. A longer list is not cut in silence: ask the solver for 64 with `keep`.
- Each question is written to text once, encoded once and copied into one frame. Nothing is shared between the processes. Allocations were not counted.

## Limits

- The gallery is made up, and its author wrote the code too. It is a regression set, not independent evidence. An independent review is open.
- The product was tested through its own functions, on a copy in memory. Its server, its database and its screen were not used.
- The product compares overlaps with upright boxes around turned objects. In a wing turned by 37°, a slanting wall in the same group counts as overlapping with things that do not touch it, so the product refuses. Its answer counts. The exact reference would permit it.
- The solver names witnesses for routes and sight. A distance that is kept has none, so a preview can't say that the lamp decided the place.
- What a material lets through is not known here, so an object with a material counts as neither opaque nor clear.
- Permitted means: the given limits hold for the given numbers. It does not say that a place is safe, accessible or approved.
