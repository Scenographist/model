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
silence for a closed path. Longer paths, echoes, sample-rate conversion and physical propagation
are outside this preview. A looping stem must have matching endpoints within 0.000001 full scale.
Mix values above full scale remain inspectable and are counted. The preview has no device
callbacks or integrated loudness meter. Use the Product stem, timing and Offline AV contracts
for actual playback and local publication.

A preview is entirely derived. Edit a route, cue, level or portal and compile again. Roll back by
restoring the previous plan. Rehearse with synthetic impulses before enabling any listening
protocol. Device playback, blind direction and transition judgments, room measurements and
equipment and rights review remain independent requirements.
