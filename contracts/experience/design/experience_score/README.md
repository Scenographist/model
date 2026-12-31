# Experience score rehearsal

A story freezes an entry, beats, expected actions, declared exit and required information.
A beat carries an authored purpose, zone, dwell window, channel cues and expected and actual
cue offsets in 48 kHz ticks relative to entry. The rehearsal consumes explicit virtual arrival,
dwell completion, branch, hold, go and return events. A held beat waits for go before dwell.
An inactive session has no events or cue emissions. The reference checks offsets and deadlines
when the simulated window ends. It does not interpret real sensor signals or schedule devices.

Each view lists the enabled channels and any excluded actions. Essential information is matched
by authored identity. Information presented in an earlier occurrence remains available on
return. An occurrence plays once per cue ID unless the author explicitly enables repeats.
A repeat is reported with its shortest witness. Reachability uses breadth-first search,
separates unresolved states at the declared cap and reports missing information on each exit.
An unresolved route requires further review.

The reference compares virtual delivery and authored timing. Purpose and expected audience
response stay author-provided and require consented accessibility, quality and legibility
review. Restoring a saved story or choosing another variant changes the next rehearsal without
mutating Product playback state. Product owns actual transports and target availability.
