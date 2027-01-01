# Output profiles

`scenographist_ml.media.output_profile.plan` is an allocation-free reference planner. It accepts a typed `Intent` and returns a decision and, when there is enough information, a `ValidatedProfile`. Product owns the orderable profiles, capability records, approval and quotes. The approved-name set and working memory budget are caller inputs. A supported decision describes the arithmetic plan under those inputs.

| Intent | Active raster or required input |
| --- | --- |
| HD | 1920 × 1080 |
| UHD | 3840 × 2160 |
| DCI | 4096 × 2160 |
| Portrait, square | 1080 × 1920, 1080 × 1080 |
| 8K | 7680 × 4320, beyond the current comparator |
| 360 media | 4096 × 2048, with a 2:1 source |
| Web, film, LED, projection, custom | Explicit active raster and pixel aspect |
| XR | Explicit active raster and two identical per-eye delivery rasters |
| Print | Physical extent, ppi and optional printer dpi and drawing scale |

Crop and letterbox rectangles are exact rational sample coordinates inside the oriented clean aperture. A title safety rectangle uses the same oriented coordinates and has to survive a crop. Pixel aspect affects the display geometry. Rotation swaps the sample axes and inverts pixel aspect. Source detail is the whole sample extent inside the crop. A higher delivery count cannot restore detail. Print dimensions use the ceiling of paper inches times ppi. The drawing scale converts world inches to paper inches without modifying the world extent. Printer dpi is recorded separately.

The estimated simultaneous raster allocation includes a source RGBA surface, output RGBA surface and per-layer, per-sample working RGBA buffers for each view. Colour tags and source, working and delivery precision are explicit. This estimate covers raster bytes; encoder, driver, runtime and allocator overhead require a separate measurement. The pixel budget is the existing comparator's 4096 × 2304 count. A preview is offered only when the requested raster fits both budgets without a resolution change. The 24 × 36 inch example gives 7200 × 10800 samples at 300 ppi and remains beyond that comparison budget.

From `ml`, run `uv run --locked pytest tests/media/output_profile`. Tests use independent arithmetic and synthetic rasters. The planner starts no encoder, reserves no compute and makes no production-quality claim. Rollback is a revert of this isolated package and its fixtures.


The exact `render_scale` applies to working buffers. It leaves the delivery
raster and framing in delivery coordinates. The planner rounds each working
axis up to whole samples and records an adjusted working pixel aspect when
rounding changes the ratio. The allocation estimate uses the actual working
width and height. Both delivery and working area count against the bounded
comparison route. The profile keeps native cropped samples and reports
effective samples separately when the working raster reduces the detail
available for delivery.

The optional caller-supplied `DisplayLimits` states the receiver's active
maximum, colour tags, bit depths, motion frame rate and stereo capability.
Incompatible requests identify the failing capability. Display-P3 requires
declared receiver support. Rec.2020-PQ retains an explicit qualification
gate. These declarations describe supplied capabilities and do not infer a
measured color response.
