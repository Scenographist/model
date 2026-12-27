# The deterministic planner

`plan` takes a frozen scene, a brief with its rules and wishes, and the edits to choose from. It returns an ordered list of allowed edits, or a reason for having none. The answer is a proposal and applies nothing.

1. The caller's revision must equal the one the edits were made for.
2. A gate checks every edit against bounds, overlaps, rules, locks and cue times. It keeps the reasons for each refusal.
3. A scorer orders what passed. It never sees the rest, so no score, hand-written or learned, can bring a refused edit back.
4. Each edit comes with its costs, for example `heightMissMetres 0.400 costs 0.400`. The margin between the first two is reported, and a tie is said to be one.

The answer also says what the choice is between. `unbeaten` lists the allowed edits that no other one beats: none is as good at every wish and better at one. `wishesConflict` is true when no edit is best at every wish, so that a person has to give something up. Both are measured and use no score.

It gives no order when there are no edits, none is allowed, a rule still has an unknown value, the geometry checker is missing, or the margin is below the caller's limit.

## Results

Synthetic data, so these numbers test the code and not anybody's taste. NDCG is over the first three places. Intervals are 95 percent, drawn by family.

| Scorer | Validation NDCG@3 (76 tasks) | Test NDCG@3 (82 tasks) | Test: difference from `wishes` | Refused edits shown |
| --- | --- | --- | --- | --- |
| `wishes/2` | 0.999 | 0.997 | | 0 |
| `product-reference/1` | 0.751 | 0.704 | −0.364 to −0.222 | 0 |
| `shuffled/1`, a random order | 0.769 | 0.728 | −0.331 to −0.208 | 0 |
| `worst-first/2`, a control | 0.587 | 0.519 | −0.560 to −0.391 | 0 |

- **The gate matters.** Without it, 42% of the first three places of a random order on the test split would be refused edits, and 14% for `wishes/2`.
- **`wishes/2` is near the top by construction.** The labels come from a formula over the same distances. No learned model can show a benefit on them.
- **`product-reference/1` is no better than a random order here.** It prefers small edits and ignores the wishes in the brief. It was written for another question.
- **No answer** was given for all 34 validation tasks and all 44 test tasks that have none (at least 90% and 92% at the lower end of the interval), and for no other one. That is the gate's work, whatever the scorer.
- **Cue error** of the first edit on the 18 test samples with cues is 0 s for `wishes/2` and 4.3 s for `worst-first/2`.
- **Retained later:** after other objects moved a little, 81 of 82 first edits on the test split were still allowed.
- **Each kind of task** has its own row in the results. By chance, no `sequence` task is in the validation split.
- **Time** for one task, over all 838 on a shared 4-core cloud CPU: `wishes/2` takes 1.3 ms at the median and 2.2 ms at the 95th percentile ([record](evidence/baseline-times-2026-12-27.json), made by `sceno-ml times`).
- **No answer counts as 0** where one exists, so a scorer gains nothing by answering only the easy tasks.

## The challenge rooms

The builder of each room says which edits are right, and no formula takes part ([kinds](dataset.md#the-challenge-rooms)). 96 rooms have a right edit and 24 have none. Results are in `contracts/ml/scene-cue/challenge-results.v1.json`.

| Scorer | Right edit first | 95% interval | Rightly no answer | Refused edits shown |
| --- | --- | --- | --- | --- |
| `wishes/2` | 96 of 96 | 96% to 100% | 24 of 24 | 0 |
| `wishes/1`, before the repair below | 89 of 96 | 86% to 96% | 24 of 24 | 0 |
| `product-reference/1` | 53 of 96 | 45% to 65% | 24 of 24 | 0 |
| `shuffled/1` | 36 of 96 | 28% to 47% | 24 of 24 | 0 |
| `worst-first/2` | 0 of 96 | 0% to 4% | 24 of 24 | 0 |

- **The rooms found a fault.** `wishes/1` counted moved objects and not changed cues. An edit that also moved a cue nobody asked about tied with the right one, and 7 of 12 `cues-in-a-chain` rooms went wrong. `wishes/2` counts them. The repair came from looking at these rooms, so its 96 of 96 is no independent result.
- **There is no room left above the baseline here either.** These briefs state every wish as a number. A learned ranker has to show its worth on choices by people.
- **Conflicts are reported** in all 12 `lights-at-odds` rooms and nowhere else, and ties in all 12 `left-or-right` rooms.

```bash
cd ml && uv run --locked sceno-ml evaluate --check --root ..
```

This runs everything again and compares it with the two files of results, which also have the counts and the digest of the data.
