# Making the ranker faster

Issue #333. Code: `ml/src/scenographist_ml/optimization/`. Gate: `contracts/ml/optimization/gate.v1.json`, committed
before anything was measured. Raw numbers: `docs/ml/evidence/ranker-optimization-2026-12-28.json`.

Every number here is with random weights. No ranker is trained, so nothing here says that a variant keeps a trained
one's quality.

## Where the time went

Not in the network. In a room of 72 things, one decision took 111 ms at the median, and well under 1 ms of that was PyTorch. The
rest was the hard rules, in plain Python: each edit was checked up to five times, once for each number that was needed
from it, and each check compared every thing with every other one.

## What changed

- The gate checks each edit once and hands the result to the features.
- What is the same for all edits of a task is measured once.
- Two edits with one id are refused, because the later one would have answered for both.
- Things of different groups are no longer compared, and two things that are apart in one direction are not looked at in
  the others.
- A thing too far from a line of sight to be the nearest one is skipped.

**Every feature has the same bits as before, and every answer of all four hand-written scorers and of a random network has the
same digest**, over 110 tasks of the frozen validation split and 72 of large rooms. Tests keep the old way and compare.

| A decision, one thread | Before, p50 and p95 | After, p50 and p95 | p95 |
| --- | --- | --- | --- |
| 4 things, random network | 2.1 and 3.2 ms | 1.6 and 2.6 ms | 17 % less |
| 4 things, `wishes/2` | 1.1 and 2.4 ms | 1.0 and 2.0 ms | 14 % less |
| 72 things, random network | 111 and 212 ms | 15 and 19 ms | **91 % less** |
| 72 things, `wishes/2` | 98 and 193 ms | 14 and 20 ms | **90 % less** |

Old and new code ran in turn, each in its own process, twice. Memory is the same within 1 %. The gate asks for 20 %
somewhere, no loss over 5 % anywhere in time or memory, the same results, and the ranker's limit of 50 ms at p95. **Large rooms were over
that limit before and are under it now.**

## Fewer bits: no

| `compact-set/1`, one list | Size | p50 | Largest error of a score | Another first answer, of 1,520 |
| --- | --- | --- | --- | --- |
| float32 | 23.8 KB | 0.35 ms | 0 | 0 |
| exported, float32 | 23.8 KB | 0.44 ms | 0 | 0 |
| bfloat16 | 12.1 KB | 0.43 ms | 0.006 | 85 |
| float16 | 12.1 KB | 0.37 ms | 0.0006 | 14 |
| int8 weights | 7.7 KB | 0.34 ms | 0.005 | 4 |

None is clearly faster on this processor, although it has instructions for all of them. Between two runs the same row
moved by up to half. And each changes some first answers. The
gate allows none. No variant put a forbidden edit first. A network of 24 KB that takes about 2 % of a decision in a large room has nothing to gain here. **So the ranker stays in
float32, and no converted file was made.**

More threads don't help one list either. For 256 lists at once, four threads take 2.1 ms instead of 3.2 ms at the median.
`inference_mode`, which the ranker uses, takes 0.16 ms for one list and `no_grad` 0.19 ms.

## The gradient of 150 ms

[PR 308](https://github.com/Scenographist/model/pull/308) measures 150 ms at p95 for one gradient, with a limit of 100. Its
own receipts put about 24 ms inside the calculation. The question there sends 65,536 rows of 64 numbers, 34 MB, to another
process **for every gradient**. The same shape here:

| p95, 1 and 4 threads | |
| --- | --- |
| rows sent for each gradient | 121 and 120 ms |
| rows sent once | 7.6 and 3.4 ms |
| in one process | 4.0 and 1.9 ms |

So it is the way there, and not the calculation. **The limit stays, and that workload still doesn't meet it.** The ranker
is another workload: it trains in one process on batches of 45 KB, and one step takes about 3 ms. Whoever needs gradients
from another process should send the rows once. That is the channel's side, which Sessions 3 and 6 own.

## What is blocked

The arithmetic study fits feature scaling on the frozen training partition and scores validation lists with that scale. It reports synthetic top-one accuracy against the highest eligible grade, NDCG loss, network p50 and p95, lists per second at the median, stored parameter size and process peak RSS. An arithmetic option must clear the frozen score and selection checks, gain at least 20% in p95 network latency and stay within the 50 ms limit to receive an arithmetic latency pass. The int8 variant measures storage after rounding and restores float32 for computation. The study's release decision is no-go until it can measure calibrated ranking on authorized weights.

| What | Why |
| --- | --- |
| calibration and quality of a variant | needs a trained ranker with a permission |
| static int8 | needs calibration data for a trained ranker |
| distillation | needs an admitted teacher and a corpus with rights |
| CUDA and MPS | no such device here |

## Make it again

```bash
cd ml && uv run --locked sceno-ml optimize --root ..
```

With `--against OLDER_CHECKOUT/ml/src` it compares decisions of two versions too, in about 4 minutes. To go back, revert the
commit: no file format, feature or contract changed.
