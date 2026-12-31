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
| LED, projection, custom | Explicit active raster and pixel aspect |
| XR | Explicit active raster and two identical per-eye delivery rasters |
| Print | Physical extent, ppi and optional printer dpi and drawing scale |

Crop and letterbox rectangles are exact rational sample coordinates inside the oriented clean aperture. A title safety rectangle uses the same oriented coordinates and has to survive a crop. Pixel aspect affects the display geometry. Rotation swaps the sample axes and inverts pixel aspect. Source detail is the whole sample extent inside the crop. A higher delivery count cannot restore detail. Print dimensions use the ceiling of paper inches times ppi. The drawing scale converts world inches to paper inches without modifying the world extent. Printer dpi is recorded separately.

The estimated simultaneous raster allocation includes a source RGBA surface, output RGBA surface and per-layer, per-sample working RGBA buffers for each view. Colour tags and source, working and delivery precision are explicit. This estimate covers raster bytes; encoder, driver, runtime and allocator overhead require a separate measurement. The pixel budget is the existing comparator's 4096 × 2304 count. A preview is offered only when the requested raster fits both budgets without a resolution change. The 24 × 36 inch example gives 7200 × 10800 samples at 300 ppi and remains beyond that comparison budget.

From `ml`, run `uv run --locked pytest tests/media/output_profile`. Tests use independent arithmetic and synthetic rasters. The planner starts no encoder, reserves no compute and makes no production-quality claim. Rollback is a revert of this isolated package and its fixtures.
