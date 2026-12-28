# Checking a proposed cue change

Somebody asks to move a speaker and to start a flash two seconds later. The product can move the speaker by itself.
It has no scene operation for one cue. This check makes sure that nobody gets half of that request and takes it for
the whole ([#342](https://github.com/Scenographist/model/issues/342)).

```bash
python3 scripts/check-cue-proposals.py --offline
```

runs the public cases on both clocks of the product. It needs Python 3.13 and nothing else, reads local files, and
applies nothing. For a report about one request:

```bash
python3 scripts/check-cue-proposals.py --offline --scene scene.json --request request.json --proposal proposal.json
```

It ends with 0 when a person or the product's own edit path can go on, and with 1 when something is refused or open.
Leave `--proposal` out to judge what the request itself asks for.

## What the answer means

| Verdict | Meaning | Who goes on |
| --- | --- | --- |
| `spatial` | Only the room changes, and no cue, rule or arrival is hurt by it | The product's edit path, with its own checks and approval |
| `manual` | The times are right and a cue changes | A person, with the steps in `handoff` |
| `ask` | Something is missing: a clock, a unit, an anchor, or a time between two ticks | The person who asked |
| `conflict` | The change breaks a rule of the show or cuts a fade short | The person who asked |
| `refused` | The proposal does not match the request, or is about another revision | Whoever made the proposal |
| `nothing` | Everything asked for is there already | Nobody |

`automaticEditMayContinue` is true for `spatial` only. In every other case the edit of the room is listed under
`withheld`. A proposal that leaves a wished cue out is refused as `CUE_WISH_DROPPED`.

## Times

A time is a whole number of ticks or an exact fraction. It is never a floating-point number. The clocks are the
product's: 705,600,000 ticks per second for score version 1, and 48,000 for version 2. A time that lies between two ticks
is a question, with both neighbours and how far off each is. It is not rounded. Each finding holds the exact difference
in ticks, and says so when the ratio is a known mistake, such as 60 (minutes for seconds) or 1001/1000 (30 for 29.97).

What is not known exactly, such as when a visitor arrives, has a first and a last moment. A doubt that both ends of a
rule share cancels. If the rest still leaves both outcomes possible, the answer is `ask`.

## Note for the operator

1. Open the scene at the revision in the report. If it has moved on, stop and ask for a new report.
2. Open the rehearsal panel and set each cue as `handoff.steps` says. If a step says that a tick is not the start of a
   frame, typing the timecode gives another time.
3. Make the change of the room, if the report lists one. Do both or neither.
4. Save, and ask for a new report on the new revision.

**Going back.** `handoff.cues[].from` has the old times: set them again, and undo the room edit in the product. The way back
is a new revision, and a report about an earlier one is refused there. This check stores nothing, so removing it needs no
clean-up: revert its commit.

## Compared with the product and with Rust

`vectors.v1.json` holds what every report with steps leads to: order, timecodes, and which cues fire when somebody plays,
pauses and jumps. The product's own code has to give the same, and so does `native/crates/sceno-temporal`. Read from Git
objects, one commit at a time:

```bash
node bin/run.mjs scripts/cue-product-parity.ts <clone of the product> <commit>
```

| Product | Role | Reports | Cues set | Played | Different | Operation for one cue |
| --- | --- | ---: | ---: | ---: | ---: | --- |
| `0c376906` | supported pin | 27 | 35 | 25 | 0 | none |
| `5cdf6cce` | candidate, 27 December 2026 | 27 | 35 | 25 | 0 | none |

Two of the reports are not played, because they change the cue that waits for somebody to say go.

The product can store a whole score in one operation, `set scene setting` with `playback-score`. Its rehearsal panel does
so. In a proposal it would change cues without naming one, so it is refused as `SCORE_REPLACED_WHOLE`.

`planner.v1.json` holds real answers of the planner to one brief. At `19b4da7a` it moved the case and lost the cue, which is
refused here. At `e2fbad77` it keeps the cue, which gives `manual`, or says that it can't, which gives `ask`.
Since `ed1f5538` ([#349](https://github.com/Scenographist/model/pull/349)) it gives such a plan to a person itself, with the edit under
`handoff`. The plan in there is checked like any other, because its times can be wrong as well.

## Cost

Python 3.13 on 4 virtual CPUs, without a GPU. `--bench` repeats it.

| Cues | Rules | Changed | Median | Most memory |
| ---: | ---: | ---: | ---: | ---: |
| 10 | 9 | 1 | 1.3 ms | 16 KiB |
| 100 | 99 | 10 | 10 ms | 121 KiB |
| 2,000 | 1,999 | 200 | 196 ms | 2.3 MiB |
| 2,000 | 1,999 | 1,999 | 263 ms | 5.7 MiB |

The product takes at most 2,000 cues. More than 20,000 overlaps are refused and not cut off.

## What it does not say

- All of it is computed from the score. No light, sound card or room was measured, so a latency has to be given as a rule.
- How far sound travels is a straight line at 343 m/s, without walls. For more, see #238.
- Whether a route is blocked is judged with upright boxes. For an object that is turned, it asks.
- A rule of the show is what somebody wrote down. That a cue is safe, legal or good is for the people who run the show.
