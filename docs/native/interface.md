# The process boundary `sceno-native`

The program answers over the channel of `scenographist.native-compute/v1`: [protocol.md](../native-migration/protocol.md) has its frames, budgets, cancel and errors. It takes no arguments, opens no file and no connection. Its name is `sceno-native`, its evidence `computed`.

Each operation below is a capability with version 1. `src/native/program.ts` asks in TypeScript and `scripts/native_planner.py` in Python.

| | |
|---|---|
| Input text | `{"steps":n}`: the steps the call may take. `{}` or 0 stands for 1,000,000,000 |
| Output text | `{"steps":n}`: the steps it took |
| Buffers | the sections below, at most 32, each with one dimension |
| Size | all sections of a request together at most as many bytes as `native.describe` says |

**A section becomes a buffer** with a name for its kind and number.

| Kind | Name of section 1 | Type |
|---|---|---|
| text (UTF-8) | `text_1` | `u8` |
| bytes | `bytes_1` | `u8` |
| f64, f32, u32, u64 | `data_1` | the same |

An integer with a sign goes as the `u64` with the same bits. Any other name, a second section with the same number, or a second dimension is refused.

Until 27 December 2026 the program had frames of its own, which began with `SCENONAT`. It no longer reads them. Nothing outside this repository ever used them.

## Operations

| Number | Name | Sections in | Sections out |
|---|---|---|---|
| 1 | `native.describe` | none | 1 name and version, 2 operations, 3 version of the error codes, 4 limits: vertices, triangles, objects, bytes, results |
| 2 | `mesh.digest` | 1 positions, f64 or f32 in threes; 2 corners, u32 in threes | 1 the digest that `meshDigest` gives |
| 3 | `mesh.topology` | as `mesh.digest` | 1 the counts below |
| 4 | `mesh.solid` | as `mesh.digest` | 1 the counts below; for a solid 2 volume in m³ and a bound for its error, f64; for none 3 the reason and 4 the faces that show it, u64 |
| 5 | `scene.ask` | 10 to 23, below | 1 text, 2 ends of its parts, 3 numbers, 4 rows of answers |
| 6 | `boxes.ask` | 1 boxes, f64 × 6; 2 layers, u32; 3 questions, u32 × 4; 4 their numbers, f64 × 10 | 1 end of each answer, u32; 2 box and 1 if only touching, u32 × 2; 3 metres or time, f64 |
| 7 | `layout.solve` | 1 the question, JSON text | 1 the answer, JSON text |
| 8 | `layout.confirm` | 1 the same question; 2 `{problem, order: [{id, moves}]}`, JSON text | 1 the checked layouts in that order, JSON text |
| 9 | `glb.read` | 1 the file, bytes; 2 one u32: 0 data only, 1 with topology (if left out), 2 with solid and volume | 1 the answer, JSON text; 2 positions, f64 in threes; 3 triangles, u32 in threes |
| 13 | `scene.changes` | 10 to 22, 24 and 25 for the earlier revision, and the same numbers and 100 for the later one | 1 the answer, JSON text |
| 14 | `plan.facts` | 1 `{scene, revision, body}`, JSON text | 1 the answer, JSON text |
| 15 | `scene.sight` | 10 to 22, 24 and 25 as in `scene.ask`; 26 `{statements, lines}`, JSON text | 1 the answer, JSON text |

10 to 12 are not used here; #326 has asked for them.

The counts are 16 numbers of type u64: used vertices, edges, faces, components, boundary edges, non-manifold edges, non-manifold vertices, inconsistent edges, degenerate faces, duplicate faces, unused vertices, coincident vertices, Euler characteristic (as i64), 1 if watertight, 1 if there is a genus, genus. They mean what they mean in `src/spatial/geometry/mesh.ts`. The reasons are those of `solidDefect` there.

### `scene.ask`

`src/scene/query/native.ts` writes and reads this. A text is named by its number in one list. `0xffffffff` stands for none and `0xfffffffe` for withheld.

| Section | Type | Holds |
|---|---|---|
| 10, 11 | text, u32 | all texts in one, and the byte where each ends |
| 12 | u32 | texts: project, scene, document digest, view digest; then the same four as asked for |
| 13 | u64 | revision, revision asked for, 1 if something was left out, 1 if a parent moves its children |
| 14 | u32 × 5 | per object: id, kind, parent, material, flags (1 visible, 2 locked, 4 measured, 8 has a place, 16 has a size) |
| 15 | f64 × 12 | per object: position, rotation in degrees, scale, size |
| 16, 17 | u32 × 2, f64 × 4 | per light: object, mount; full beam angle, focus |
| 18, 19 | u32, f64 × 3 | per camera: object; width and height of the part of the sensor that its shape uses, focal length, all in mm |
| 20, 21, 22 | u32 × 4, u64, u32 | per cue: id, order, 1 if it waits, end of its targets; its tick; all targets |
| 23 | u32 × 3 | per question: kind, object or rule, second object |
| 24, 25 | u32 × 4, f64 | per rule: id, 0 for a distance between middles or 1 for a width, its objects in their order (none for the second of a width); its metres. Both may be left out: then there are no rules |

Kinds of question, from 1: world, local, relative, bounds, ancestors, children, centre distance, clear gap, relation, lit by, cues, in frame, on line, rule, rules.

An answer is a row of five u32: kind, 1 if nothing was left out, and where its numbers, names and witnesses end. Kinds: 0 refused (code and sentence), 1 transform (three rows, origin), 2 box, 3 objects, 4 metres, 5 contact (1 if overlapping), 6 relation (0 apart, 1 touching, 2 overlapping; offset), 7 lights (per name 1 if inside, and degrees or -1), 8 cues (per name the tick or -1), 9 frame (0 outside, 1 partly, 2 whole, 3 undecided; metres in front of the lens), 10 line (per name 1 if it surely crosses, and metres), 11 rules (per name 0 not kept, 1 kept or 2 unknown; metres needed; metres found or -1).

### `scene.changes`

`src/scene/query/changes.ts` writes and reads this. The contract is `sceno.model.scene-changes/v1`. The sections of each revision are those of `scene.ask` without questions. Both revisions together may have as many objects as one alone. The answer names both revisions, the digests of both documents and of both views, and says `complete`. See [scene.md](scene.md#what-changed).

### `scene.sight`

`src/scene/query/sight.ts` writes and reads this. The contract is `sceno.model.scene-sight/v1`. The answer names the revision, the digests of the document and of the view, and the SHA-256 of section 26. See [material-visibility.md](material-visibility.md).

### `boxes.ask`

`src/spatial/geometry/native-boxes.ts` writes and reads this. A question is its kind (1 overlap, 2 nearest, 3 first), its layers, a box to leave out or `0xffffffff`, and how many it wants. Its numbers are a box, a motion, and how far: metres for nearest, lengths of the motion for first. If one question is refused, all are.

### `plan.facts`

`src/spatial/routes/native.ts` writes and reads this. The contract is `sceno.native.plan-facts/v1`. `scene` is the scene of `layout.solve`, `revision` the one that the asker is looking at, and `body` a footprint or null. See [constraints.md](constraints.md#facts-about-a-plan).

### `layout.solve` and `layout.confirm`

`src/spatial/alternatives/native.ts` has the types. The question is a `Problem` of `findAlternatives`, and may add cues, `measured`, `grid` and `keep`. It is at most 16 MiB, and a field that is not known is refused. The answer has the contract `sceno.native.layouts/v1`. `problem` in it is the SHA-256 of the bytes of the question, so `layout.confirm` needs the very same text. Another revision and a scene without a scale are not refusals: the answer has the status `stale` or `cannot-measure`. See [constraints.md](constraints.md).

### `glb.read`

`src/production/receivers/native-glb.ts` has the types and reads this. The contract is `sceno.native.glb/v1`. A range in the JSON is the first point or triangle and their number. The corners of a triangle count from the first point of its own part. See [interop.md](interop.md).

### `buffers.*` and version 2

A mesh, boxes or a scene can stay in the process, so that a question does not bring it again. [buffer-reuse.md](../native-migration/buffer-reuse.md) says what a handle is bound to, and `src/native/buffer-session.ts` is what uses this. These four have version 1. All of them need a project; all but `buffers.held` and `buffers.withdraw` belong to one scene.

| Name | Input text | Sections in | Output text |
|---|---|---|---|
| `buffers.hold` | `{"capabilities":[...],"epoch":n,"kind":"mesh","purpose":"...","steps":n}`, capabilities sorted, kind `mesh`, `boxes` or `scene` | those of version 1 without the questions | `handle`, `digest`, `steps`, and `bytes`, which is null if it was there already |
| `buffers.release` | `{"handle":"..."}` | none | `released`: 0 or 1 |
| `buffers.withdraw` | `{"epoch":n}` | none | `released`: how many |
| `buffers.held` | `{}` | none | `things` and `bytes` of this project, `mostBytes` of the process |

`mesh.solid`, `mesh.topology`, `boxes.ask` and `scene.ask` have a version 2. Its input text is `{"digest":"...","epoch":n,"handle":"...","purpose":"...","steps":n}`, its sections are only those of the questions, and its answer is that of version 1. A handle that does not fit in any way is refused with `BUFFER_NOT_HELD`.

## Refusal

The answer has the status `refused`, one of these codes and a sentence for people. `WORK_BUDGET` and `OUT_OF_MEMORY` have the status `failed`, `CANCELLED` has `cancelled`. The channel adds codes of its own, such as `DEADLINE_EXCEEDED`.

| Code | When |
|---|---|
| `NON_FINITE` | NaN or an infinity |
| `MALFORMED_INPUT` | the input contradicts itself or its description |
| `OUT_OF_BOUNDS` | a coordinate beyond ±10,000 m |
| `UNIT_MISMATCH` | units that do not fit together |
| `UNSUPPORTED_VERSION` | a scene, question or file of another version |
| `UNSUPPORTED` | understood, and not something this program does |
| `LIMIT_EXCEEDED` | more items or bytes than allowed |
| `WORK_BUDGET` | the steps ran out before there was an answer |
| `CANCELLED` | the caller cancelled |
| `OUT_OF_MEMORY` | the system gave no memory |
| `STALE` | asked about another revision |
| `BUFFER_NOT_HELD` | a handle that does not fit the one who asks, the scene, the purpose, the content or the epoch, or that ended |
| `NOT_FOUND` | not there, or not visible to the one who asks; the two are never told apart |
| `WITHHELD` | the answer depends on something that the one who asks may not see |

## Run the tests that need the program

The normal check skips them. Some also need the product; `docs/product-tests.md` says how to get it, and `SCENO_PRODUCT_PATH` and `SCENO_PRODUCT_MODULES` name it.

```bash
(cd native && cargo build --release --locked) && node bin/run-tests.mjs tests/native/*.test.ts
```
