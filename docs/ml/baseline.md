# The deterministic planner

`plan` takes a frozen scene, a brief with its rules and wishes, and the edits to choose from. It returns an ordered list of allowed edits, or a reason for having none. The answer is a proposal and applies nothing.

1. The caller's revision must equal the one the edits were made for.
2. A gate checks every edit against bounds, overlaps, rules, locks and cue times. It keeps the reasons for each refusal.
3. A scorer orders what passed. It never sees the rest, so no score, hand-written or learned, can bring a refused edit back.
4. Each edit comes with its costs, for example `heightMissMetres 0.400 costs 0.400`. The margin between the first two is reported, and a tie is said to be one.

It gives no order when there are no edits, none is allowed, a rule still has an unknown value, the geometry checker is missing, or the margin is below the caller's limit.

## Results

Synthetic data, so these numbers test the code and not anybody's taste. NDCG is over the first three places. Intervals are 95 percent, drawn by family.

| Scorer | Validation NDCG@3 | Test NDCG@3 | Test: difference from `wishes` | Refused edits shown |
| --- | --- | --- | --- | --- |
| `wishes/1` | 1.000 | 0.991 | | 0 |
| `product-reference/1` | 0.723 | 0.627 | −0.485 to −0.239 | 0 |
| `shuffled/1`, a control | 0.775 | 0.726 | −0.357 to −0.177 | 0 |
| `worst-first/1`, a control | 0.569 | 0.401 | −0.712 to −0.456 | 0 |

- **The gate matters.** Without it, 29% of the first three places of `shuffled/1` on the test split would be refused edits, and 10% for `wishes/1`.
- **`wishes/1` is near the top by construction.** The labels come from a formula over the same distances. No learned model can show a benefit on them.
- **`product-reference/1` is worse than chance here.** It prefers small edits and ignores the wishes in the brief. It was written for another question.
- **Cue error** of the first edit on the six test samples with cues is 0 s for `wishes/1` and 6 s for `worst-first/1`.
- **Retained later:** after other objects moved a little, 27 of 28 first edits on the test split were still allowed.
- **Time** for one task, over all 216 on a shared 4-core cloud CPU: median 1.3 ms, 95th percentile 2.1 ms ([record](evidence/baseline-times-2026-12-27.json), made by `sceno-ml times`).
- **No answer counts as 0** where one exists, so a scorer gains nothing by answering only the easy tasks.

```bash
cd ml && uv run --locked sceno-ml evaluate --check --root ..
```

This runs everything again and compares it with `contracts/ml/scene-cue/baseline-results.v1.json`, which also has the counts and the digest of the data.
