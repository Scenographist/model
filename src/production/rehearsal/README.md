# Rehearsal replay

Replays a frozen, synthetic record of sensors, commands and cues. It is pure code: it cannot reach a device, a network or a live show.

| Layer | Question it answers |
| --- | --- |
| Observation | What did a sensor report, and may it be believed? |
| Interpretation | What does that mean, given the other things that must hold? |
| Decision | May this cue fire now, under this authority, branch and target? |
| Effect | What would have been sent? Always marked `simulated: true` |

## Rules

- **Clock.** Show time is 48,000 ticks a second. A v1 score (705,600,000) converts only when the result is exact, unless a rounding is named. Frames are always computed from frame zero, so 30000/1001 never drifts.
- **Order.** At one tick: inputs by `seq`, then effects that are due, then cues by `order` and `id`.
- **Doubtful observations.** Late, stale, superseded, early, corrupt or uncalibrated ones are recorded and never act. If one id arrives with two contents, it is quarantined, and every pending effect that rests on it is withdrawn, also through a prerequisite.
- **Missing prerequisites.** The cue is held. It does not fire later by itself.
- **Cancellation** wins up to and including the tick an effect is due. A cancelled cue stays off until it is armed again.
- **Authority loss** pauses the show, withdraws what is pending and returns every target to its safe state. Somebody must take over and press play.
- **Seek** starts a new run. Skipped cues do not fire. This matches the product.
- **Recovery.** `replay(trace, { from: checkpoint, performed })` continues to the same log as an unbroken replay. `performed` lists occurrences the outside world already received, so a crash does not repeat them.

## Limits

- At rates such as 30000/1001 most frames start between two ticks. The start is rounded to the nearest tick, so `tickToFrame` with its default can return the frame before. Pass `nearest` to get the same frame back.
- A checkpoint's digest catches damage, not a forged state.
- Loops, manual "go" cues and value curves are not modelled. The product's playback engine has them. Zones are modelled as meanings.
- Pausing withdraws pending effects, and they do not come back on play. Seek back to repeat them.
- `avResiduals` compares event times only. It says nothing about loudspeaker, projector or fixture latency.
- "Safe" is a named state in the trace, not a physical safety conclusion.
- Recovery without repeats depends on the caller keeping an honest journal of performed occurrences.
