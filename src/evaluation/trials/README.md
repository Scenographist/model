# Comparative trials

Scores several local candidates on the same private tasks. Nothing real has been measured: `currentTrials()` reports every kind of candidate as blocked.

`reportTrials` takes a registered campaign, the list of started runs and their raw results. It scores each run again and refuses a hand-written score.

| Part | File |
| --- | --- |
| Campaign, thresholds and equal conditions | `campaign.ts` |
| Wilson interval, paired difference, exact McNemar test | `stats.ts` |
| Class results, comparisons and refusals | `report.ts` |

## Rules

- **Thresholds** are the product's. A campaign may be stricter, never looser, and is registered by digest before the first run.
- **Variants of one task are not separate trials.** A run that holds any is blocked.
- **Classes are never pooled.** There is no overall pass rate, and an area such as coding shows each class in its own row, taken from the same run as the class row. Each candidate names its split, so public and held-out tasks cannot be mistaken for each other. `reportProblems` refuses a report of another shape or with rows that do not add up, and the dashboard of #38 calls it. A failed security or provenance task is listed by itself.
- **Every started run is reported.** If a candidate ran twice, its weakest run counts.
- **Only the model may differ** between candidates, and only the arm within one candidate.
- **Interventions** are counted by someone other than the producer. The product has set no limit, so every class stays blocked until the owner does. A campaign with a limit must say who set it. The code checks that it was not the producer, and cannot check that it was the owner.
- **A comparison names a higher side** only with at least 20 tasks, lower bounds at least 0.02 apart and a 95% interval that excludes zero. Its p-value is not corrected for the number of comparisons.

`thresholds-met` is not a qualification. `notAssessed` lists what the product also needs.
Hosted candidates are refused, because no spending or data transfer is approved.

Paired counts are retained when a comparison is blocked. A pair receives a
verdict only with comparable evidence, individually eligible runs and verified
intervention observations under the preregistered owner limit. Public and
synthetic inputs can exercise the arithmetic without producing a winner.
