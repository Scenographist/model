# The native scene (#224)

`sceno-scene` holds one revision of a scene as one reader may see it, and answers questions about it in batches. It reads only. The product's document stays the only scene format that can be edited.

```
product document → src/scene/graph (#20) → view of one reader (#25) → src/scene/query/native.ts → sceno-native
```

`nativeScene(view, questions)` writes the columns, `readAnswers` reads the answers. The columns are in [interface.md](interface.md), operation 5.

## What it holds

| | |
|---|---|
| Object | stable id, parent, kind, position, rotation, scale, size, material, visible, locked, whether its box is a measurement |
| Light | object, mount, beam angle, focus |
| Camera | object, sensor, focal length |
| Cue | id, order, time or "waits", the things its tracks change |
| Rule | id, a least distance between two middles or a least width, its objects, metres |
| Scene | project, scene, revision, digest of the document, digest of the reader's view, whether something was left out |

Metres, degrees, Y up, right-handed. In a product scene every position is a world position: **a parent does not move its children**. The crate also knows the other rule, that of glTF, because #231 needs it.

## Questions

| Question | Answer |
|---|---|
| `world`, `local`, `relative` | a transform: in the world, from the parent, from another object |
| `bounds` | a box along the world's axes that contains the object |
| `ancestors`, `children` | ids |
| `centre-distance`, `clear-gap` | metres; for boxes that touch or overlap, which of the two |
| `relation` | how the boxes along the axes stand to each other, and the offset. Boxes that are apart or overlap by less than the rounding of their sides touch |
| `lit-by` | lights with its middle in their beam, or too close to the edge to say |
| `cues` | the cues that change it, with their tick if it is known |
| `in-frame` | whether a box is wholly, partly or not in the frame of a camera, or too close to its edge to say; metres in front of the lens |
| `on-line` | the shown boxes that the line between two middles meets, nearest first, with metres |
| `rule`, `rules` | the rule of a name, or all rules that name an object: kept, not kept or unknown, metres needed and found |

**A rule is a record of the scene.** The two kinds are those of the product's `shared/authoring-constraints.ts`, with its tolerance of 1e-7 m. Nothing here speaks about codes, safety or access. The product refuses to store a scene that breaks one of its own rules, or whose rule names an object that is gone. So in a stored revision every rule is kept, and `rule` gives the distance it is kept by. The other two answers are for a proposal, before it is stored. If a reader may not see an object of a rule, the view leaves out the rule.

Every answer names its witnesses: the objects whose records it rests on. Objects are sorted by id, compared byte by byte, so the same scene gives the same bytes in any order of input.

**`on-line` is evidence about sight and not a verdict.** A box that is not listed is surely not on that line. A listed box can be larger than the thing in it, and one line says nothing about the rest of an object. So "nothing on the line" is not "wholly seen", and a listed box is not "hidden". A box that is only drawn, or passed within 10 nm, is `undecided`. Hidden objects are left out, because nobody draws them. Whether visitors see something is asked with points and room outlines in #24 and #230, and whether light goes through a box in [material-visibility.md](material-visibility.md).

`clear-gap` also works for turned boxes, which the TypeScript query refuses. It measures boxes and not the shapes in them.

Names in the answers are counted before they are copied. A batch whose answers hold more names or bytes than the limits is refused as a whole. So a small request cannot fill the memory.

## Who may see what

- The view is filtered in TypeScript, before anything is written. The native program never receives a hidden id.
- An object that is hidden and one that does not exist give the same answer, `NOT_FOUND`.
- Where a visible thing refers to a hidden one, the answer is `WITHHELD` and never "there is none".
- `complete: false` says that something was left out for this reader.
- A request names the project, the scene, the revision, the document's digest and the view's digest. If one of them is another, nothing is answered: `NOT_FOUND` for another project or scene, `STALE` for the rest. Changed rights change the view's digest.
- `SceneCache` finds a scene only by all of these.

The program trusts its caller for the view. It cannot check rights itself, so no untrusted caller may reach it.

## What changed

`scene.changes` compares two revisions of one scene, both as the same reader may see them. It answers with facts only. It cannot turn one revision into the other, and it does not know who changed something or why: edits stay with the product's `SceneBatch`.

| Thing | Parts that are compared |
|---|---|
| object | parent, kind, position, rotation, scale, size, material, visible, locked, measured; `carried` if only something above it moved |
| light | mounted-on, beam, focus |
| camera | sensor, focal-length |
| cue | order, start, targets (in any order) |
| rule | kind, objects, metres |

Each change gives the id of the thing, the parts that differ, and with them:

- `movedM`: metres between its two places in the world. For a light, between the two points it aims at.
- `turnedDeg`: the one turn from the old orientation to the new one, 0 to 180. Two ways to write the same orientation are 0 degrees apart, and `rotation` is named all the same, because the record is another. The error is below 1e-5 degrees close to 180 and much smaller elsewhere.
- `before` and `after`: its box in the world, in metres. `ticks`: how much later a cue starts.
- `children`, `cues`, `rules`: what refers to the object in the later revision. The product tidies up after a removal, so after one these are normally empty.

What a reader may not see:

- If the later view leaves something out, a thing that is missing there is `unseen`, never `removed`. The same holds for `added`. So a thing that was deleted and one that was hidden give the same answer.
- If a reference is withheld in one of the two, that part is in `unknown`, and nothing says whether it changed.
- What happened to a hidden thing shows nowhere, but `complete` is `false`.

Refused: another revision, document or view than was asked for (`STALE`), another project or scene (`NOT_FOUND`), the later revision first, and two documents that claim one revision (`MALFORMED_INPUT`).

`src/scene/graph/history.ts` compares whole graphs for callers that may see all of it. In `tests/native/changes.test.ts` both find the same changes after 60 random sets of edits. The numbers are checked against cases worked out by hand.

## Refused before anything is computed

Loops and missing parents, rules without a length or with one object twice, two things with one id, numbers that are not finite, coordinates beyond 10 km, scales of zero, negative sizes, more than the allowed objects. 100,000 objects under each other need no deep stack.

## Evidence

- 500 chains of quarter turns and whole scales, negative ones too, against `i64` arithmetic.
- 60,000 pairs of boxes, plates, rods and points, turned at will. Every gap comes with two points and is proven: the planes through them, square to the line between them, keep the boxes apart. An overlap is shown by a common point.
- `in-frame` against the TypeScript query, which defines it: 51 objects before, around and behind a camera, with four lenses and shapes of frame. And 4,000 random boxes with 60 points in each.
- `on-line`: 20,000 turned boxes, up to 5 km away, against the nearest point of the box to the line, found by cutting the line in three again and again.
- Against the TypeScript scene query: distances, gaps, hierarchy, light and frames for every pair of a synthetic exhibition. Boxes of every golden scene of #23 against corners worked out in the test.
- Rules: kept, broken and without their object, against numbers by hand and the product's own function.
- `scripts/native-mutants.py`: 55 changes to this crate and to the gap between turned boxes, all noticed.
- 60,000 damaged requests: each gets an answer or a refusal.

## Speed

Xeon 2.80 GHz, one thread. `cargo run --release --example measure_scene -- <objects>` and `node bin/run.mjs scripts/native-scene-benchmark.ts`.

| Objects | Build p50 / p95 | 100,000 gaps p50 / p95 | Peak memory |
|---|---|---|---|
| 500 | 0.2 / 0.3 ms | 229 / 238 ms | 47 MB |
| 10,000 | 4.5 / 5.8 ms | 345 / 362 ms | 54 MB |
| 100,000 | 59.1 / 64.7 ms | 545 / 558 ms | 121 MB |
| 200,000 | 125.3 / 149.7 ms | 621 / 843 ms | 196 MB |

The peak includes the questions and answers of the measurement.

`on-line` looks at every object: 10 µs a line for 500 objects, 0.12 ms for 10,000, 1.5 ms for 100,000 (p50, Xeon 2.10 GHz, 27 December). For many lines through many objects, ask `sceno-spatial` first.

**The product allows 500 objects in a scene.** At that size nobody needs Rust for speed:

| 500 objects | p50 | p95 |
|---|---|---|
| TypeScript query, one gap | 57 ms | 82 ms |
| Native, 500 gaps with columns, a new process and reading back | 18.6 ms | 22 ms |
| of which writing the columns | 10.2 ms | 15.9 ms |

Two revisions of these 500 objects, 50 of them moved, 21 runs with a new process each (Xeon 2.10 GHz, 28 December): 23.7 ms p50 and 29 ms p95, of which writing the columns is 13.2 ms. 127 kB go in and 24 kB come out. `compareGraphs` needs 59 ms, and compares more than these five kinds of things.

The reference is slow for another reason: `openSceneQuery` checks the whole graph and its freshness again for every question. Its arithmetic takes microseconds. The use of the native scene is batches, turned boxes and one tested source of facts for the other native crates.

## Limits

- **Units.** The columns are metres and degrees by contract and carry no unit. The product stores nothing else: `units` in its settings says only how lengths are shown. Files with other units are turned into metres before, in #231, and a file whose unit is not known is refused there.
- A camera whose shape cannot be read has no frame, and `in-frame` refuses. A thing without a size has no box, and `bounds` refuses. Nothing is filled in.
- Boxes only. Meshes inside them are the subject of #221 and #223.
- Zones, routes and stops are not in it. They are in the route plan: `plan.facts` says what is known about rooms, doors and drawn routes ([constraints.md](constraints.md#facts-about-a-plan)).
- `scene.changes` sees only what is in the native scene. Changed names, zones, routes, tracks and references are found by `compareGraphs`.
- Light has no strength, and nothing in its way is looked for.
- Until #222 is merged, it speaks the provisional frames of [interface.md](interface.md).
