# Synthetic camera and edit review

Compile a frozen take and grade into a shot sheet. Each shot keeps intent, focus poses, sensor and
lens, authored reveal, source range, handles, optional linked authority-reviewed audio and caption.
The clock is a rational number of frames per second. Intervals exclude their end. Calculate audio
boundaries from absolute frame positions at 48 kHz, rounding half up once per boundary. Overlaps
retain both shot spans and may involve at most two clips. The manifest does not render a dissolve
or combine its audio streams.

The camera sweep checks every straight segment against conservatively expanded axis-aligned
scenery boxes. Target occlusion checks only the listed poses. A matching boundary requires the
same position and focus unless the author explicitly marks a creative cut. Lens values are
retained as input. Framing against the actual Product lens, detailed swept meshes, moving set
pieces, screen direction and continuity through interpolated focus still need review.

The built-in P6 review reader verifies a bounded 8-bit RGB image sequence by frame identity,
payload size, common image dimensions, external approved digest inventory, rate and take.
A resumed run reports missing frames after validating the received prefix or subset. A mismatched
frame cannot be resumed as valid. Review is a synthetic reimport. It does not encode media or
replace verification through a professional editing application. The Product editorial path can
represent straight cuts and linked PCM only. Preserve overlaps and captions in this manifest
until a receiving path supports them.

Roll back by reopening the original take and its pinned frame inventory. Keep planned and
approved inventories separate. Approval of a digest identifies bytes and does not grant
distribution rights.
