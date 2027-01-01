# Display surface planning

`scenographist_ml.media.displays.plan` accepts one frozen flat surface with a right-handed local frame in metres. UV starts at the active surface's top left. The returned content rectangle keeps the aspect of the authored crop and the report gives its retained source fraction. A rotated portrait surface changes the world axes and visible raster geometry. A warped surface or an optical mirror needs a separate calibrated model.

An LED surface uses exact metre pitch and, when available, whole cabinet pixel dimensions. A complete cover requires rounding up whole cabinets and reporting any physical overhang for review. The ideal 4.8 × 2.7 m surface at a uniform 2.5 mm pitch has 1920 × 1080 samples. These are geometric counts. Content crop, media resolution and angular distance change the estimated delivery sampling.

Projectors use a pinhole camera with pixel intrinsics, a named throw range and supplied control observations tied to a source digest. The reference checks corner ray/plane intersections and maximum pixel reprojection error. It returns the square-on lens-distance interval for the target width. It clips flat footprints to authored tile and content rectangles and computes bounded polygon union and overlap for up to four tiles. A mandatory title needs full geometric coverage, including through a tiled overlap, under the declared bounds. A missing calibration or unresolved active raster produces a hold. Unknown lux stays unknown, and a requested lighting minimum requires supplied calibrated illuminance.

Line of sight and projection shadows are sampled on a 5 × 5 grid per region using the existing opaque triangle intersection. Each viewer row holds the closest sampled distance, worst viewing angle, visible sample count and worst sampled pixels per degree, limited by estimated delivery sampling and the native content. A blocked mandatory sample fails. Sampling has no continuous guarantee. Predicting a covered footprint or a pixel density conveys no measurement of sharpness or brightness. The plan uses no saved affected-region cache. Changing a viewer, crop, tile, projector or surface means recomputing the supplied regions.

From `ml`, run `uv run --locked pytest tests/media/displays`. The two-surface gallery tests the square-on wall and a rotated portrait surface with a title outside the active content. Restoring portrait media fixes the latter case. Separate controls exercise an overlap gap, incompatible throw, off-axis viewers, a shadow, a mirrored frame, warp and missing photometry. A real alignment still needs scoped, rights-cleared surface measurements, projector and screen observations and professional review. Rollback is a revert of this isolated package and its fixtures.


The source pixel aspect is an explicit positive rational. Framing uses the
display aspect of the cropped samples. Sampling tracks separate horizontal
and vertical density and reports their minimum. A mandatory region can
declare a positive minimum pixels per degree for required viewers. A known
shortfall fails, while missing density holds the review.

Any caller-supplied expected surface revision must match before sampling.
Control observations can declare their bound surface revision. A stale
binding or controls that are collinear, repeated or farther than 1 mm from
the plane hold the projector geometry. A computed LED axis with zero
samples or beyond the supported axis range yields no active raster or
surface-quality estimate. Existing measured device and field alignment
approvals remain separate.
