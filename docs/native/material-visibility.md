# Seeing through a material (#388)

`scene.sight` says for a straight line whether it is `visible`, `occluded` or `unknown`, and names every box on it. The code is `native/crates/sceno-scene/src/visibility_material.rs`; `src/scene/query/sight.ts` asks it. The sections are in [interface.md](interface.md).

Two questions stay apart:

- **What light does** comes from a statement about an object or its material.
- **Whether a body gets through** follows from the box alone (`occupies`). Gaps, sweeps, routes and `layout.solve` do not read statements and are not changed. A clear pane still stops whoever walks into it.

## Statements

The product records no property that says whether a material is clear: a material has a name, a colour, roughness and metalness. So the asker brings the statement:

| Field | |
|---|---|
| `about`, `id` | one object, or a material: then every object that has it in this revision |
| `optics` | `clear`, `opaque`, `frosted`, `reflective`, `unknown` |
| `basis` | `authored` and `measured` count. `name`, `picture` and `drawn` (opacity in the drawing) are written down and prove nothing |
| `record` | where it says so |

The program cannot check a source. Whoever writes `authored` answers for it.

Statements are part of a question about one revision and one reader. For another revision or other rights the answer is `STALE`. If only the material of an object changed, a statement about the old material no longer reaches it.

## Verdict

1. The first box that is surely opaque and surely crossed gives `occluded`, also behind clear panes and behind things that are not known. `met` ends there.
2. Otherwise, one open thing gives `unknown`.
3. Otherwise it is `visible`. That holds for this one line. It says nothing about the rest of an object.

What leaves the answer open is named in `why`:

| `why` | |
|---|---|
| `no-statement`, `weak-statements`, `contradicted` | none, none that counts, or two that count and differ |
| `not-clear` | frosted, reflective or said to be unknown |
| `grazes` | the line passes within 10 nm of the surface |
| `flat-angle` | more than 80° from square to a side it goes through. Plain glass throws back about 40 % at each side there |
| `layered` | a clear thing in or against another one. Two panes with air between them are fine |
| `end-inside` | said to be opaque, and one end of the line is in it: then its box is not its shape |
| `shape-not-known` | its box is no measurement, or sheared |
| `withheld` | its material may not be seen by this reader |

If anything was left out for the reader, `complete` is false. A confirmed opaque blocker can still establish `occluded`. Otherwise the result is `unknown`. The two `ends` are who looks and what is looked at; their own boxes hide nothing. Objects that are not shown or have no size are not on a line, as in `on-line`.

## Limits

- Boxes and straight lines only. No bending of light, tint, dirt, reflections of lamps or thickness. A round vitrine is its box.
- 80° is a choice, made on the safe side. It is no standard.
- This is no safety claim and makes nothing fit for training.

## Evidence

- `tests/visibility_material.rs`: 29,953 scenes with whole coordinates against a calculation in whole numbers that rounds nothing. Each also moved, turned, mirrored, with its objects reversed, and from the other end: ten answers per scene, all the same.
- By hand: two panes, a wall behind a pane, a wall behind something unknown, 1 nm around an edge, 79° and 81°, a camera in a case, a change of the material alone, an older revision and a cache.
- `sceno-spatial/tests/spatial.rs`: the same clear pane and clear block that a line goes through both stop a moving box.
- 60,000 damaged requests: each gets an answer or a refusal.
- `python3 scripts/native-mutants.py visibility_material.rs`: 22 changes, all noticed.
- `tests/native/sight.test.ts`: from a product scene to the answer, with the pinned product.

## Speed

Xeon 2.10 GHz, one thread, release build, 28 December 2026.

| Objects | One line p50 / p95 | Allocations and bytes per line | 100 lines, `on-line` p50 | 100 lines, `scene.sight` p50 |
|---|---|---|---|---|
| 500 | 12.9 / 31.8 µs | 53, 5.6 kB | 1.04 ms | 1.20 ms |
| 10,000 | 143 / 337 µs | 86, 9.9 kB | 9.49 ms | 12.65 ms |
| 100,000 | not measured | not measured | 167 ms | 229 ms |

The first two columns are 5,000 random lines through rows of panes, 9.7 and 17.2 boxes named per line, each asked alone. They come from a small program with a counting allocator that is not in the repository, because `unsafe` is forbidden here. The last two come from `cargo run --release --example measure_scene -- <objects>`, with one statement per object.

### Session 12 replay

On an AMD EPYC 9V74 cloud host, a single process measured 1,000 individual rays after 100 warm-ups through a grid of rotated panes. Each ray was asked of both kernels over the same fixture. Optical statements used one shared material, with a different policy for the question from the one measured in the historical table. A counting allocator in the isolated benchmark recorded allocation and reallocation calls and requested bytes during each query. The count excludes fixture setup. Process peak RSS includes fixture setup. These observations of both profiles include cloud scheduling noise.

| Build and objects | `on-line` p50 / p95 (µs) | `scene.sight` p50 / p95 (µs) | `on-line` calls / bytes per ray | `scene.sight` calls / bytes per ray | Peak RSS (KiB), old / new |
|---|---:|---:|---:|---:|---:|
| Debug, 500 | 137.06 / 728.46 | 130.70 / 634.74 | 10.18 / 389 | 7.65 / 832 | 3,004 / 2,908 |
| Debug, 10,000 | 3,499.91 / 30,738.94 | 5,242.73 / 29,591.77 | 15.71 / 680 | 12.86 / 1,202 | 10,292 / 10,288 |
| Release, 500 | 4.97 / 14.42 | 5.34 / 15.46 | 10.18 / 389 | 7.65 / 832 | 2,248 / 2,244 |
| Release, 10,000 | 64.18 / 274.01 | 78.15 / 307.49 | 15.71 / 680 | 12.86 / 1,202 | 9,504 / 9,516 |

The optical witness requested fewer allocations and more total allocated bytes per ray on this fixture. The test binary source hash was `282e0a2e2eb7caeb1a33801842e3e75a2b978ef4b8493fcfe762618505dfcbe8`, linked against the Rust crates at the optical feature revision. The tracked `measure_scene` example above reproduces the separate batch timing.


## The curriculum

The rooms of `contracts/evaluation/domain-curriculum` (#331) say "clear glass" and mean it, and say of everything else that it hides. `curriculum/glass.py` turns that into statements and asks again about every line of sight of every edit. Its generator is the author there. **In a product scene the same words would prove nothing.**

Of 5,922 edits:

| Hard rules | Label | Rules with the native answer | Edits |
|---|---|---|---|
| refused | refused | refused | 4,220 |
| allowed | allowed | allowed | 1,627 |
| refused | allowed | **allowed** | **68** |
| allowed | allowed | unknown | 4 |
| refused | refused | unknown | 3 |

- All 68 differences have one reason: fractions show nothing but clear things on the line. The hard rules were wrong, the labels right.
- In all 48 glass twins the right edit was refused and is allowed now.
- The 4: the line runs exactly along a side. The 3: the far end is inside something solid. Unknown is not allowed.
- Nothing is allowed that the labels forbid.
- Without statements, all 2,334 lines with something on them are unknown, and none is certified.
- Each of the 168 clear things on a line stops a body of 10 cm that is sent the same way.

The planner's hard rules in `data/scene.py` are not changed here, and neither are the labels. To let the planner use this answer is a decision of its own: a scene has to say what is clear first.

```sh
cd ml
SCENO_NATIVE=../native/target/release/sceno-native uv run --locked pytest tests/curriculum
uv run --locked sceno-ml glass-ledger --root .. --solver ../native/target/release/sceno-native --solver-sha256 <digest of it> --check
```

The second takes 35 s with four processes. The tests that need the program are skipped without `SCENO_NATIVE`.
