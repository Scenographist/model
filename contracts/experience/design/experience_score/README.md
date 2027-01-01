# Experience score rehearsal

A story freezes an entry, beats, expected actions, declared exit and required information.
A beat carries an authored purpose, zone, dwell window, channel cues and expected and actual
cue offsets in 48 kHz ticks relative to entry. The rehearsal consumes explicit virtual arrival,
dwell completion, branch, hold, go and return events. A held beat waits for go before dwell.
An inactive session has no events or cue emissions. The reference checks offsets and deadlines
when the simulated window ends. It does not interpret real sensor signals or schedule devices.

Each view lists the enabled channels and any excluded actions. Essential information is matched
by authored identity. Information presented in an earlier occurrence remains available on
return. An occurrence plays once per cue ID unless the author explicitly enables repeats.
A repeat is reported with its shortest witness. Reachability uses breadth-first search,
separates unresolved states at the declared cap and reports missing information on each exit.
An unresolved route requires further review.

The reference compares virtual delivery and authored timing. Purpose and expected audience
response stay author-provided and require consented accessibility, quality and legibility
review. Restoring a saved story or choosing another variant changes the next rehearsal without
mutating Product playback state. Product owns actual transports and target availability.

## Editable AV production packet

`scenographist_ml.design.experience_score.production.prepare` coordinates a frozen
take, scene digest and canonical Product score with the existing audioscape, editorial
and registered effect modules. The caller supplies active or inactive rehearsal status,
trusted offline asset decisions, a synthetic visit trace for development fixtures, and
increasing wall-clock review points. Time is exact in the existing Product v1 score.
Use Product's supported clock adapter before supplying v2 data. Video, sound and score
share a zero origin. The rounded audio endpoint and exact score/video end must agree.

The packet preserves the authoring plan, route, shots, effect graph, story and bindings for
edits. It records linked cue occurrences in playback order, both recipe and replay timing,
signed residuals, available channels, approved review-frame digests, held editorial audio,
and effect output digests. It compares fresh and checkpointed states and firings at every
review point and refuses a discrepancy. This uses the merged dimensional timeline
checkpoint API. Cue-dependency invalidation in PR #554 is a separate review.

Provide current authority decisions through the adapter. An absent, revoked or timed-out
channel is unavailable for beat coverage. Editorial PCM needs explicit approval and a
matching already-reviewed stem digest and sample count. Video and effect resources must
match the frozen identities. Trusted frame inventories describe review bytes and confer no
distribution rights. An inactive rehearsal does not send occurrences. No physical
sound, optional hardware playback, accessibility certification or independent human
verification is asserted by this packet.

For a reproducible two-room example, from `ml` run:

```sh
uv run --locked --offline pytest tests/design/experience_score/test_av_production.py
uv run --locked --offline python -c 'from pathlib import Path; import runpy; runpy.run_path("tests/design/experience_score/test_av_production.py")["export_fixture"](Path("av-review"))'
```

The example exports an editable JSON packet, a sequence of original P6 review images,
an original non-musical 48 kHz stereo array and two original scene-linear effect arrays.
Use a fresh scratch export directory. Compare previous and modified packets by their
canonical digests and revert an edit by reopening the previous plan and approved inputs.
The receiver must still validate asset rights and its actual decoding and synchronization.

The fixture also writes an original 16-bit stereo WAV alongside the unchanged float
samples. The independently stated scheduled subset and two-sample offset can be
checked with the existing Rust cue and signal code. From the model root run:

```sh
cargo build --manifest-path native/crates/sceno-temporal/Cargo.toml --locked --offline --release
temporal_target=native/crates/sceno-temporal/target/release
rustc --edition 2024 -L "dependency=$temporal_target/deps" \
  --extern "sceno_temporal=$temporal_target/libsceno_temporal.rlib" \
  ml/tests/design/experience_score/native_av_reference.rs -o .scratch/native-av-reference
.scratch/native-av-reference
```

The native check covers ordered scheduled cues, level and signal offset. The full
editable packet uses the merged Product-matched timeline for richer trigger semantics
such as manual holds and visitor events.
