# Registered CPU effect layers

The reference composes a closed ordered chain of over, haze and seeded particle passes. Each
pass reads its predecessor and a registered coverage mask. All inputs share a manifest with
take, scene, camera, pose, frame number and raster shape. Image data is float64 scene-linear
RGB, depth is positive metres, and coverage and transmission are unit fractions. Supply
behind-surface transmission for transparent surfaces and a coverage plane for protected artwork.
Alpha is straight. Composition emits floating point RGB and preserves intermediate layers
without adding a display transfer. The particle preview is screen-space. Reduced motion freezes
its seed at the first declared frame and still requires registration for each input frame.

Validate the complete frame batch before any rendering. Refuse mismatched registrations,
nonconsecutive frames, unknown fields or operations, unused and cyclic nodes, missing masks,
unsupported transfer functions or excessive dimensions and cumulative work. All graph resources
are caller-supplied local arrays. A hardware assessment must verify their provenance and
registration independently. Analytic glass here means a declared transmission fraction.
Disocclusion reconstruction, normals, physical scattering, temporal intensity assessment
and GPU preview qualification require separately validated paths.

The reference-only rollback preserves original pixels and frame identity. Keep passes as
scene-linear arrays with the registration manifest. A flattened display export would require
an independently reviewed one-time transfer. This contract does not publish an encoded preview.

## Motion-registered illumination overlay

The predefined `tracked-over` pass multiplies its scene-linear RGB by a registered
illumination plane (per-channel coefficients from 0 to 1). The depth, transparent
transmission and protected-artwork gates still apply in the current frame. The first
frame uses the current target mask. In later frames the adapter provides a field of
whole-pixel backward offsets (previous pixel minus current pixel, in x and y) and a binary
visibility/correspondence mask. The field is registered to the current frame and explicitly
names the preceding frame. Intersect the sampled history mask with the current mask.
Invalid or offscreen history contributes no overlay. The adapter supplies the confidence
and disocclusion decisions. The compositor does not estimate optical flow or lighting.

Reduced motion uses the current mask without following history. Effects-off preserves
the source, and those variants can omit unused motion planes. The entire batch is validated
before any dispatch. Across adjacent frames, report the maximum screen-space RGB change
of the effect contribution, `output - reference`, in scene-linear values. This is a review
metric with no physiological or physical safety qualification. Roll back by disabling
the graph or reopening the unmodified references.
