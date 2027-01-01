# Architectural layout studies (#453)

`scenographist_ml.design.layouts.programme` describes a measured shell, dimensioned blocks, openings, routes, sightlines, hard adjacencies and soft placement preferences. All input lengths are whole millimetres. Stable authored IDs, existing locks and the source revision travel with the study. The generator is offline and uses no model weights.

`study` tries a seeded, bounded catalogue of placement cells. A separate exact orthogonal oracle checks bounds, locks, clearance, overlap, requested adjacencies and 3D sight segments. Each surviving layout goes through the existing `layout.solve` and `layout.confirm` operations at the submitted placement. Candidates the worker cannot confirm stay unavailable. The search keeps one option per spatial adjacency graph and sorts by requested placement loss, movement and stable digests. A translated copy has the same adjacency graph. A mirrored shell is checked anew against mirrored constraints.

The current scope covers rectangular single-level shells with two rectangular rooms and a shared divider. Native confirmation checks enumerated placements in the existing scene protocol. The separate oracle checks each opening's clear width and height because the native floor portal carries only its jambs. An exhausted catalogue supplies witnesses from rejected candidates. Infeasibility is reserved for a measured fixed obstruction such as a required route through a 600 mm opening for an 850 mm body. Missing opening dimensions leave the route undecided. Venue, structural, rigging and accessibility reviews remain human decisions.

## Handoff for S19

[example-studies.v1.json](example-studies.v1.json) contains the four synthetic programmes and their studied options. Each option has a dimensioned plan, a divider section, an exact rectangular 3D blockout, camera or audience viewpoints, and a dry-run pair of product `move` operations and inverses. Plan coordinates are millimetres from the near left corner. Product positions are metres in its centred coordinate system. Apply product normalization, bind the candidate and targets to the actual product revision and authorization, and obtain product review before any product write. Take the inverse returned by the product when an approved edit is applied. These synthetic studies contain no admission or permission to write.

The gallery, black-box stage, film set and exhibition stand each have three valid layout graphs on the authored catalogue. Tests exhaust the finite fixture catalogue separately, check the forced single solution, reproduce fixed width and height conflicts, preserve a locked object, check missing dimensions, compare mirrored graph sets and reject a strongly preferred placement that blocks a required route. The pinned product previewed and reversed 12 changed candidates and refused their 12 stale versions. Geometry and untouched fields matched exactly. [Product replay](product-replay.v1.json) [Native answers](native-witnesses.v1.json)

A matched [#233 replay](baseline-comparison.v1.json) gave its existing `wishes/2` planner the same three native-confirmed candidates for each programme and the same position targets expressed as distances to reference markers. Each catalogue used at most 16 placement probes. Both rankings chose the same first option on all four programmes and each first option reached both targets. The #233 baseline applies its own distance and movement weights after candidate generation. This compares ranking on a common legal set and leaves learned ranking and other architectural wishes for separate evaluation.

## Reproduce

```sh
(cd native && cargo build --locked --release -p sceno-ffi)
(cd ml && uv sync --locked)
(cd ml && SCENO_NATIVE="$PWD/../native/target/release/sceno-native" uv run --locked pytest tests/design/layouts)
(cd ml && uv run --locked python -m tests.design.layouts.measure --program ../native/target/release/sceno-native) > /tmp/scene-layout-studies.json
node bin/run.mjs scripts/architecture-layout-replay.ts /tmp/scene-layout-studies.json
(cd ml && uv run --locked python -m tests.design.layouts.compare --program ../native/target/release/sceno-native)
```

Run the product script with `SCENO_PRODUCT_PATH` and `SCENO_PRODUCT_MODULES` for the supported pin, `0c3769060f444938eb1e9a7a3e7d8a85b444665f`. The test suite also has a recorded-native mode for runners without the binary. The recorded mode compares the recorded native responses for exactly the same questions and is separate from the live verification.

## Timing and limits

Twenty seeded gallery studies at each size, cap 16. The timed path includes confirmation by a fresh native process. The shared CPU host was AMD EPYC 9V74, Python 3.13, Node 22.18.0 and Rust 1.97.0. Other validation suites ran concurrently. All runs returned three layout graphs. Child memory is the maximum reported by the OS across worker startups and can include inherited pages.

| Blocks | First confirmation p50 / p95 | Whole study p50 / p95 | Parent peak | Largest reported child peak |
|---:|---:|---:|---:|---:|
| 4 | 46.90 / 73.43 ms | 428.82 / 528.54 ms | 28,064 KiB | 28,064 KiB |
| 16 | 49.30 / 79.30 ms | 460.00 / 647.22 ms | 28,196 KiB | 28,196 KiB |
| 64 | 82.07 / 99.94 ms | 671.85 / 778.24 ms | 28,700 KiB | 28,700 KiB |

The timing worker came from `91258d963e884ae5ed9e6bb8f06328c527a7667f` and had SHA-256 `aca6ca6e8c8c80e1aa1aaf7fde256bdeaba6a424ac421d866439c6087f2f36f4`. The [measurement receipt](measurements.v1.json) records programme digests and seeds. Broader architectural programmes, geometry imports and asset-aware proposals await compatible reviewed inputs. The operating surface here is original, measured synthetic shells.

To roll back, remove the layout-study package, replay script and fixtures. The existing native solver contract and product operation schema are reused directly.

## Surveyed venue handoff

The layout study can bind to the existing venue proposal reviewed in [#553](https://github.com/Scenographist/model/pull/553) and [#632](https://github.com/Scenographist/model/pull/632). The caller supplies the currently admitted proposal digest, source revision, Product scene revision and a live scope check. The design subset expects two measured coplanar rectangles with a shared orthogonal divider and an explicit map from surveyed doors to its fixed authored openings. Geometry is checked in whole millimetres. The binding returns the site-space origin so the caller can verify the centred Product layout frame before preview. Other contours or floor offsets require a separately qualified layout path. Current plans use nominal surveyed wall footprints subject to the supplied maximum wall error. Clearances carry conservative lower and upper bounds.

A route is confirmable when its required dimensions clear the surveyed lower bounds. If a requirement exceeds a surveyed upper bound, its witness identifies the fixed opening or ceiling and the dimensions. Missing, disputed or borderline readings stay undecided. Independently measured section intervals survive conversion to millimetres. Rooms must share an exact floor datum so that both clear-height intervals describe the same plane. Functional zones can constrain an object's full envelope. The exact geometric oracle checks zoning, circulation and visibility before native confirmation.

By default, every authored route must pass. To require any one of a set of routes, give the programme a `RouteChoice` with its own ID and at least two route IDs. A route can belong to one choice. The study considers the authored order, binds one confirmed route per choice to each accepted option and includes all ungrouped routes. An undecided member can keep a choice open if the known alternatives fail. A fixed geometric proof that no choice is feasible requires a fixed obstruction for every member.

Each bounded result records the catalogue size, visited count, geometry checks passed, native confirmations, unvisited count and rejection counts by rule. A choice can require more than one native solve for the same placement. The existing cap also bounds native solves for such studies. Their coverage includes the number of native trials and the number of placements where the remaining route combinations exceeded that budget. Exhaustion, native rejection and proved fixed obstruction carry distinct witnesses. Accepted options include the selected route IDs for the choices, the native question and confirmation digests, and reversible Product operations. The blocked-primary gallery fixture has eight independently enumerated placements and three distinct confirmed layout graphs.

Rehearse the optional integration with the venue producer from #632 present in the checkout:

```sh
cd ml
uv run --locked python -m tests.design.layouts.venue_replay --program ../native/target/release/sceno-native
```

The two-room fixture is original and synthetic. The historical benchmark and example files above retain their source receipts. The recorded native answers were refreshed on current main. Advisory spatial checks require qualified evidence for real venues, construction and accessibility decisions.
