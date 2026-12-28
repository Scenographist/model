# Proposed cue changes

`evaluation/cue_proposals.py` says what a wished change of cue times would do, before anybody makes it ([#342](https://github.com/Scenographist/model/issues/342)). It changes nothing. The product has no operation that moves a cue, so the best end is a list for a person.

| `status` | When | What it holds |
| --- | --- | --- |
| `by-hand` | Every time is known and on a tick | Each cue with its old and new tick, the new order, the links it breaks and by how many ticks, and what to do |
| `ask` | A unit, a zero, a clock or a frame rate is missing, a time falls between two ticks, or one cue has two times | What is missing, and both neighbouring ticks where that is the question. No result |
| `refused` | An old revision, a muted or unknown cue, or a time outside the clock | The code. No result |
| `nothing-to-do` | It is so already | |

`automatic` is always `false`. If the same request also moves something in the room, `heldWith` says that the move waits. The planner does the same with `handoff` ([pipeline](pipeline.md#what-a-proposal-holds)).

A link to a moment that nobody has measured, such as an arrival, is `not-measurable`. It is never taken as kept.

## Who checks it

The [29 cases](../../contracts/evaluation/cue-proposals/cases.v1.json) are one made-up gallery night: a light that follows a visitor's arrival, a flash with its thunder, a blackout, and a camera reveal half a second later. Their results were written by hand first. Each runs on both clocks of the product, 705,600,000 and 48,000 ticks a second.

1. `scripts/check-cue-proposals.py` works everything out again as exact fractions of a second. It shares no arithmetic with the report.
2. `native/crates/sceno-temporal/tests/cue_proposals.rs` plays the changed cues on the clock in Rust.
3. `scripts/cue-product-witness.ts` plays them with the product's own `shared/playback` and looks for an operation that moves a cue.

```bash
python3 scripts/check-cue-proposals.py --offline --bench
node scripts/cue-product-witness.ts --clone <product> --product pinned
node scripts/cue-product-witness.ts --clone <product> --product <full commit>
```

**On 28 December 2026** all three agreed. The product was asked at the pin `0c376906` and at its main `5cdf6cce`, and neither can move a cue. 282 planted mistakes were noticed, among them one tick, a factor of 60 and the wrong clock. 34 changes were made, taken back and made again with the same result.

| Cues | Links | Median | Most memory |
| --- | --- | --- | --- |
| 5 | 4 | 0.2 ms | 0.01 MiB |
| 2,000 | 1,999 | 39.9 ms | 1.89 MiB |
| 20,000 | 19,999 | 412.6 ms | 18.77 MiB |

Python 3.13 on a shared cloud CPU, 7 runs each. 2,000 cues is the most that the product keeps in one score.

## Limits

- This compares times in data. When a lamp or a loudspeaker responds, and whether the moment feels right, is for a person in the room.
- Manual cues, cues of a zone, and loops are left out. Their moments aren't known before the show.
- The product's stored scores have no field for links, jitter or an arrival. Somebody has to say them.
- If the product gets an operation for cues, the test of the product fails on purpose. A person then decides about the handoff.
- **Rollback:** remove these files. Nothing else reads them.
