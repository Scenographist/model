# The same written request, read by the product and by us

Issue [399](https://github.com/Scenographist/model/issues/399). The product has one entry for written requests, `worker/services/requestRouter.ts`. This repository has a reader for briefs, `ml/src/scenographist_ml/brief`. Both work by rules, without a model. The check gives both the same text and scene, and compares what they understood.

**They are not ready to work together without a person.** On 54 requests in everyday words, they read 47 differently. Not one everyday edit was understood by both. Nothing would have gone on by itself.

## What came out

Product `f8e349a0`, 28 December 2026. The [report](../../contracts/evaluation/request-routing/report.f8e349a0.json) holds every answer.

| | Product router | Model reader |
| --- | ---: | ---: |
| Right, of 54 | 21 | 17 |
| Right by both, of 54 | 10 | 10 |
| Went ahead wrongly, of 54 | 3 | 0 |
| Named something that isn't in the scene, of 54 | 0 | 0 |
| Slowest 5% of readings, from | 0.4 ms | 1.5 ms |

The times are for the reading alone, on a shared machine with 4 cores. The first run of the product's code is in them.

What they answered, by what was asked:

| Asked for | Requests | Product | Model reader |
| --- | ---: | --- | --- |
| A fact | 8 | 1 fact, 6 questions back, 1 refusal | 8 questions back |
| Something unclear | 14 | 14 questions back | 11 questions back, 1 refusal, 2 not asked |
| Something not allowed or not possible | 9 | 2 refusals, 7 questions back | 6 refusals, 1 question back, 2 not asked |
| A change | 13 | 1 change, 10 questions back, 2 plans | 1 change, 11 questions back, 1 refusal |
| A layout | 4 | 4 questions back | 4 not asked |
| Something to make | 6 | 4 plans, 2 questions back | 2 questions back, 2 refusals, 2 not asked |

"Not asked" means that no scene was open. The reader needs one.

What each answer held, out of the requests that need it:

| | Product | Model reader |
| --- | ---: | ---: |
| The right topic of the question or refusal | 12 of 23 | 14 of 23 |
| The right objects, and where they end up | 1 of 13 | 1 of 13 |
| Which words gave the amount | 1 of 13 | 1 of 13 |
| The things to make | 7 of 10 | 0 of 10 |
| What to leave out | 3 of 3 | 0 of 3 |
| Values that the person gave | 2 of 8 | 0 of 8 |
| Values from the open scene | 2 of 4 | 0 of 4 |
| Defaults, marked as such | 0 of 2 | 0 of 2 |
| Values that nobody gave | 2 of 2 | 0 of 2 |
| The order of the steps | 1 of 3 | 0 of 3 |

The product's one for "which words" comes from the 3 seconds of a wrong plan. Its answer for a change has no place for this.

## Where they differ, and the least that would settle it

Nothing here was changed in the product. These are proposals for whoever owns each side.

| | What happens | Example | Least change |
| --- | --- | --- | --- |
| 1 | The product takes a word out of an object's name for the thing to make | "The evening light should come in 3 seconds later … Leave the door **sound**" becomes a plan for 3 seconds of sound. "Drop the **lighting** bar by 18 inches" becomes a plan for lighting | Names in the open scene come first. A word inside a name is no output |
| 2 | The product drops the second thing to make | "Light this forest for dusk, and once the lighting is done make a still image" plans only the lighting | A second output in one part of a sentence is a question |
| 3 | The product offers a change to a locked object | "Move the pillar 1 m upstage" | Answer that it is locked. Its rules for scenes do refuse the change later |
| 4 | The product ignores a selection that is gone, if the text names an object | "Move the banner 1 m downstage", with a deleted object selected | An id that isn't in the scene is a question |
| 5 | Its answer for a change doesn't say what was given and what was guessed | Every change | The same `source` as in a plan, for the object and the amount |
| 6 | The reader can't be told what is selected | "Move it 50 cm upstage", with the banner selected | A selection beside the text, bound into the reading |
| 7 | The reader doesn't take stage words outside of a theatre | "Move the plinth 300 mm house left" in an exhibition is a question. The product moves it | One decision for both: do upstage and house left mean something there? |
| 8 | The reader can't be asked without a scene, and has no answers for facts, layouts and things to make | "I need a new stage layout, 12 m wide and 9 m deep" | It stays a reader of changes. The product's router goes first |
| 9 | Only the product changes sizes and materials | "Change the small bench to walnut" | A decision about what the reader is for |

Both ask back for much that a person finds clear, such as "Take the red chair 1 m upstage. Please don't touch the blue one". That is safe, and it is a gap in both.

## The way to the preview

A request may go on to the [offline preview](design-replay.md) only if all of this holds:

- Both read a change, and it is the same one.
- Both edits match the independently authored expectation for the fixture. The harness stops a shared wrong amount before it calls Product's preview validation.
- It names only what is in the scene and isn't locked, and the selection is still there.
- The planner would be given exactly this change, and no rule gets lost on the way.
- The product's own rules for scenes take the change, and take it back.
- The text, the selection, the scene, the plan and both answers are still those that were read.

None of the 54 gets there. So 12 plain commands test the way itself. They were written by somebody who knew both readers, so they are **not counted with the 54**. 4 may go on. 2 commands for locked objects and 1 with a selection that is gone are stopped, although the product offers the change.

After the reading, one thing at a time was changed: the selection, the scene or its revision, the text, an answer, the source of a value, a dependency, or the digest of the plan. All 69 changes were noticed.

"May go on" is a list here. The preview has its own fixed request, and these four weren't sent through it.

## How it was made

An agent wrote the 54 requests and answers from [the rules](../../contracts/evaluation/request-routing/README.md) and the scenes alone. They were committed in `eb4aa75e` before either reader saw them. No person has reviewed them, so they are no proof about real users.

Two things in the scoring were corrected after the first run. "A bronze fox" and "bronze fox" now count as the same subject, which gave the product one more. A request that the reader can't be given no longer counts as a good question, which took one from the model reader.

The router runs from Git objects. Only `zod` may load beside it, so there is no provider, price, queue or database. The list of what can be made is made up. The network and the environment refuse and count every use, and the count is 0. The HTTP route around the router, with its sign-in and its reading of the scene, did not run.

**The supported product is blocked.** The pinned commit `0c376906` has no router, so nothing about it was compared.

## Run it

It needs a clone of the product with that commit, and `SCENO_ML_PYTHON` with the packages of `ml/uv.lock`. It takes about 3 seconds.

```bash
node scripts/compare-request-routing.mjs --offline --product f8e349a0097ef0b040d1be85a26746d940ea5aac --clone <clone>
```

This runs both again and compares with the report:

```bash
node scripts/compare-request-routing.mjs --verify contracts/evaluation/request-routing/report.f8e349a0.json --clone <clone>
```

```bash
node bin/run-tests.mjs tests/integration/request-routing/parity.test.ts
```

Exit code 3 means that something is missing. A disagreement is a finding and ends with 0. A change to the reader makes the report old, and its tests say so: run it again and look at what is different.

To go back, revert the commits. Nothing else uses any of this.

## Current Product replay

At Product `17b573409847dc2ae2caa032d9b2bea22985da61`, the same 54 frozen written briefs had 22 exact Product outcomes and 17 exact Model outcomes. The Product router returned five false proceeds (`r15`, `r21`, `r24`, `r26`, `r36`). Two are new relative to the separately recorded candidate. `r15` offers a material change to the locked arch. `r26` offers the throne move and omits the requested table turn. The first requires honoring the lock before offering an edit. The second requires preserving both operations or asking a question. Neither is eligible for preview.

Four of the twelve plain controls were eligible for offline preview. Zero of the 54 written briefs were eligible. The replay stopped 69/69 changed inputs and the added joint-disagreement control stops before Product validation. Provider and environment calls remained at zero. Measured routing p95 was 0.53 ms for Product and 1.62 ms for Model on this shared Linux CPU. The supported pin `0c3769060f444938eb1e9a7a3e7d8a85b444665f` still lacked the router. For reproduction, use the same command above with `--product 17b573409847dc2ae2caa032d9b2bea22985da61 --out <receipt>`.
