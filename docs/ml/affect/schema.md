# Affect measurement contracts v1

[#541](https://github.com/Scenographist/model/issues/541) provides the authored intention, observation, hypothesis, visitor rating and aggregate estimate types for [#539](https://github.com/Scenographist/model/issues/539). The Python entry point is `scenographist_ml.affect.schema`. The [wire schema](../../../contracts/experience/affect/schema/affect.v1.schema.json) and [round-trip cases](../../../contracts/experience/affect/schema/cases.v1.json) are versioned together.

## Identity and authorization

`read_exposure` parses the shape of an `ExposureContext`. `bind_exposure` checks a caller-selected exposure against a trusted graph, a `Dimensions` projection, an authenticated project and the end of the presentation's named clock. Build the selection from the authorized product, playback and presentation state. The graph and dimensional projection must already have been authorized under the current policy. An incoming rating does not choose its own binding.

The binding checks the project and scene, exact revision, frozen take ID and snapshot digest, canonical Experience Graph digest, policy digest, and route → stop → zone links. Graph identities are product-owned. A station ID is the stable visit stop ID and the room ID identifies its linked zone. The 1D stop locates the visit. The graph's plan and world frames supply the 2D and 3D meanings. The 4D interval is `[start, end)` in a single #443 clock, counted from its own origin. Tick and sample intervals use whole indices. A 5D selection identifies a scenario and a known dimension variant, with either a named choice or a bounded exact value in its declared unit. The trusted presentation supplies the scenario ID and profile digests. Affect is a separate semantic layer linked by those coordinates.

`read_record` requires the entire incoming exposure to match the binding, including modality, instrument, version and render, device and audio profile digests where declared. Render and desktop presentations require a render profile. VR and AR require a device profile. Neither duration nor frame, route or scenario IDs are inferred from a rating. Rebind when the projection, take, presentation or policy changes.

The required `authorize_evidence(ref, record_kind, content_sha256)` port belongs to the caller's current evidence policy. `EvidenceRef.exposure_sha256` binds a reference to every coordinate and policy on the selected exposure. A reference also carries its project, kind and the existing dimensional `Source` locator. The supplied content digest binds the exact semantic record, including the exposure, locale, readings and subtype fields, without including the evidence references. `read_evidence_ref` supports a separate reference check using the same binding and authority. The caller must consult current consent and source rights for any visitor report, and current cohort qualification and rights for an estimate. A supplied receipt or matching ID alone grants no access. There is no storage, recruitment, training or production route in this package.

## Types and measurements

| Python dataclass | Wire kind and state | Evidence required |
| --- | --- | --- |
| `AffectTarget` | `affect-target`, `authored` | Author intent |
| `AffectObservation` | `affect-observation`, `measured-physical` | Instrument measurement |
| `AffectHypothesis` | `affect-hypothesis`, `hypothesis` | Hypothesis basis and explicit rationale |
| `ExperienceRating` | `experience-rating`, `self-reported` | Authorized visitor report |
| `AggregateEstimate` | `aggregate-estimate`, `aggregate-estimated` | Current qualification for this cohort and exact content |

Subjective entries can describe valence, arousal, perceived agency, aesthetic qualities, comfort, atmosphere, immersion, presence, belonging, soundscape, intent fit and overall rating. Physical observations carry separate constructs and units, including lux and decibels. Feelings cannot be submitted as physical observations. An aggregate uses a cohort ID, sample size of at least two, and an uncertainty interval with a stated confidence level for each present numeric estimate. Any stronger cohort-size, privacy or calibration requirements belong to the qualification authority.

Continuous and ordinal scales declare bounds, units and polarity. Ordinal readings lie on their original step grid. An aggregate point or interval can fall between original scale points. Decimal and fraction wires use #443 exact numbers. `to_json()` writes fractions in canonical reduced form and preserves the numeric value and original scale, including polarity. Aesthetic terms can list multiple feelings, explicitly record `mixed`, explicitly record `none`, or carry a custom term ID. They never assign coordinates to words. Locale tags preserve the original and display locales. A changed locale requires an authorized translation source.

A reading is `present`, `unknown`, `withheld`, `not-applicable`, `contradictory` or `missing`. Non-present readings have a null selected value and a reason. `missing` includes opt-out. Contradictions carry at least two distinct, sourced alternatives of the record's evidence class. Nothing is selected automatically. A withheld reading carries no hidden score. Any evidence on such a record must be independently authorized for disclosure, such as a redaction receipt. A denied source locator may not be returned.

The wire format is closed and capped at 64 KiB. Absolute scope refusal codes are `AFFECT_SCOPE`, `AFFECT_REVISION`, `AFFECT_POLICY` and `AFFECT_EXPOSURE`. Binding failures use `AFFECT_COORDINATE`, `AFFECT_CLOCK`, `AFFECT_SCENARIO` or `AFFECT_PRESENTATION`. `AFFECT_SHAPE`, `AFFECT_VERSION`, `AFFECT_SCALE`, `AFFECT_VALUE`, `AFFECT_AGGREGATE`, `AFFECT_STATE` and `AFFECT_EVIDENCE` distinguish payload and authority failures. The shared parser and number reader add `JSON_REFUSED` and `NUMBER_*`.

## Interfaces for Sessions 03–10

```python
from scenographist_ml.affect.schema import bind_exposure, read_record
from scenographist_ml.canonical import canonical

binding = bind_exposure(selected_exposure, project_id=caller_project,
                        dimensions=authorized_dimensions, graph=authorized_graph,
                        clock_end=presentation_clock_end)
record = read_record(wire, binding=binding, authorize_evidence=current_evidence_decision)
canonical_record = canonical(record.to_json())
```

| Session | Interface |
| --- | --- |
| 03 · Feedback | Read an `ExperienceRating` with a consent-scoped `authorize_evidence` implementation. Store any original report in the separately authorized consent store. |
| 04 · Exposure features | Bind accepted exposure coordinates and supply authorized `AffectObservation` evidence with units. |
| 05 · Journeys | Read `AffectTarget` values on existing route stops and time intervals. Preserve authored polarity and terms. |
| 06 · Studies | Use `ExposureContext.digest()` for frozen, modality-specific exposure identity and keep real consent outside the fixture. |
| 07 · Ratings | Combine authorized reports with compatible bindings and instrument scales. Serialize qualified cohort results through `AggregateEstimate`. |
| 08 · Concept alternatives | Use `AffectHypothesis` and its evidence. Keep `AffectTarget` distinct from any observed result. |
| 09 · Datasets | Use `ExposureContext.digest()`, `EvidenceRef.digest()` and the record digest for lineage within a separately granted use. |
| 10 · Estimates | Supply current calibration and cohort qualification to the evidence port before exposing `AggregateEstimate`. |

## Reproduction and rollback

The cases carry independently calculated canonical and content SHA-256 values for 36 fictional records across physical, desktop and VR presentations. The graph fixture comes from the existing projection of a synthetic Product take. Scenario, instrument and authorization fixtures are fictional. They provide no reviewed instruments, human reports, trained estimates or independent human review. Research qualification is tracked by [#540](https://github.com/Scenographist/model/issues/540), and real consent and rights wiring remain with the corresponding downstream workstreams.

```sh
export SCENO_PRODUCT_PATH=/path/to/authorized/product/checkout
node bin/run.mjs ml/tests/affect/schema/project-fixture.mjs
cd ml
uv sync --locked
uv run --locked ruff check .
uv run --locked ruff format --check .
uv run --locked mypy
uv run --locked pytest tests/affect/schema tests/dimensions --durations=5
```

The synthetic property test covers exact round trips and off-grid refusal across multiple scales, origins and both polarities. The checked-in schema also supports independent draft 2020-12 validation. The PR receipt records commands, fixture digests, environment, outcomes and unavailable operations.

Revert the PR to remove the contracts, Python interfaces and fixtures. There is no scene migration, second scene store or persisted worker state to reverse.
