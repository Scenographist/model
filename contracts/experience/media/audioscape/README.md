# Offline audioscape preview

A plan groups named zones, direct portals, sample-indexed routes and source occurrences. A source
names a bed, object emitter or one-shot and an exact asset ID and version. Keep its description,
authority decision and finite mono float64 samples together. The digest covers little-endian
float64 samples. An adapter must supply the authority decision. An unavailable or altered stem
produces silence and a cue receipt. Supply approved captions or visual cues for essential
occurrences. Quiet mode emits those receipts without mixing any source.

Time uses half-open 48 kHz sample intervals. Positions are metres and linearly interpolated.
A zone changes at its next mark. The listener declares a right-hand unit vector, and the mix
uses equal-power stereo pan and a one-metre minimum distance. Crossing a direct portal applies
the authored transmission envelope. Portal inputs are level assumptions and support a ramp to
silence for a closed path. Longer paths, echoes and physical propagation are outside this preview. A looping stem must have matching endpoints within 0.000001 full scale.
A stem declares its original sample rate from 16, 24, 32, 44.1, 48, 88.2 or 96 kHz. Its
adapter must bind that rate, the original sample count and digest to the authorized version.
Validate authorization, format and original bytes before sample conversion. The review uses
the locked SciPy polyphase FIR with a Kaiser 5 window and a sample-zero origin. One-shots
pad with zeros and use the smallest output sample count covering the original duration.
Loops need an integral 48 kHz period and the authored seam check, then use periodic
padding. An ineligible loop contributes silence. Each playable cue records the original
and converted digests, conversion method, rates, counts and exact end residual.
No normalization or clipping alters the source.

Mix values above full scale remain inspectable and are counted. The preview has no device
callbacks or integrated loudness meter. Use the Product stem, timing and Offline AV contracts
for actual playback and local publication.

A preview is entirely derived. Edit a route, cue, level or portal and compile again. Roll back by
restoring the previous plan. Rehearse with synthetic impulses before enabling any listening
protocol. Device playback, blind direction and transition judgments, room measurements and
equipment and rights review remain independent requirements.
