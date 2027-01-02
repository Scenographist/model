# Venue shell rehearsal

The shell creates a reviewable proposal from typed, purpose-authorized vector observations. Its input binds the project, scene revision, granted purpose, source pages and exact vector digest. Supply the vectors through trusted intake. Use the existing isolated drawing reader for PNG or PDF bytes and keep classification of lines, declared mirrors and measured anchors in that intake. The offline fixture exercises the reader on a synthetic PDF before assigning its four walls. The proposal checks the live grant again at release and exposes a check for cached results.

Each room uses two control marks and an independent checkpoint away from the control line. The transform acts only inside one convex measured region. Site XZ coordinates, ring orientation, per-wall control uncertainty, plan round-trip residual, checkpoint residual and signed area are reported. A generated wall is assumed and its room area is qualified accordingly. Openings are editable plan spans with host-wall stations where witnessed. An occluded opening has no span or width. Floor elevations and clear heights come from independent section observations. Conflicting readings remain visible with their source IDs and residual. An admitted metric image can corroborate an independent point by lens, depth and object identity. Photos supply no missing shell dimensions.

An admitted photo can corroborate an independent anchor only when the metric and picture residuals fit their tolerances after including the registered covariance. The screening radius is four times the largest standard deviation in each space. It is a local uncertainty check and does not qualify field calibration. When a depth step, a different object or missing depth occupies at least a quarter of the bilinear pixel footprint, the result records an edge abstention and releases no anchor residual. A depth step in the same object is also an abstention. Rights and camera identity are rechecked before releasing either a result or an abstention.

A new control or checkpoint changes the corresponding registration digest. A Product-authored correction stays in site coordinates and can survive a new drawing registration. If the drawing and correction disagree, the review shows both spans and a residual. A refused registration retains the unprojected manual correction with the refusal. Product owns any scene edit, its approval and removal. Existing Product measurement restrictions apply. The Product pin uses an orientation-preserving calibration, so the mirrored gallery is qualified only in the model fixture.

## Acceptance replay

- Ground floor: a closed 4 m × 3 m loop, 12 m² geometric area, a 0.90 m door and a 0.60 m window at independently authored stations. The closing assumed wall qualifies the area as assumed.
- Raised gallery: a closed 3 m × 2 m loop, a 6 m² area and a 0.60 m floor offset. The independent section readings 2.40 m and 2.80 m conflict. Gallery height remains unanswered.
- Both independent checkpoint residuals are zero. The test corpus has two unanswered values among seven requested floor, height and opening-width values. Both loops match the independent topology and coordinates.
- The paired Product rehearsal previews a 0.25 m wall position correction in a disposable revision. Product verifies the doorway width, rejects a stale or unmeasured reference, requires approval, preserves its locked platform and restores the original geometry after undo. The opening's vertical size is already authored in this disposable Product scene.
- The isolated PDF replay records p50, p95 and the largest decoder child RSS. Shell timings and per-feature residuals are separately recorded in the machine-readable receipt. Measured memory includes decoder/runtime overhead.

[Plan overlay](evidence/venue-plan.svg) · [Section overlay](evidence/venue-section.svg) · [Shell evidence](evidence/venue-shell.json) · [Pinned Product replay](evidence/venue-product-replay.json) · [Contract](../../contracts/experience/design/venue/shell.v1.json)

```sh
cd ml
uv sync --locked
uv run --locked ruff check .
uv run --locked ruff format --check .
uv run --locked mypy
uv run --locked pytest tests/design/venue
uv run --locked python -m tests.design.venue.bench ../.scratch/venue-shell
cd ..
node --experimental-strip-types scripts/venue-shell-replay.ts .scratch/venue-shell/venue-product-input.json
npm run check
```

All source material is synthetic. Production vector classification and a live Product importer remain outside this rehearsal. Real survey accuracy, unlabeled or unsupported drawing layers, and any physical or regulatory use remain unqualified. The proposal may be discarded, and the optional model module can be reverted without migrating Product scenes. This slice uses the existing locked dependencies.

## Opening clearance evidence

An opening can carry independently checked clear-height readings from authorized sections. The proposal keeps the full envelope for agreeing readings, with source and witness IDs. Non-overlapping readings remain disputed. An unregistered plan keeps the opening IDs and any separately qualified section heights, with plan widths and positions unresolved. Measured plan spans include the summed positional uncertainty of their two jamb anchors. Clearance bounds are for design review within the calibrated frames.

### Section bounds and registered frames

Qualified floor and room-height observations carry their witness IDs and the envelope of all supported readings, expanded by their declared uncertainty. Cross-checks from multiple sources must agree with one another within the registration tolerance. A conflict stays disputed and carries no numeric interval. An accepted plan also returns its registered page-to-site axis basis, scale, origin and mirror flag. The transform describes the same registration as the per-room digest.
