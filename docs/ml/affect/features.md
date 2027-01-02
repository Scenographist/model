# Environmental features for affect design

[#543](https://github.com/Scenographist/model/issues/543) adds a Python environmental feature layer for the affect programme. Each report belongs to one authorized station, half-open time window, scenario, and presentation. It uses the frozen take, route, frames, clocks, and evidence policy already identified by the Experience Graph and [affect exposure contract](schema.md). Features describe design conditions and approximations. The report makes no statement about a visitor's feelings, safety, or accessibility compliance. [Programme #539](https://github.com/Scenographist/model/issues/539)

## Adapter and provenance

Call `extract_features(binding, dimensions, fragments, authorize=..., cache=...)` from `scenographist_ml.affect.features`. The caller obtains the binding from the trusted Product context with `bind_exposure` and verifies the dimensional projection before supplying it. The fragment mapping is keyed by channel. The [source schema](../../../contracts/experience/affect/features/source.v1.schema.json) describes the input, and the [report schema](../../../contracts/experience/affect/features/report.v1.schema.json) describes the resulting JSON.

The server-side `authorize` callback runs before any fragment can be computed or reused from cache. It verifies the source artifact, exact fragment byte digest, declared basis, registration and calibration evidence, occupancy scenario, and the rights of every dependency for that project and exposure. It must use current policy and refuse revoked or mismatched sources. A report reveals no source digests for withheld fragments. Raw RGB and PCM samples, cue occurrence IDs, and interaction IDs are absent from the report. Adapters keep private material and identifiable recordings out of the input.

Each qualified reading includes a unit, method and, when supported, an interval in that unit. An absent interval means uncertainty is unknown. A source retains its basis, fidelity and coordinate frame. It distinguishes authored settings from simulation results and physically measured evidence. A synthetic physical-meter fixture is flagged synthetic and confers no field evidence. The report names the render, device and audio profile through its exposure. It emits all registered feature names with explicit reasons when data is missing, uncalibrated, withheld, unsupported, or indeterminate.

## Supported features

| Channel | Supported evidence and scope |
| --- | --- |
| Space | Width, height, depth, volume and longest-to-shortest proportion of a registered rectangular interior. Per-axis uncertainty propagates to volume and proportions. An unregistered scale or unsupported interior shape yields unknown. |
| Sight | Consumes the existing native `scene.sight` answer for its exact query bytes, project, revision, frozen scene and authorized view. The clear and blocked shares are properties of the supplied rays. The maximum clear target distance uses registered scale. Undecided rays make the summary indeterminate. |
| Materials | Declared categories, supplied reflectance range, and mean PBR roughness parameter. These are properties of the supplied samples and parameter convention. |
| Image and changes | `registered_image` accepts existing registered render passes and produces a bounded regular sample grid. SDR sRGB or linear-sRGB samples yield relative linear channel means and contrast. Positive camera-Z values yield median depth when calibrated. A supplied centre-column horizon is reported as a fraction of image height. Two already registered eight-bit luma grids yield the share of samples changing by more than 16 code values, through the existing picture comparison adapter. Both frames must be authorized dependencies. |
| Lighting | An authored dimmer target is a fraction. The existing direct-light solver estimates lux from calibrated candela, metre geometry, incidence, and binary occlusion. Its model omits reflection and beam shape. Calibrated physical illuminance and luminance are distinct meter channels. Display RGB cannot supply absolute luminance. |
| Acoustics | Authored source categories, calibrated mono window RMS and peak relative to 20 µPa, dominant non-DC DFT bin, and sample-window duration. Free-field simulation uses the existing distance-loss and arrival routines, with supplied sound speed and sample rate. It yields propagation time and nearest sample. It has no room reflections, directional response, or field exposure rating. |
| Timing and motion | Cue occurrences per second and largest absolute offset of paired audio and visual marks on the same clock. `sent_cues` adapts the existing replay's wall-clock ledger and excludes chased cues. A separately registered image-frame target path yields sampled mean pixel speed with an optional propagated error bound. |
| Route | Registered planned polyline length, length over the exposure duration, transition angle, and authored interaction opportunities. These metrics describe the route model and planned opportunities. |

## Invalidation and limits

The bounded process-local LRU retains only derived readings. Numerical keys include feature version, station, scenario, clock, profiles, policy, source and calibration digests, and normalized fragment data. A newly authorized revision may reuse an unchanged component. Native sightline replies are always tied to their exact take and revision. Call `cache.invalidate(project_id, retired_digests)` with digests retired by the cue or scene dependency receipt. Retired entries are removed selectively, while changed input digests independently prevent stale cache hits. A caller must still check authorization at its serving boundary.

Each UTF-8 fragment is limited to 512 KiB. Caps also apply to rays, lamps, occluders, raster samples, PCM, cue marks, route points, interaction opportunities, and cache entries. `FEATURE_SCOPE` and `FEATURE_FRAME` signal stale or incorrect coordinates. `FEATURE_SHAPE`, `FEATURE_RANGE`, `FEATURE_LIMIT`, `FEATURE_BASIS`, `FEATURE_VERSION`, and `FEATURE_SOLVER` describe refused inputs. Missing or unavailable evidence yields an explicit unknown instead of a numeric default.

## Reproduction and validation

The [19 original numerical cases](../../../contracts/experience/affect/features/oracles.v1.json) state their independent calculations. They cover both rooms, different audio and lighting scenarios, missing calibration and VR audio, the two-triangle shadow seam, cue timing and a moving target. Additional tests consume the existing native sightline process, register an image against a planar depth oracle, check the scene revision, reject forged or unavailable evidence, and compare selective invalidation against full recomputation. The native integration test uses the repository's existing trusted binary and is optional when that binary is absent.

```sh
cd ml
uv run --locked ruff check .
uv run --locked ruff format --check .
uv run --locked mypy
uv run --locked pytest --import-mode=importlib tests/affect/features tests/affect/schema tests/scientific
OPENBLAS_NUM_THREADS=1 OMP_NUM_THREADS=1 uv run --locked python -m tests.affect.features.benchmark --batches 40
```

Set `SCENO_FEATURE_NATIVE` to the trusted `sceno-native` executable to run the sightline integration case. The Product simulation reference suite remains at its existing pin and can be run with the pinned Git object and lock-verified modules using `node bin/run-tests.mjs tests/production/simulation/simulation.test.ts tests/production/simulation/product.test.ts`.

The feature path extends the existing numerical evidence in [#238](https://github.com/Scenographist/model/issues/238) and [#31](https://github.com/Scenographist/model/issues/31). It checks 25 lx at 2 m and 6.25 lx at 4 m for 100 cd at normal incidence, zero direct light across a shared occluder edge, and 10 ms or 480 samples for 3.43 m at 343 m/s and 48 kHz. The calibrated synthetic PCM case independently checks peak and RMS in dB SPL and a 2 kHz DFT bin. All numerical qualification here is synthetic.

| CPU workload | p50 | p95 | Stations per second |
| --- | --- | --- | --- |
| Cold, one station | 9.906 ms | 11.372 ms | 95.468 |
| Warm, one station | 7.589 ms | 8.101 ms | 130.490 |
| Invalidate a shared scale digest and read two stations | 15.272 ms | 16.802 ms | 127.486 |

One measured run, 40 batches of two synthetic stations, on Linux x86_64, AMD EPYC 9V74, a four-CPU cgroup and one BLAS/OpenMP thread. Peak process RSS was 116,912 KiB, including Python and imported libraries. The request times include rights dispatch, fragment parsing and report assembly. The warm arm still admits each fragment. Exactly two entries invalidated per edited batch, with cached output equal to cold output before each edit. The workload digest was `4aa4ed5871eae58faac63c94af5c691df49cd7683ec0bd90cd794aeda1f15a72`. No acceleration was added on this workload. GPU performance and real photometric, acoustic and field calibration remain unmeasured.

Revert the feature PR to remove the API, schemas, fixtures and tests. The only feature store is the process-local cache, so rollback needs no data or scene migration.
