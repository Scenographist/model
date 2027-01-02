# Studio and gallery affect handoff

The model binds an authorized Product take to authored intentions, environmental measurements, cited hypotheses, editable proposal references, and voluntary cohort distributions. `assemble` opens a scoped private review. `Packet.read` rechecks authority, take identity, selection generation and the exact selected receipts. `inspect` supplies the text/table equivalent for the linked inspector. `linked_focus` and `linked_element` carry a selection into the same active beat. `compare` relates essential story beats across authorized views and reports compatible measurement changes.

Product handoff targets are the audience journey [Product #578](https://github.com/Scenographist/scenographist/issues/578) and the play surface [Product #1229](https://github.com/Scenographist/scenographist/issues/1229). The existing AV inspector and journey view contract at Product pin `0c3769060f444938eb1e9a7a3e7d8a85b444665f` remain the host surfaces. The dimensional selector was checked against [model #538](https://github.com/Scenographist/model/pull/538) on its scenario stack. Integration and independent Product acceptance remain tracked under [model #550](https://github.com/Scenographist/model/issues/550) and [model #471](https://github.com/Scenographist/model/issues/471).

## Host contract

Use the versioned schema in `contracts/experience/affect/handoff/`. On an authenticated private review the Product host supplies the workspace, viewer, project, current verified take or explicitly opened historical take, scope generation and rights epoch. Authorization binds the exact review request, source evidence receipts, element read rights, caption rights, consent state and comparison selection. The host should serve review packets with private no-store semantics, discard them when authorization or generation changes, and use the existing Product command surface for any future write. The model layer exposes read-only review packets and a reference to each authorized reversible planner preview.

For linked views, render route station and segment, calibrated plan axes, world location, half-open wall-clock interval, and scenario from the shared beat anchor. Feed Product's resolved graph element to `linked_element` with the review digest and generation. Use the same typed columns for keyboard and screen-reader table navigation. The model refuses an ambiguous element selection. Source measurements use their own exact exposure, instrument and clock interval, which can be narrower than the beat. Keep authored intentions, measurement basis, qualified or conflicting research, and observed cohort ratings visually distinct.

In immersive review, Product states whether the device profile is available. The caller can supply a specific non-immersive fallback with the requested access features. A fallback must preserve essential story beats. Requested captions require a live authorized authored caption. A no-audio path keeps its authored visual cue and text description.

The voluntary panel offers only the action names appropriate to the live consent state. Product owns eligibility, invitations, consent commands, recording and withdrawal. Panel opt-out, withdrawal and expiry suppress ratings for that session. An opted-in view still requires a current aggregate release and an exact exposure and instrument match. The packet carries eligible ordinal distributions, minimum cohort counts and provider confidence intervals. Small or suppressed bins stay unavailable. Comparisons keep reports as separate cohorts, including desktop and VR. Individual records, enrollment identifiers and private frame sources never enter review output. The workspace receives no predicted emotional outcome. Predictor integration remains gated on [AFF10 #549](https://github.com/Scenographist/model/issues/549) and independent Product release review.

| Condition | Result |
| --- | --- |
| Foreign project, viewer or public link | `HANDOFF_RIGHTS` before source readers run |
| Changed take, generation, consent receipt or provider digest | `HANDOFF_STALE` or the originating rights refusal |
| Unsupported immersive presentation | Approved desktop fallback or `HANDOFF_ACCESS` |
| Unavailable feature or study | Explicit missing section, unknown quantity or suppressed cohort |
| Wrong exposure, invalid scale, duplicate or unsafe cohort | `HANDOFF_EXPOSURE` or `HANDOFF_RATINGS` |
| Unknown or ambiguous linked selection | `HANDOFF_FOCUS` |
| Out-of-bounds inputs or oversized packet | Refusal before release |

## Reproduce Rain Cabinet

The original synthetic brief and authored snapshots cover a seed room, a threshold, a prism reveal, and exit. A low-stimulation route preserves the timed visual reveal and the caption. Two independent Product projections freeze the before and revised takes. The verified planner moves the prism 0.5 m along the plan axis. The replay verifies the approved preview, rereads the revised take, and restores the original normalized scene with the inverse. The orthographic 1:50 witness is a 10 mm sheet displacement. These examples use authored source identities, simulated measurements and synthetic responses. They contain no collected ratings or media recordings.

From the repository root, render the Product fixture with the installed pinned Product bundle:

```sh
node bin/run.mjs ml/tests/affect/handoff/project-cabinet.mjs > /tmp/rain-cabinet.json
cmp /tmp/rain-cabinet.json contracts/experience/affect/handoff/cabinet.v1.json
cd ml
uv run --locked python -m tests.affect.handoff.pilot
uv run --locked pytest tests/affect/handoff tests/affect/journey tests/evaluation/exhibition
```

The replay command uses a tabulated synthetic cohort oracle. The pytest suite also runs the actual consent, blinded study, ratings, sensory and research providers together from the same Model checkout. It allocates two balanced blocks of 12 synthetic participants across three conditions and checks opt-out, withdrawal and receipt invalidation. On one frozen desktop take it compares the standard and quiet scenarios, preserving the essential light cue and keeping the synthetic rating cohorts separate. The authored routes differ by design, so this exercise measures pipeline behavior without attributing differences to sound alone. Set `SCENO_AFFECT_HANDOFF_UPSTREAM` to a separate Model checkout containing the dimensional inspector and scenario drafts to run the optional dimensional selector check. Product keyboard and assistive-technology acceptance remains independent.

The Product API and independent reviewer still need to accept the integration, the paired pinned Product workflow, and any human or device qualification. #471 stays open for those results. Rollback removes the handoff module and contract. The fixture and review paths make no gallery publication, storage migration or automatic edit to Product.
