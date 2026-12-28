# The deterministic planner

`plan` takes a frozen scene, a brief with its rules and wishes, and the edits to choose from. It returns an ordered list of allowed edits, or a reason for having none. The answer is a proposal and applies nothing.

1. The caller's revision must equal the one the edits were made for.
2. A gate checks every edit against bounds, overlaps, rules, locks and cue times. It keeps the reasons for each refusal.
3. A scorer orders what passed. It never sees the rest, so no score, hand-written or learned, can bring a refused edit back.
4. Each edit comes with its costs, for example `heightMissMetres 0.400 costs 0.400`. The margin between the first two is reported, and a tie is said to be one.

It gives no order when there are no edits, none is allowed, a rule still has an unknown value, the geometry checker is missing, or the margin is below the caller's limit.

## Results

Synthetic data, so these numbers test the code and not anybody's taste. NDCG is over the first three places. Intervals are 95 percent, drawn by family.

| Scorer | Validation NDCG@3 (76 tasks) | Test NDCG@3 (82 tasks) | Test: difference from `wishes` | Refused edits shown |
| --- | --- | --- | --- | --- |
| `wishes/1` | 0.999 | 0.997 | | 0 |
| `product-reference/1` | 0.751 | 0.704 | −0.364 to −0.222 | 0 |
| `shuffled/1`, a random order | 0.769 | 0.728 | −0.331 to −0.208 | 0 |
| `worst-first/1`, a control | 0.587 | 0.519 | −0.560 to −0.391 | 0 |

- **The gate matters.** Without it, 42% of the first three places of a random order on the test split would be refused edits, and 14% for `wishes/1`.
- **`wishes/1` is near the top by construction.** The labels come from a formula over the same distances. No learned model can show a benefit on them.
- **`product-reference/1` is no better than a random order here.** It prefers small edits and ignores the wishes in the brief. It was written for another question.
- **No answer** was given for all 34 validation tasks and all 44 test tasks that have none (at least 90% and 92% at the lower end of the interval), and for no other one. That is the gate's work, whatever the scorer.
- **Cue error** of the first edit on the 18 test samples with cues is 0 s for `wishes/1` and 4.3 s for `worst-first/1`.
- **Retained later:** after other objects moved a little, 81 of 82 first edits on the test split were still allowed.
- **Each kind of task** has its own row in the results. By chance, no `sequence` task is in the validation split.
- **Time** for one task, over all 838 on a shared 4-core cloud CPU: median 1.1 ms, 95th percentile 1.7 ms ([record](evidence/baseline-times-2026-12-27.json), made by `sceno-ml times`).
- **No answer counts as 0** where one exists, so a scorer gains nothing by answering only the easy tasks.

```bash
cd ml && uv run --locked sceno-ml evaluate --check --root ..
```

This runs everything again and compares it with `contracts/ml/scene-cue/baseline-results.v1.json`, which also has the counts and the digest of the data.
