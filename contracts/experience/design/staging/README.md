# Stage and exhibition rehearsal

`scenographist_ml.design.staging.evaluate` takes a frozen stage revision, a cue schedule, and sample frames. Stage coordinates are metres, Y is up, and the declared horizontal front points toward the audience. The stage origin is the centre line for left and right in this reference. A camera uses the existing calibrated camera projection convention and a declared raster. The evaluator scores its projected point and traces the same sightline from the camera origin. Ordinary audience seats use a point sightline without a camera frustum.

Each fixture has its own ID and a fixed station from 0 to 1 along a named bar. Names may repeat. Cue roles reference fixture IDs and a named actor mark, with an optional separate moving focus. The plan retains the fixture position, aim, beam coverage and predicted direct lux at that mark. Key, fill and back have preview multipliers of 1, 0.5 and 0.75. A key/fill swap is offered with its before values and exact revision for a reversible proposal. It leaves the stage and fixtures untouched. The product owns any change to the authored scene.

The frame rate is an exact fraction. Cues use half-open frame intervals. Samples include the requested frames, each cue's first and last frame, fade completion and any mark or focus keys in the cue. Positions interpolate between keys. A manual hold leaves visibility and output unresolved. The report lists any supplied start drift in whole frames. Moving a mount or mark requires replaying the affected cue range against the new revision. Sampled results carry no guarantee between frames.

A required seat that can see a mark intended to be concealed fails that sample. Opaque masking uses triangle intersection and reports the mask ID. Required camera shots outside the raster fail when the mark is meant to be visible. A directional spot uses the existing rotational, direct-light beam table and its labelled photometry evidence. Missing photometry, unsupported fixtures and a degenerate aim leave lux unresolved. Lumens, direct light and preview levels carry no electrical, load, rigging or safety rating.

From `ml`, run `uv run --locked pytest tests/design/staging`. The synthetic fixtures include a masked stage and a moving gallery reveal, camera and audience views, two identically named spots, a moved bar, an exact fade, a manual hold and a stationary focus crossed by an actor. A 900 cd source gives 100 lx at 3 m on axis. The off-axis control uses a 30° ray through a linear profile and independently expects 450 × cos(30°) / 12 lx. The bounded ray-and-triangle work allowance is reported with the samples. Rollback is a revert of this isolated package and its fixtures.

## Stage changes and production handoff

The staging evaluator accepts explicit active masks per cue. The declared configuration changes at the half-open cue boundary. Audience and camera rays use that configuration, and fixture samples distinguish a shadow from a beam outside its cone. `locked_station` prevents proposals from sliding an authored fixture along its bar. The existing cue and beam limits still apply.

Use `scenographist_ml.design.staging.handoff.prepare` to produce the offline [production review](handoff.v1.json). Bind the complete `Brief.sha256`, exact score revision, scene, project, grant and policy through a live scope callback. ID-addressed station and blocking edits retain before and after values and a reverse-order inverse. Stage-to-score links carry exact frame times and explicit companion offsets. The existing full verifier gives timing findings and manual instructions. The review also checks standing shared-track conflicts, reports measured frame drift and reopens anchors or route geometry whose dependencies changed. A visual transition can switch known masks at a cue boundary. Moving scenery between samples needs separate rehearsal evidence.

Supply a `CueDesign` to change the start, half-open end, fade length, focus, fixture roles or active masks of an existing cue. The review carries the exact design before and after the edit, and gives its inverse alongside station and blocking edits. Both designs are rehearsed against the same frozen inputs. The target, concealment requirement and manual hold stay part of the authored cue. Moving a cue start preserves observed drift in the original rehearsal and marks the observation for remeasurement in the proposed rehearsal. Changed scenery opens the route check for new evidence. Proposal frames must lie in both schedules.

Companion synchronization uses the exact verified tick of the proposed primary cue and the verified time of each companion that also has a stage link. A fixed companion outside the proposed schedule uses its frozen score tick. The report carries the expected tick, companion tick and signed residual. Unverified times stay unresolved, including a companion whose proposed time was withheld. The same changed masks apply to actor, display and beam rays for a sample.

Display checks sample four authored corners through named audience or camera views and report the individual occlusion or clipping witness. Fixture photometry uses the existing direct-light model, with synthetic and measured-input labels. Each resolved beam carries `full_output_lux` at the supplied table's output and a separate `preview_fraction` for the creative role and fade. The existing `lux` field carries their preview-scaled result. Colour intent stays an independent authored RGB value. Station proposals use existing bars and author-assigned attachment positions.

Supply the existing native route question for the same frozen scene with only route limits and no edit freedoms. A confirmed unchanged placement is the existing solver's witness for the submitted static route. An infeasible route includes the native conflict record. Unmeasured, stale, unavailable and exhausted checks stay open. Time-varying crowd clearance and venue approval require separate assessment. Device, fixture and cue capabilities that do not have a supported editing path go to manual handoff as one package.

## Rights and export

A production reviewer can release the offline report only after the rights and approval authorities confirm the exact package digest, recipient, intended use, commercial flag, venue, territory and complete source list. The report lists the frozen staging reference, score, route geometry, photometry and display source digests for existing lineage and rights checks. The authority callback must evaluate current effective export rights, including relevant parent assets. A review or preview grant does not imply export permission. The callback is checked again after the report is assembled. Failed reviews are refused for export. Manual gaps remain named in any permitted review copy.

The supported output is a review paper for blocking, cue, focus and display sign-off. Product and its qualified export profiles own exchange and application. The paper exposes no callable scene edits, patch addresses, device commands, photometric certification, load calculations or electrical certification.

```sh
cd ml
uv run --locked --offline --no-sync pytest tests/design/staging
SCENO_NATIVE=<release-binary> uv run --locked --offline --no-sync pytest tests/design/staging
```

The optional rehearsal `python -m tests.design.staging.replay_incremental` runs in a disposable tree containing the existing [#554](https://github.com/Scenographist/model/pull/554) candidate. The online Product and default Model stage review continue to use full verification. To roll back the production handoff, revert this staging follow-up. The Product scene requires no migration.
