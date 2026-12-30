# Coordinates in one to five dimensions (#443)

"5D" means a version of a visit to one person, cost to a second and wind in the face to a third. Here each coordinate is a claim: one number, on one named axis, with its unit, its source and its rights. A set of claims reads one [Experience Graph](../experience-graph.md) and names entities of that graph. It holds no scene and writes nothing.

The names of the axes and the text of the questions are **provisional**. No route, flag or caller uses them yet.

## The layers

| Layer | Needs | Example |
| --- | --- | --- |
| 1D | a station on a named route, or a step of a named order | the second stop, 8.5 m along the route |
| 2D | both axes of one flat frame | a pixel of a scan, a point on a plan |
| 3D | `x`, `y` and `z` of the world or of one object | a partition in the room |
| 4D | 3D and one time: of a clock, or since an event | that partition at 12 s |
| 5D | 4D and at least one scenario variable (`experience.variant`) | the same at the quiet visit |

`place` in `frames.py` says which one some claims make up, and which of their values are still open. Between two choices of a scenario variable there is no distance.

Never part of a place: a size, an area or a count (`measure`), what people feel (`effects.sensory`), and an extra coordinate of a shape (`math.coordinate`). `bim.cost`, `bim.schedule` and `asset.quality` are known only by name. A value for one of them is refused, because it belongs to a system with its own permissions.

## Numbers, units, frames and clocks

- Numbers are text, such as `-1.25` or `127/5000`. A JSON number has already been rounded, so it is refused. `NaN` is no number.
- Values are kept in metres, square metres, degrees and seconds, and exactly. What a person wrote stays beside it: `4 ft` and `762/625`.
- Radians have no exact ratio and are rounded to 1e-12. They are the only rounding. No number may have more than 10^18 above or below the line, so beyond about 17,000 radians the answer is a refusal.
- A pixel becomes a length only through the scale of its image, and a tick a time only through the rate of its clock. A time between two ticks is refused and not rounded.
- A frame lies in its parent by quarter turns, mirrors, one scale and a shift. **Any other turn is not supported**: it would not be exact. A drawing with an unknown scale can't be carried anywhere, and a point off a flat drawing is refused.
- Rust (`native/crates/sceno-types/src/quantity.rs`) and Python give the same answers to `cases.v1.json`, which was worked out by hand.

## Known, assumed, unknown, disputed, withheld

- `assumed` has to say so, and never passes for `known`.
- `disputed` keeps each reading with its source and has no value of its own.
- `withheld` keeps only which axis of which thing it is. `view` makes that reduced set for one reader. It also hides how a drawing lies in the room, and the choices of a scenario variable, if their source is not theirs. **Ids stay readable, so an id may not say what a value is.**
- Every set carries the digest of the decision about rights that it was read under. After a change of rights an old set is refused as a whole.

The reader of the graph is stricter than the graph: where nobody has decided about a record, the place is withheld. An entity that the graph calls `unresolved` gives `unknown`, even if its position itself is sound.

## Questions and refusals

`understand` in `ask.py` knows a few closed sentences in English and French. It never picks a meaning.

| Somebody writes | Answer |
| --- | --- |
| Make it 5D | a question: another version, effects, cost, or a mathematical coordinate |
| make the room 4-D | a question: the score, an event, or a building schedule |
| Compare quiet and standard at 12 s | both versions of that variable at 12 s of the score |
| Compare quiet and standard | a question: at which moment |
| Compare quiet and standard at 12 | the same question, because 12 has no unit |
| Show 5D cost by room | a separate estimate; says whether this reader may ask for it, and gives no figure |
| 4D construction plan | a separate plan of work |
| Compare quiet and loud at 12 s | not understood, because `loud` is not a choice here |
| Don't make it 5D | not understood |

All 31 are in `prompts.v1.json`. Whoever wrote the reader wrote them too, so they show what was meant and not how well it reads other people. A sentence that is not understood can go on to the [reader of briefs](brief.md).

| Code | When |
| --- | --- |
| `UNIT_MISMATCH` | area for length, a count for a distance, another unit than the axis has |
| `SCALE_NEEDED`, `SCALE_UNKNOWN`, `SCALE_REFUSED` | pixels without a scale; a drawing nobody has scaled; a scale of nothing |
| `CLOCK_NEEDED`, `CLOCKS_APART`, `RATE_REFUSED` | ticks without a rate; a clock that waits for an event; a clock that doesn't run |
| `NOT_WHOLE` | half a tick, sample, step or person |
| `NUMBER_NOT_TEXT`, `NUMBER_REFUSED`, `NUMBER_TOO_LONG` | a JSON number; `NaN`, `1e3`, `1,2`; too many digits |
| `NOT_A_COORDINATE`, `NAMESPACE_UNKNOWN`, `AXIS_UNKNOWN` | a cost as a place; `5d` as a namespace; an axis its frame doesn't have |
| `AXIS_MISSING`, `LAYER_REFUSED` | half a point; time on a flat drawing; a scenario without a time |
| `FRAME_CYCLE`, `FRAMES_APART`, `FRAME_REFUSED`, `OFF_THE_PLANE` | frames in each other; nothing in common; two axes on one; a point beside the drawing |
| `CLAIMED_TWICE`, `STATUS_REFUSED`, `AUTHORED_DIFFERS` | two values at one time without a dispute; a value that is called unknown; `4 ft` beside another length |
| `SOURCE_MISSING`, `METHOD_MISSING`, `SPREAD_REFUSED` | no source; derived without a method; an exact estimate |
| `RIGHTS_REFUSED`, `RIGHTS_STALE`, `WITHHELD_LEAKS`, `FRAME_WITHHELD` | no permission; an old decision; a hidden fact that says too much |
| `WRONG_SCENE`, `WRONG_REVISION`, `SCHEMA_UNKNOWN` | another scene, revision, take or version |

## Files

`contracts/experience/dimensions/schema/`: the shape (`dimensions.v1.schema.json`), an example (`gallery.v1.json`), the hand-made cases, the prompts, a piece of a real graph over a synthetic scene (`graph-piece.v1.json`) and the round-trip report. The schema can't say everything. The answer of the reader in `model.py` counts.

```bash
cd ml
uv run --locked pytest tests/dimensions/schema
uv run --locked python -m scenographist_ml.dimensions.schema.report            # prints round-trip.v1.json
uv run --locked python -m scenographist_ml.dimensions.schema.report --measure
cd ../native && cargo test --locked -p sceno-types
```

Measured on a shared machine with 4 cores and Python 3.13, 29 December 2026, from JSON text to the checked set:

| Claims | Median | A second | Most memory |
| ---: | ---: | ---: | ---: |
| 100 | 3.4 ms | 29,000 | 0.3 MiB |
| 10,000 | 437 ms | 23,000 | 30 MiB |

Everything here is synthetic. No drawing, camera, room or person was measured, and how good an estimate is, is not judged here.

How a place is carried through turned drawings, surveys and cameras is in [projection.md](projection.md). What a show does at a time is in [timeline.md](timeline.md).

To take it back, revert the commit. Nothing is stored in this form and nothing calls it.
