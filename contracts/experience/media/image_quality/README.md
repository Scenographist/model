# Registered image quality

`scenographist_ml.media.image_quality.compare` is a synthetic reference for registered, square-pixel, linear SDR images. It requires the caller's approved registration receipt, a shared scene digest and revision, camera and geometry digests and an identical explicit source region. The caller must validate receipt authenticity and provenance before invoking the comparator. A mismatched registration, unsupported grid or malformed raster leaves colour metrics unavailable.

The reference uses the box average on an exact integer grid to compare the same physical image region. IDs and coverage are checked on the finer grid before colour scores. Registration that would require warping, fractional resampling, another pixel aspect or guessed coordinates is outside this reference. A lost doorway or moved sign cannot pass because other pixels are similar. Low-confidence and transparent samples have separate counts and RGB diagnostics. Removing valid coverage or changing alpha by more than one 8-bit code is a rejection.

The fixed analytical fixture limits are 0.025 maximum channel difference in linear light and 0.06 maximum detail residual inside one coarse cell. Minimum confidence is 0.75. Added white clipping, excessive local colour error and new detail outside the reference bandwidth have separate outcomes. An exact repeated-pixel rescale can pass at the reference bandwidth. This result gives no credit for reconstructed textures, lettering or geometry.

From `ml`, run `uv run --locked pytest tests/media/image_quality`. The synthetic perturbations cover missing and moved geometry, sharpened noise, added lettering, clipped highlights and benign enlargement. Designer/profile calibration, production thresholds, a rights-cleared render corpus and any learned enhancement route require separate evidence and review. Rollback is a revert of this isolated package and its fixtures.


For a coarser candidate, the verdict describes the candidate's sample band.
The comparator also checks native reference variation around each box average.
A residual greater than 0.06 on comparable samples is a synthetic
`native-detail-lost` failure even when the average matches exactly. For a finer
candidate, newly clipped channels are counted on the fine grid so an average
cannot hide a clipped highlight. The detail scans use at most 256 × 256
pixels of expanded reference at once. These fixed analytical limits are
separate from a calibrated production quality policy.
