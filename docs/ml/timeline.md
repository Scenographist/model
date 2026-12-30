# What a show is doing at an exact time (#445)

A light comes at 12 s, whoever is there. A reveal comes when somebody walks in. A finale waits for Go. This plays such a show on paper, under what people did, and says what every light, object, sound and recording is doing at any moment. It goes on from the [coordinates](dimensions.md) and the [route](projection.md). **It previews only.** It controls no equipment and nothing calls it yet.

| File in `ml/src/scenographist_ml/dimensions/timeline/` | |
| --- | --- |
| `clock.py` | seconds, frames, samples and ticks as exact ratios, also for recordings without a steady rate |
| `score.py` | reads the product's playback score, version 1, as it is, and three additions beside it |
| `show.py` | the show itself, moved through its time by events |
| `recording.py` | the events of a visit, checkpoints, and events that turn up late |
| `walk.py` | a visitor's stations at times, and when they cross into a zone |
| `moment.py` | poses, light, sound envelopes, media, and what a visitor could see |
| `handover.py` | what goes on to the product, or to a person |

## Two clocks

The **clock on the wall** runs from the beginning of the visit and never stops. Events are written down in it. **Show time** can wait, jump and go back. A cue of the clock has a show time. A cue that waits for a visitor or for Go has none until it fires, and asking for one gives `NOT_FIRED` with who it is up to.

- An index is always computed from the origin, so nothing adds up. At 25 frames and 48,000 samples a second, 12 s is frame 300 and sample 576,000.
- A boundary belongs to the frame that begins there. What is left over after a frame or sample is given and not dropped.
- The product's first clock holds every frame of 24000/1001 and 30000/1001. Its second one doesn't: a frame at 30000/1001 can lie 0.4 of a tick beside it, at any hour.
- The length of a route gives no speed. Without written times there is no station: `MOTION_NEEDED`. Where the notes end, nobody left.

## Rules

They are those of the product's `shared/playback/engine.ts`.

| | |
| --- | --- |
| Order | by tick, then `order`, then id. Events of one tick by `seq`, then id |
| Pause | everything stands still, media too |
| Seek | nothing that is jumped over is sent. Cues of the clock leave their mark on the state. Cues for Go or a visitor don't |
| Back | what fired at that tick or later is forgotten, and can fire again |
| Loop | what fired inside of it can fire again |
| Go | releases the cue that holds, or else the first one that was passed. Said too early it is not kept |
| Entry | from outside to inside. Whoever stands inside when the show starts has come in |

The last rule is the engine's. `zoneEntries` in the product's `shared/sound/timing.ts` says the opposite, and here the engine counts.

New here, and **not in the product**: playing backwards, cancelling a cue, a cue after another cue, a limit on how often an entry counts, and where in a recording one is. `product_score` refuses a show with such a cue and names each one. `hand_over` never splits a change: as soon as a cue changes, the change of the room stays with it, and a person does both or neither ([#342](cue-proposals.md)).

Each firing has a name made of its cue and of what caused it. An event that is told twice counts once, and with another content it is `EVENT_DIFFERS`. One that comes late is put at its own time, and the answer lists what should have been sent and what should not. What was sent stays on record.

## How it was checked

- `tests/dimensions/timeline/trace.py` plays a show in another way: one tick after the other, with nothing kept but the list of what fired. 2,000 random shows with every kind of event agree at three moments each, with checkpoints and without.
- The product's own engine plays 60 random shows of its own kind (`product-trace.v1.json`) and sends the same cues at the same ticks.
- 14 mistakes were put into `show.py` one at a time, and the tests found each of them.
- A made-up show of 30 minutes, 960 cues and visitors who come and go, was played twice in steps of 25, 24000/1001, 30000/1001 and 60 frames, and in blocks of 1024 samples. No cue was dropped, sent twice or sent at another tick (`report.v1.json`).

```bash
cd ml
uv run --locked pytest tests/dimensions/timeline
uv run --locked python -m scenographist_ml.dimensions.timeline.report             # prints report.v1.json
uv run --locked python -m scenographist_ml.dimensions.timeline.report --measure
```

```bash
SCENO_PRODUCT_PATH=<clone of the product> node bin/run-tests.mjs tests/scene/timeline/product-trace.test.ts
```

On a shared machine with 4 cores, Python 3.13, 29 December 2026, for the show of 30 minutes:

| | p50 | p95 |
| --- | ---: | ---: |
| go to any moment, with checkpoints | 0.3 ms | 0.7 ms |
| go to any moment, from the beginning | 8 ms | 14 ms |

It needs 2.3 MiB at most, checkpoints included.

## Limits

- Everything is synthetic. No light, sound card or person was timed, and a cue here is a plan and not proof that something happened.
- Version 2 of the score has to go through the product's `score48ToLegacy` first.
- Values are exact, where the product's are floating-point numbers. They agree within 1e-12.
- What a visitor could see is a straight line to the middle of an object, past upright walls. It knows no glass, darkness or crowd. A line that passes an edge too closely is `unresolved`.
- Zones are stretches of a route and not areas of a plan. An object turns about the vertical only.
- Checking only what changed (#396) is not used. An event that comes late drops the checkpoints after it, and the rest is replayed.

To take it back, revert the commit. Nothing is stored in this form.
