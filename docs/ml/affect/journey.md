# Authored emotional journeys

The [#544](https://github.com/Scenographist/model/issues/544) journey layer gives the gallery and creative assistant an editable authored view of the existing Experience Graph. A journey addresses one frozen Product take, dimensional projection, normalized score, evidence policy and rehearsal wall clock. It records intended experiences and their design context. The data makes no claims about anyone's feelings. [Affect programme #539](https://github.com/Scenographist/model/issues/539)

## Bind and read a journey

`bind_journey` consumes the closed [journey contract](../../../contracts/experience/affect/journey/journey.v1.schema.json) and a trusted `Context`. The caller supplies the authorized graph, Dimensions, normalized Timeline, wall clock and rehearsal horizon, and the route-to-frame registrations. It also supplies an authority callback for the exact revision and canonical journey digest, and a resolver for authorized #541 authored targets. Each target must match its linked route, station, room, interval, scenario, modality, frozen take and policy. A missing target remains explicit. A target that was available during binding is rechecked before a view, comparison, or edit is released.

Paths carry ordered entries, anticipation, thresholds, reveals, exploration, dwell, climax or quiet, transitions, reflection, and exits. Every beat refers to an existing stop and zone and can link existing scene objects. Branches refer to authored decisions and continuations in a common room. They cannot cycle. Access alternatives describe an authored route or presentation option. A missing essential beat is unresolved for that path. The story editor can retain mixed intentions, weights, priorities, and rationale. Different numeric goals for the same construct and scale are visible as author conflicts. [Authored affect schema](schema.md)

| Layer | What the adapter reads |
| --- | --- |
| 1D | The existing route and ordered stops. Optional metric station claims name an authorized route frame. Two existing station claims can bound a route segment. The journey checks order and route bounds. |
| 2D | The Product zone reference and registered plan claims. The overlay supplies no polygon or new point. |
| 3D | Registered world claims and scene object references. When exact route, plan and world claims are present, the existing projection functions check that they agree. Missing or withheld coordinates are explicit. |
| 4D | Existing score, exact timeline cues and track targets. Light, audio, video and interaction links use half-open authored windows and can overlap. |
| 5D | Authored scenario choices checked against the existing dimensional variants. The comparison shows changed routes, beat content, timing, access alternatives, and unresolved essential beats. |

## Gallery and creative assistant functions

- `view(bound, path_id, scenario_id, at=wall_tick)` returns authored beats, active cue windows and available continuations. It exposes the existing station, zone, clock, and scenario identities for linked views and future evidence lookups. A window includes its start and excludes its end.
- `rehearsal(bound, path_id, scenario_id, recording)` uses the existing Dimensions `Recording` and consumes only emitted occurrences from the bound score. Chased cues and cues outside the authored window leave that window unresolved when essential. A cue mark carries both wall and score ticks. The recording stays with the trusted caller. The report carries no event or participant identifier.
- `compare_paths(bound, before, after)` aligns essential beats by their intentional ID and other beats by authored ID. It compares design differences without generating an affect score. An optional `compare_dimensions` provider calls the existing #446 comparison at a nominated score tick. The adapter verifies its axis and tick and reports the changed dimensional targets. The #446 module is available on its integration branch and tested there. The authored comparison works with current Model main. [#446 implementation](https://github.com/Scenographist/model/pull/536)
- `cue_review(bound, report_bytes, scope, authorize=…)` consumes the existing complete cue report. Both full `cue_proposals.check` and draft #554's `Incremental.evaluate(…).report` produce that format. The caller authorizes the exact report digest and normalized cue snapshot under the current frozen journey. The adapter returns the verdict and finding codes and has no path to a device or Product write. [#396 implementation](https://github.com/Scenographist/model/pull/554)
- `preview_edit` validates a whole editable replacement against the exact current overlay digest. `undo` revalidates the inverse against the same source and current rights. A retimed or otherwise edited Product take needs a new explicitly bound overlay. The functions return proposal data for the existing Studio preview and undo flow. [Preview and undo work](https://github.com/Scenographist/model/issues/472)

The journey input is capped at 192 KiB, 12 paths, 64 beats per path, and 16 cues or targets per beat. Rehearsal is bounded by the scoped wall horizon and capped at 4,096 supplied events. Graph identity, source rights, dimensions and take identity are checked before the view is served. Refusals include `JOURNEY_REVISION` for a changed source, `JOURNEY_REFERENCE` for missing or unauthorized graph links, `JOURNEY_COORDINATE` and `JOURNEY_TIME` for invalid spatial or temporal coordinates, `JOURNEY_BRANCH` and `JOURNEY_SCENARIO` for invalid authored alternatives, and `JOURNEY_EDIT` for a mismatched preview or inverse.

## Reproduce the original exhibition

The [Cloud Archive inputs](../../../contracts/experience/affect/journey/exhibition.v1.json) are two frozen snapshots generated with the pinned Product schema and existing graph projector. The three routes have eight stable visits each. The main presentation, quiet/captions alternative, step-free/non-headset alternative and authored crowding scenario use two rooms. Independent controls check route metres, plan and world coordinates, overlapping audio, light, video and entry cues, retiming at an exclusive boundary, and undo parity. The fixture light fires at six seconds in the first take and seven seconds in the second. Its essential window ends at seven seconds, so the second rehearsal reports unresolved. [Example editable journeys](../../../contracts/experience/affect/journey/example.v1.json)

```sh
cd ml
uv run --locked ruff check .
uv run --locked ruff format --check .
uv run --locked mypy
uv run --locked pytest --import-mode=importlib tests/affect/journey tests/affect/schema tests/dimensions
uv run --locked python -m tests.affect.journey.benchmark
```

Generate the frozen snapshot fixture from an offline checkout with the pin available as Git objects and Product's lock-verified modules. From the repository root, set `SCENO_PRODUCT_PATH` and `SCENO_PRODUCT_MODULES` and run `node bin/run.mjs ml/tests/affect/journey/project-exhibition.mjs`. The upstream contract tests run when the #396 and #446 modules are present in an isolated integration checkout. The main-branch suite exercises the same cue report through the full verifier.

The examples and author evidence are original and synthetic. Actual accessibility, geometry safety, sensory calibration, delivery on a physical system, and independent human review are outside the fixture evidence. The layer has no data migration or Product persistence. Revert the journey PR to remove the overlay, contract, fixtures and tests.
