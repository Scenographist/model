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

## Frame-rate conversion and synchronized cue review

Call `conform(timeline, delivery_rate, links=...)` on a compiled edit. At each absolute
delivery-frame start, select the source frame active at that exact rational timestamp.
Preserve shot order and both references during an overlap. The original source frames,
handles and audio boundaries stay editable. Report any shot that the delivery grid never
samples and give the planned content end, delivered video end and actual audio sample end.
The last video frame may extend beyond the content by less than one frame. This recipe
uses frame holds and drops. It does not interpolate image pixels, retime audio, or encode
a file.

A cue link names its shot, used-frame offset, deterministic tie order and optional
sample observation on the same origin. The report retains the intended cue time, first
eligible delivery frame, nearest 48 kHz sample and exact signed residuals. Unknown
audio observations and unsampled video cues stay explicit. Sample observations are
offline adapter evidence and do not establish device synchronization.

A shot can also declare strictly increasing `pose_frames` ending at the last used frame.
`camera_at` interpolates the declared positions and focus points. A shot without
dated poses keeps its original path and returns no interpolated pose. Sub-frame focus
visibility and professional receiver behavior require review. Roll back by restoring
the original edit and frame inventory and regenerating the delivery manifest.
